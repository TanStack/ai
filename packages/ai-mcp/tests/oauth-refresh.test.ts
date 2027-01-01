import { afterEach, describe, expect, it } from 'vitest'
import {
  createMCPClientWithOAuthRedirect,
  finishMCPOAuthRedirect,
} from '../src/oauth-redirect'
import { shareRefreshes } from '../src/oauth-refresh'
import { startProtectedServer } from './protected-server'
import type { McpOAuthPending, McpTokenSet } from '../src/oauth-redirect'

const callbackUrl = 'https://app.example/callback'
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A token store that starts with `tokens`, and a server. */
async function setup(
  tokens: McpTokenSet,
  serverOptions = { rotateRefreshTokens: true },
) {
  const server = await startProtectedServer(serverOptions)
  cleanups.push(() => server.close())
  let pending: McpOAuthPending | undefined
  const store = {
    saved: undefined as McpTokenSet | undefined,
    load: async () => store.saved,
    save: async (next: McpTokenSet) => {
      store.saved = next
    },
    clear: async () => {
      store.saved = undefined
    },
    loadPending: async () => pending,
    savePending: async (next: McpOAuthPending) => {
      pending = next
    },
    consumePending: async (state: string) => {
      if (pending?.state !== state) return false
      pending = undefined
      return true
    },
  }
  store.saved = {
    client: { clientId: 'client-1', issuer: server.issuer },
    ...tokens,
  }
  return { server, store }
}

const isTokenRequest = (input: RequestInfo | URL) =>
  new URL(input instanceof Request ? input.url : input).pathname === '/token'

