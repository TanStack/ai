import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpOAuthPending, McpTokenSet } from '../src/oauth-redirect'

type AuthProvider = {
  saveClientInformation: (info: { client_id: string }) => void
  saveTokens: (tokens: {
    access_token: string
    token_type: string
  }) => Promise<void>
  tokens: () => Promise<
    | {
        access_token: string
        token_type: string
      }
    | undefined
  >
}

const createMCPClient = vi.fn()
let lastProvider: AuthProvider | undefined
let lastFinishAuthArgs: Array<unknown> | undefined
let finishAuthCalls = 0

vi.mock('@modelcontextprotocol/client', () => {
  class StreamableHTTPClientTransport {
    authProvider: AuthProvider

    constructor(_url: URL, opts: { authProvider: AuthProvider }) {
      this.authProvider = opts.authProvider
      lastProvider = opts.authProvider
    }

    async finishAuth(...args: Array<unknown>) {
      lastFinishAuthArgs = args
      finishAuthCalls++
      this.authProvider.saveClientInformation({ client_id: 'client-1' })
      await this.authProvider.saveTokens({
        access_token: 'issued-token',
        token_type: 'Bearer',
      })
    }
  }

  return { StreamableHTTPClientTransport }
})

vi.mock('../src/client', () => ({
  createMCPClient: (...args: Array<unknown>) => createMCPClient(...args),
}))

const state = 'a'.repeat(64)

function callbackStore() {
  let stored: McpTokenSet | undefined
  let pending: McpOAuthPending | undefined = {
    state,
    expiresAt: Date.now() + 60_000,
    codeVerifier: 'verifier',
    client: { clientId: 'client-1' },
  }
  return {
    load: async () => stored,
    save: async (tokens: McpTokenSet) => {
      stored = tokens
    },
    clear: async () => {
      stored = undefined
    },
    loadPending: async () => pending,
    savePending: async (value: McpOAuthPending) => {
      pending = value
    },
    consumePending: async (expectedState: string) => {
      if (!pending || pending.state !== expectedState) return false
      pending = undefined
      return true
    },
  }
}

