import { afterEach, describe, expect, it } from 'vitest'
import {
  createMCPClientWithOAuthRedirect,
  finishMCPOAuthRedirect,
} from '../src/oauth-redirect'
import { startProtectedServer } from './protected-server'
import type { McpOAuthPending, McpTokenSet } from '../src/oauth-redirect'

const clientSecret = 'registered-secret'
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(issuer?: string) {
  const server = await startProtectedServer({ clientSecret })
  cleanups.push(() => server.close())
  const stored: { tokens?: McpTokenSet; pending?: McpOAuthPending } = {}
  const options = {
    url: server.url,
    callbackUrl: 'https://app.example/callback',
    registeredClient: {
      clientId: 'registered-1',
      clientSecret,
      issuer: issuer ?? server.issuer,
    },
    tokenStore: {
      load: async () => stored.tokens,
      save: async (tokens: McpTokenSet) => {
        stored.tokens = tokens
      },
      clear: async () => {
        stored.tokens = undefined
      },
      loadPending: async () => stored.pending,
      savePending: async (pending: McpOAuthPending) => {
        stored.pending = pending
      },
      consumePending: async (state: string) => {
        if (stored.pending?.state !== state) return false
        stored.pending = undefined
        return true
      },
    },
  }
  return { server, options, stored }
}

describe('registeredClient', () => {
  it('blocks redirects for both code exchange and refresh requests with a secret', async () => {
    const { server, options } = await setup()
    const modes: Array<RequestRedirect | undefined> = []
    const guarded = {
      ...options,
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        if (
          init?.body instanceof URLSearchParams &&
          init.body.has('client_secret')
        ) {
          modes.push(init.redirect)
        }
        return fetch(input, init)
      },
    }
    const started = await createMCPClientWithOAuthRedirect(guarded)
    if (started.status !== 'redirect') throw new Error('Expected a redirect')
    const client = await finishMCPOAuthRedirect({
      ...guarded,
      code: 'code-1',
      state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
    })
    await client.close()
    server.revoke('access-1')
    const again = await createMCPClientWithOAuthRedirect(guarded)
    if (again.status !== 'connected') throw new Error('Expected a refresh')
    cleanups.push(() => again.client.close())
    expect(modes).toEqual(['error', 'error'])
  })

  it('signs in and refreshes with the registered client', async () => {
    const { server, options, stored } = await setup()
    const started = await createMCPClientWithOAuthRedirect(options)
    if (started.status !== 'redirect') throw new Error('Expected a redirect')
    expect(
      new URL(started.authorizationUrl).searchParams.get('client_id'),
    ).toBe('registered-1')

    const client = await finishMCPOAuthRedirect({
      ...options,
      code: 'code-1',
      state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
    })
    await client.close()
    expect(stored.tokens?.client).toEqual({
      clientId: 'registered-1',
      issuer: server.issuer,
    })

    // A new process with the saved tokens refreshes with the same client.
    server.revoke('access-1')
    const again = await createMCPClientWithOAuthRedirect(options)
    if (again.status !== 'connected') throw new Error('Expected a client')
    cleanups.push(() => again.client.close())

    expect(stored.tokens?.accessToken).toBe('access-2')
    expect(
      server.seen.tokenRequests.map((request) => [
        request.get('grant_type'),
        request.get('client_id'),
        request.get('client_secret'),
      ]),
    ).toEqual([
      ['authorization_code', 'registered-1', clientSecret],
      ['refresh_token', 'registered-1', clientSecret],
    ])
    expect(JSON.stringify(stored)).not.toContain(clientSecret)
  })

  it('starts fresh when the configured client changes at the same issuer', async () => {
    const { server, options } = await setup()
    const started = await createMCPClientWithOAuthRedirect(options)
    if (started.status !== 'redirect') throw new Error('Expected a redirect')
    const client = await finishMCPOAuthRedirect({
      ...options,
      code: 'code-1',
      state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
    })
    await client.close()
    const next = await createMCPClientWithOAuthRedirect({
      ...options,
      registeredClient: {
        ...options.registeredClient,
        clientId: 'registered-2',
      },
    })
    if (next.status === 'connected') {
      await next.client.close()
      throw new Error('Reused the previous client’s grant')
    }
    expect(new URL(next.authorizationUrl).searchParams.get('client_id')).toBe(
      'registered-2',
    )
    expect(server.seen.tokenRequests).toHaveLength(1)
  })

  it('throws when the MCP server uses another authorization server', async () => {
    const { server, options, stored } = await setup('https://other.example')
    await expect(
      createMCPClientWithOAuthRedirect(options),
    ).rejects.toMatchObject({
      cause: { name: 'AuthorizationServerMismatchError' },
    })
    expect(server.seen.tokenRequests).toEqual([])
    expect(stored).toEqual({})
  })

  it('throws without an issuer', async () => {
    const { server, options } = await setup('')
    await expect(createMCPClientWithOAuthRedirect(options)).rejects.toThrow(
      'registeredClient needs a clientId and an issuer',
    )
    expect(server.seen.tokenRequests).toEqual([])
  })
})
