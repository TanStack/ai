import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpTokenSet } from '../src/oauth-redirect'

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

vi.mock('@modelcontextprotocol/client', () => {
  class StreamableHTTPClientTransport {
    authProvider: AuthProvider

    constructor(_url: URL, opts: { authProvider: AuthProvider }) {
      this.authProvider = opts.authProvider
      lastProvider = opts.authProvider
    }

    async finishAuth(...args: Array<unknown>) {
      lastFinishAuthArgs = args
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

describe('finishMCPOAuthRedirect', () => {
  beforeEach(() => {
    createMCPClient.mockReset()
    lastProvider = undefined
    lastFinishAuthArgs = undefined
  })

  it('exposes the issued bearer token to the post-callback connection', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')

    let stored: McpTokenSet | undefined
    const tokenStore = {
      load: async () => stored,
      save: async (tokens: McpTokenSet) => {
        stored = tokens
      },
      clear: async () => {
        stored = undefined
      },
      loadPending: async () => ({
        codeVerifier: 'verifier',
        client: { clientId: 'client-1' },
      }),
      savePending: async () => {},
      clearPending: async () => {},
    }

    createMCPClient.mockImplementation(async () => {
      const tokens = await lastProvider!.tokens()
      return { tokens }
    })

    const client = await finishMCPOAuthRedirect({
      url: 'https://mcp.example/mcp',
      callbackUrl: 'https://app.example/callback',
      tokenStore,
      code: 'auth-code',
    })

    expect(stored?.accessToken).toBe('issued-token')
    expect(client).toEqual({
      tokens: { access_token: 'issued-token', token_type: 'Bearer' },
    })
  })

  it('forwards callbackParams with code and iss to finishAuth', async () => {
    const { finishMCPOAuthRedirect } = await import('../src/oauth-redirect')

    let stored: McpTokenSet | undefined
    const tokenStore = {
      load: async () => stored,
      save: async (tokens: McpTokenSet) => {
        stored = tokens
      },
      clear: async () => {
        stored = undefined
      },
      loadPending: async () => ({
        codeVerifier: 'verifier',
        client: { clientId: 'client-1' },
      }),
      savePending: async () => {},
      clearPending: async () => {},
    }

    createMCPClient.mockImplementation(async () => ({}))

    const callbackParams = new URLSearchParams({
      code: 'auth-code',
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

    let stored: McpTokenSet | undefined
    const tokenStore = {
      load: async () => stored,
      save: async (tokens: McpTokenSet) => {
        stored = tokens
      },
      clear: async () => {
        stored = undefined
      },
      loadPending: async () => ({
        codeVerifier: 'verifier',
        client: { clientId: 'client-1' },
      }),
      savePending: async () => {},
      clearPending: async () => {},
    }

    createMCPClient.mockImplementation(async () => ({}))

    await finishMCPOAuthRedirect({
      url: 'https://mcp.example/mcp',
      callbackUrl: 'https://app.example/callback',
      tokenStore,
      code: 'auth-code',
      iss: 'https://as.example/issuer',
    })

    expect(lastFinishAuthArgs).toEqual([
      'auth-code',
      'https://as.example/issuer',
    ])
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
      clearPending: async () => {},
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
      clearPending: async () => {},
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