describe('OAuth refresh of the redirect helper', () => {
  it.each([
    { access_token: 42, token_type: 'Bearer' },
    { access_token: 'not-enough' },
    { access_token: 'invalid', token_type: 'Bearer', refresh_token: 42 },
    { access_token: 'invalid', token_type: 'Bearer', expires_in: 'later' },
  ])(
    'retries a malformed success instead of sharing it indefinitely (%j)',
    async (bad) => {
      let calls = 0
      const good = { access_token: 'valid', token_type: 'Bearer' }
      const shared = shareRefreshes(async () =>
        Response.json(++calls === 1 ? bad : good),
      )
      const init = { body: new URLSearchParams({ refresh_token: 'same' }) }
      await shared.fetch('https://example.test/token', init)
      const next = await shared.fetch('https://example.test/token', init)
      expect(await next.json()).toEqual(good)
    },
  )

  it('starts a new sign-in when the client is no longer authorized', async () => {
    const { server, store } = await setup({
      accessToken: 'stale',
      refreshToken: 'revoked',
    })
    let requests = 0
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore: store,
      fetch: async (input, init) => {
        if (!isTokenRequest(input)) return fetch(input, init)
        requests++
        return Response.json({ error: 'unauthorized_client' }, { status: 400 })
      },
    })
    expect(result.status).toBe('redirect')
    expect(requests).toBe(1)
  })

  it('sends one refresh for parallel calls that all get a 401', async () => {
    const { server, store } = await setup({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    })
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore: store,
      // Keep the refresh open, so the 401 of each call starts one too.
      fetch: async (input, init) => {
        const response = await fetch(input, init)
        if (isTokenRequest(input)) {
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        return response
      },
    })
    if (result.status !== 'connected') throw new Error('Expected a client')
    const { client } = result
    cleanups.push(() => client.close())
    server.revoke('access-1')

    const results = await Promise.all(
      ['a', 'b', 'c'].map((text) => client.callTool('echo', { text })),
    )

    expect(results.map((entry) => entry.content)).toEqual([
      [{ type: 'text', text: 'echo: a' }],
      [{ type: 'text', text: 'echo: b' }],
      [{ type: 'text', text: 'echo: c' }],
    ])
    expect(store.saved).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    })
    expect(server.seen.tokenRequests).toHaveLength(1)
  })

  it('keeps the tokens that another process saved first', async () => {
    const { server, store } = await setup({
      accessToken: 'stale',
      refreshToken: 'refresh-1',
    })
    const client = store.saved?.client
    let raced = false
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore: store,
      fetch: async (input, init) => {
        if (isTokenRequest(input) && !raced) {
          raced = true
          await fetch(input, init)
          await store.save({
            accessToken: 'access-2',
            refreshToken: 'refresh-2',
            client,
          })
        }
        return fetch(input, init)
      },
    })

    expect(result.status).toBe('connected')
    if (result.status === 'connected') await result.client.close()
    expect(store.saved).toMatchObject({ refreshToken: 'refresh-3' })
  })

  it('keeps the new tokens when two helper calls refresh at once', async () => {
    const { server, store } = await setup({
      accessToken: 'stale',
      refreshToken: 'refresh-1',
    })
    // A store on a network: the delete of the refused call would end last.
    const { save, clear } = store
    const wait = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms))
    store.save = (tokens) => wait(50).then(() => save(tokens))
    store.clear = () => wait(200).then(clear)
    const options = { url: server.url, callbackUrl, tokenStore: store }
    const results = await Promise.all([
      createMCPClientWithOAuthRedirect(options),
      createMCPClientWithOAuthRedirect(options),
    ])
    for (const result of results) {
      if (result.status === 'connected') await result.client.close()
    }
    expect(store.saved).toBeDefined()
  })

  it.each([400, 200])(
    'asks for a new sign-in when the server refuses the refresh token with status %s',
    async (status) => {
      const { server, store } = await setup({
        accessToken: 'stale',
        refreshToken: 'revoked',
      })
      const result = await createMCPClientWithOAuthRedirect({
        url: server.url,
        callbackUrl,
        tokenStore: store,
        fetch: async (input, init) => {
          const response = await fetch(input, init)
          if (!isTokenRequest(input)) return response
          return new Response(response.body, { status })
        },
      })
      expect(result.status).toBe('redirect')
      expect(server.seen.tokenRequests).toHaveLength(1)
    },
  )

  it('keeps the client from the authorization URL if the store changes during registration', async () => {
    const { server, store } = await setup({
      accessToken: 'stale',
      refreshToken: 'revoked',
    })
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore: store,
      fetch: async (input, init) => {
        const response = await fetch(input, init)
        if (new URL(response.url).pathname === '/register') {
          await store.save({
            accessToken: 'other',
            client: { clientId: 'client-2', issuer: server.issuer },
          })
        }
        return response
      },
    })
    if (result.status !== 'redirect') throw new Error('Expected redirect')
    const clientId = new URL(result.authorizationUrl).searchParams.get(
      'client_id',
    )
    expect(clientId).toBe('client-1')
    expect((await store.loadPending())?.client?.clientId).toBe(clientId)
  })

  it('registers one client when the app starts again before the new sign-in', async () => {
    const { server, store } = await setup({
      accessToken: 'stale',
      refreshToken: 'revoked',
    })
    const options = { url: server.url, callbackUrl, tokenStore: store }
    for (let start = 0; start < 2; start++) {
      const { status } = await createMCPClientWithOAuthRedirect(options)
      expect(status).toBe('redirect')
    }
    expect(server.seen.registrations).toHaveLength(1)
  })

  it('uses the client of a sign-in that another process saved', async () => {
    const { server, store } = await setup({
      accessToken: 'stale',
      refreshToken: 'refresh-1',
    })
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore: store,
    })
    if (result.status !== 'connected') throw new Error('Expected a client')
    const { client } = result
    cleanups.push(() => client.close())
    await store.save({
      accessToken: 'stale',
      refreshToken: 'refresh-2',
      client: { clientId: 'client-2', issuer: server.issuer },
    })

    await client.callTool('echo', { text: 'a' })
    expect(
      server.seen.tokenRequests.map((request) => request.get('client_id')),
    ).toEqual(['client-1', 'client-2'])
  })

  it('refreshes again after a refresh that failed', async () => {
    const { server, store } = await setup({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    })
    let answer: (() => Promise<Response>) | undefined
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore: store,
      fetch: (input, init) =>
        answer && isTokenRequest(input) ? answer() : fetch(input, init),
    })
    if (result.status !== 'connected') throw new Error('Expected a client')
    const { client } = result
    cleanups.push(() => client.close())
    server.revoke('access-1')

    const call = () => client.callTool('echo', { text: 'a' })
    answer = () => Promise.reject(new TypeError('offline'))
    await expect(call()).rejects.toThrow()
    answer = async () => new Response('busy', { status: 503 })
    await expect(call()).rejects.toThrow()
    answer = undefined
    await expect(call()).resolves.toMatchObject({
      content: [{ type: 'text', text: 'echo: a' }],
    })
  })

  it('refreshes each time when the server keeps the same refresh token', async () => {
    const { server, store } = await setup(
      { accessToken: 'access-1', refreshToken: 'refresh-1' },
      { rotateRefreshTokens: false },
    )
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore: store,
    })
    if (result.status !== 'connected') throw new Error('Expected a client')
    const { client } = result
    cleanups.push(() => client.close())

    for (const token of ['access-1', 'access-2']) {
      server.revoke(token)
      const { content } = await client.callTool('echo', { text: 'a' })
      expect(content).toEqual([{ type: 'text', text: 'echo: a' }])
    }
  })

  it('keeps the saved tokens when the server refuses a callback code', async () => {
    const { server, store } = await setup({ accessToken: 'stale' })
    const options = { url: server.url, callbackUrl, tokenStore: store }
    const result = await createMCPClientWithOAuthRedirect(options)
    if (result.status !== 'redirect') throw new Error('Expected a redirect')
    const state =
      new URL(result.authorizationUrl).searchParams.get('state') ?? ''

    await expect(
      finishMCPOAuthRedirect({ ...options, code: 'wrong-code', state }),
    ).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(store.saved).toMatchObject({ accessToken: 'stale' })
  })
})
