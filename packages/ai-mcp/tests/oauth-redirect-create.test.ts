import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpOAuthPending, McpTokenSet } from '../src/oauth-redirect'

type RedirectAuthProvider = {
  redirectToAuthorization: (url: URL) => void
  saveCodeVerifier: (value: string) => void
  saveClientInformation: (info: { client_id: string }) => void
}

const createMCPClient = vi.fn()

vi.mock('@modelcontextprotocol/client', () => {
  class StreamableHTTPClientTransport {}
  return { StreamableHTTPClientTransport }
})

vi.mock('../src/client', () => ({
  createMCPClient: (...args: Array<unknown>) => createMCPClient(...args),
}))

function memoryStore() {
  let stored: McpTokenSet | undefined
  let pending: McpOAuthPending | undefined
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
    clearPending: async () => {
      pending = undefined
    },
    get pending() {
      return pending
    },
  }
}

describe('createMCPClientWithOAuthRedirect redirect', () => {
  beforeEach(() => {
    createMCPClient.mockReset()
  })

  it('returns status redirect and persists PKCE pending state', async () => {
    const { createMCPClientWithOAuthRedirect } = await import(
      '../src/oauth-redirect'
    )
    const tokenStore = memoryStore()

    createMCPClient.mockImplementation(
      async (opts: { transport: { authProvider: RedirectAuthProvider } }) => {
        const provider = opts.transport.authProvider
        provider.saveClientInformation({ client_id: 'client-1' })
        provider.saveCodeVerifier('pkce-verifier')
        provider.redirectToAuthorization(
          new URL('https://as.example/authorize?client_id=client-1'),
        )
        throw new Error('authorization redirect')
      },
    )

    const result = await createMCPClientWithOAuthRedirect({
      url: 'https://mcp.example/mcp',
      callbackUrl: 'https://app.example/callback',
      tokenStore,
    })

    expect(result).toEqual({
      status: 'redirect',
      authorizationUrl: 'https://as.example/authorize?client_id=client-1',
    })
    expect(tokenStore.pending).toEqual({
      codeVerifier: 'pkce-verifier',
      client: { clientId: 'client-1' },
    })
  })

  it('rethrows the connect error when no authorization URL was captured', async () => {
    const { createMCPClientWithOAuthRedirect } = await import(
      '../src/oauth-redirect'
    )
    const tokenStore = memoryStore()
    const connectError = new Error('MCPConnectionError: offline')

    createMCPClient.mockImplementation(async () => {
      throw connectError
    })

    await expect(
      createMCPClientWithOAuthRedirect({
        url: 'https://mcp.example/mcp',
        callbackUrl: 'https://app.example/callback',
        tokenStore,
      }),
    ).rejects.toBe(connectError)
    expect(tokenStore.pending).toBeUndefined()
  })
})