describe('finishMCPOAuthRedirect', () => {
  beforeEach(() => {
    createMCPClient.mockReset()
    finishAuthCalls = 0
    lastProvider = undefined
    lastFinishAuthArgs = undefined
  })

  it('exposes the issued bearer token to the post-callback connection', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')

    const tokenStore = callbackStore()

    createMCPClient.mockImplementation(async () => {
      const tokens = await lastProvider!.tokens()
      return { tokens }
    })

    const client = await finishMCPOAuthRedirect({
      url: 'https://mcp.example/mcp',
      callbackUrl: 'https://app.example/callback',
      tokenStore,
      code: 'auth-code',
      state,
    })

    expect((await tokenStore.load())?.accessToken).toBe('issued-token')
    expect(client).toEqual({
      tokens: { access_token: 'issued-token', token_type: 'Bearer' },
    })
  })

  it('forwards callbackParams with code and iss to finishAuth', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')

    const tokenStore = callbackStore()

    createMCPClient.mockImplementation(async () => ({}))

    const callbackParams = new URLSearchParams({
      code: 'auth-code',
      state,
      iss: 'https://as.example/issuer',
    })

    await finishMCPOAuthRedirect({
      url: 'https://mcp.example/mcp',
      callbackUrl: 'https://app.example/callback',
      tokenStore,
      callbackParams,
    })

    expect(lastFinishAuthArgs).toEqual([callbackParams])
  })

  it('forwards code and iss to finishAuth', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')

    const tokenStore = callbackStore()

    createMCPClient.mockImplementation(async () => ({}))

    await finishMCPOAuthRedirect({
      url: 'https://mcp.example/mcp',
      callbackUrl: 'https://app.example/callback',
      tokenStore,
      code: 'auth-code',
      state,
      iss: 'https://as.example/issuer',
    })

    expect(lastFinishAuthArgs).toEqual([
      'auth-code',
      'https://as.example/issuer',
    ])
  })

  it('consumes pending state before one of two concurrent callbacks can exchange', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')
    const tokenStore = callbackStore()
    const opts = {
      url: 'https://mcp.example/mcp',
      callbackUrl: 'https://app.example/callback',
      tokenStore,
      code: 'auth-code',
      state,
    }
    const results = await Promise.allSettled([
      finishMCPOAuthRedirect(opts),
      finishMCPOAuthRedirect(opts),
    ])

    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    expect(finishAuthCalls).toBe(1)
    expect(createMCPClient).toHaveBeenCalledTimes(1)
    expect(await tokenStore.loadPending()).toBeUndefined()
  })

  it('rejects expired state before creating the transport', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')
    const tokenStore = callbackStore()
    const pending = await tokenStore.loadPending()
    await expect(
      finishMCPOAuthRedirect({
        url: 'https://mcp.example/mcp',
        callbackUrl: 'https://app.example/callback',
        tokenStore: {
          ...tokenStore,
          loadPending: async () => pending && { ...pending, expiresAt: 0 },
        },
        code: 'auth-code',
        state,
      }),
    ).rejects.toThrow(/invalid or expired/)
    expect(lastProvider).toBeUndefined()
  })

  it.each([
    ['state', { expiresAt: Date.now() + 60_000 }],
    ['expiresAt', { state }],
    // node-postgres returns a BIGINT column as a string.
    ['expiresAt', { state, expiresAt: String(Date.now() + 60_000) }],
    [
      'codeVerifier',
      { state, expiresAt: Date.now() + 60_000, codeVerifier: '' },
    ],
  ])(
    'names a missing or invalid %s in a stored record',
    async (field, fields) => {
      const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')
      // Records saved before the upgrade, or by a store that drops fields.
      const record: McpOAuthPending = JSON.parse(
        JSON.stringify({ codeVerifier: 'verifier', ...fields }),
      )
      await expect(
        finishMCPOAuthRedirect({
          url: 'https://mcp.example/mcp',
          callbackUrl: 'https://app.example/callback',
          tokenStore: { ...callbackStore(), loadPending: async () => record },
          code: 'auth-code',
          state,
        }),
      ).rejects.toThrow(`missing or invalid \`${field}\``)
      expect(finishAuthCalls).toBe(0)
    },
  )

  it('rejects a callback with more than one state', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')
    const tokenStore = callbackStore()
    await expect(
      finishMCPOAuthRedirect({
        url: 'https://mcp.example/mcp',
        callbackUrl: 'https://app.example/callback',
        tokenStore,
        callbackParams: new URLSearchParams([
          ['code', 'auth-code'],
          ['state', state],
          ['state', 'b'.repeat(64)],
        ]),
      }),
    ).rejects.toThrow(/valid state/)
    expect(finishAuthCalls).toBe(0)
    expect((await tokenStore.loadPending())?.state).toBe(state)
  })

  it('preserves the pending transaction when state does not match', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')
    const tokenStore = callbackStore()
    await expect(
      finishMCPOAuthRedirect({
        url: 'https://mcp.example/mcp',
        callbackUrl: 'https://app.example/callback',
        tokenStore,
        code: 'auth-code',
        state: 'b'.repeat(64),
      }),
    ).rejects.toThrow(/invalid or expired/)
    expect(lastProvider).toBeUndefined()
    expect((await tokenStore.loadPending())?.state).toBe(state)
  })

  it('rejects saveTokens when access_token is empty', async () => {
    const { createMCPClientWithOAuthRedirect } =
      await import('../src/oauth-redirect')

    let stored: McpTokenSet | undefined
    const tokenStore = {
      load: async () => stored,
      save: async (tokens: McpTokenSet) => {
        stored = tokens
      },
      clear: async () => {
        stored = undefined
      },
      loadPending: async () => undefined,
      savePending: async () => {},
      consumePending: async () => false,
    }

    createMCPClient.mockImplementation(
      async (opts: { transport: { authProvider: AuthProvider } }) => {
        const provider = opts.transport.authProvider
        provider.saveClientInformation({ client_id: 'client-1' })
        await provider.saveTokens({
          access_token: '',
          token_type: 'Bearer',
        })
        return {}
      },
    )

    await expect(
      createMCPClientWithOAuthRedirect({
        url: 'https://mcp.example/mcp',
        callbackUrl: 'https://app.example/callback',
        tokenStore,
      }),
    ).rejects.toThrow(/missing access_token/)
    expect(stored).toBeUndefined()
  })

  it('returns scope and issuer, and stores expires_in 0', async () => {
    const { createMCPClientWithOAuthRedirect } =
      await import('../src/oauth-redirect')

    let stored: McpTokenSet | undefined
    const tokenStore = {
      load: async () => stored,
      save: async (tokens: McpTokenSet) => {
        stored = tokens
      },
      clear: async () => {
        stored = undefined
      },
      loadPending: async () => undefined,
      savePending: async () => {},
      consumePending: async () => false,
    }

    createMCPClient.mockImplementation(
      async (opts: {
        transport: {
          authProvider: AuthProvider & {
            saveTokens: (tokens: {
              access_token: string
              token_type: string
              expires_in?: number
              scope?: string
              issuer?: string
            }) => Promise<void>
            tokens: () => Promise<
              | {
                  access_token: string
                  scope?: string
                  issuer?: string
                  expires_in?: number
                }
              | undefined
            >
          }
        }
      }) => {
        const provider = opts.transport.authProvider
        provider.saveClientInformation({ client_id: 'client-1' })
        await provider.saveTokens({
          access_token: 'issued-token',
          token_type: 'Bearer',
          expires_in: 0,
          scope: 'files',
          issuer: 'https://as.invalid/issuer',
        })
        return { tokens: await provider.tokens() }
      },
    )

    const client = await createMCPClientWithOAuthRedirect({
      url: 'https://mcp.invalid/mcp',
      callbackUrl: 'https://app.invalid/callback',
      tokenStore,
    })

    expect(stored?.scope).toBe('files')
    expect(stored?.client?.issuer).toBe('https://as.invalid/issuer')
    expect(stored?.expiresAt).toEqual(expect.any(Number))
    expect(client).toMatchObject({
      status: 'connected',
      client: {
        tokens: {
          access_token: 'issued-token',
          scope: 'files',
          issuer: 'https://as.invalid/issuer',
          expires_in: 0,
        },
      },
    })
  })
})
