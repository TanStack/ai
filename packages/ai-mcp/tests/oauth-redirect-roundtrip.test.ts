import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createMCPClientWithOAuthRedirect,
  finishMCPOAuthRedirect,
} from '../src/oauth-redirect'
import { startProtectedServer } from './protected-server'
import type {
  McpOAuthPending,
  McpTokenSet,
  McpTokenStore,
} from '../src/oauth-redirect'

const callbackUrl = 'https://app.example/callback'

function memoryStore(): McpTokenStore {
  let tokens: McpTokenSet | undefined
  let pending: McpOAuthPending | undefined
  return {
    load: async () => tokens,
    save: async (value) => {
      tokens = value
    },
    clear: async () => {
      tokens = undefined
    },
    loadPending: async () => pending,
    savePending: async (value) => {
      pending = value
    },
    consumePending: async (state) => {
      if (pending?.state !== state) return false
      pending = undefined
      return true
    },
  }
}

// These tests run the real MCP SDK against a local OAuth server.
describe('OAuth redirect round trip', () => {
  let server: Awaited<ReturnType<typeof startProtectedServer>>
  let tokenStore: McpTokenStore

  beforeEach(async () => {
    server = await startProtectedServer()
    tokenStore = memoryStore()
  })
  afterEach(() => server.close())

  async function startRedirect() {
    const result = await createMCPClientWithOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore,
    })
    if (result.status !== 'redirect') throw new Error('Expected a redirect')
    const state = new URL(result.authorizationUrl).searchParams.get('state')
    if (!state) throw new Error('Expected state in the authorization URL')
    return state
  }

  const finish = (params: Record<string, string>) =>
    finishMCPOAuthRedirect({
      url: server.url,
      callbackUrl,
      tokenStore,
      callbackParams: new URLSearchParams(params),
    })

  it('connects once and rejects a replayed callback', async () => {
    const state = await startRedirect()
    const pending = await tokenStore.loadPending()

    const client = await finish({ code: 'code-1', state })
    const tools = await client.tools()
    await client.close()

    expect(tools.map((tool) => tool.name)).toEqual(['echo'])
    expect(server.seen.tokenRequests[0]?.get('code_verifier')).toBe(
      pending?.codeVerifier,
    )
    await expect(finish({ code: 'code-1', state })).rejects.toThrow(
      /invalid or expired/,
    )
    expect(server.seen.tokenRequests).toHaveLength(1)
  })

  it('reports denied consent and consumes the pending record', async () => {
    const state = await startRedirect()
    await expect(
      finish({
        error: 'access_denied',
        error_description: 'User said no',
        state,
      }),
    ).rejects.toMatchObject({ code: 'access_denied', message: 'User said no' })
    expect(await tokenStore.loadPending()).toBeUndefined()
  })

  it('does not report the error of a callback with the wrong state', async () => {
    await startRedirect()
    await expect(
      finish({ error: 'access_denied', state: 'b'.repeat(64) }),
    ).rejects.toThrow(/invalid or expired/)
    expect(await tokenStore.loadPending()).toBeDefined()
  })

  it('reports the error of a rejected code exchange', async () => {
    const state = await startRedirect()
    await expect(finish({ code: 'bad-code', state })).rejects.toMatchObject({
      code: 'invalid_grant',
    })
  })

  it('keeps saved tokens when a code exchange fails', async () => {
    const state = await startRedirect()
    // Another session of the same user connects first.
    const tokens = { accessToken: 'access-1' }
    await tokenStore.save(tokens)
    await expect(finish({ code: 'bad-code', state })).rejects.toMatchObject({
      code: 'invalid_grant',
    })
    expect(await tokenStore.load()).toEqual(tokens)
  })

  it('uses a different state for each redirect', async () => {
    expect(await startRedirect()).not.toBe(await startRedirect())
  })

  it('registers a new client when the pending record is expired', async () => {
    await startRedirect()
    const pending = await tokenStore.loadPending()
    if (!pending) throw new Error('Expected a pending record')
    await tokenStore.savePending({
      ...pending,
      expiresAt: Date.now() - 1,
      client: { clientId: 'deleted-client' },
    })

    await startRedirect()

    expect(server.seen.registrations).toHaveLength(2)
    expect((await tokenStore.loadPending())?.client?.clientId).toBe('client-1')
  })
})
