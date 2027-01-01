import { afterEach, describe, expect, it } from 'vitest'
import {
  createMCPClientWithOAuthRedirect,
  finishMCPOAuthRedirect,
} from '../src/oauth-redirect'
import { startProtectedServer } from './protected-server'
import type { McpOAuthPending, McpTokenSet } from '../src/oauth-redirect'

const clientMetadataUrl = 'https://app.example/oauth/client.json'
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(clientMetadataDocument: boolean) {
  const server = await startProtectedServer({ clientMetadataDocument })
  cleanups.push(() => server.close())
  let saved: McpTokenSet | undefined
  let pending: McpOAuthPending | undefined
  const tokenStore = {
    load: async () => saved,
    save: async (next: McpTokenSet) => {
      saved = next
    },
    clear: async () => {
      saved = undefined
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
  const options = {
    url: server.url,
    callbackUrl: 'https://app.example/callback',
    clientMetadataUrl,
    tokenStore,
  }
  const result = await createMCPClientWithOAuthRedirect(options)
  if (result.status !== 'redirect') throw new Error('Expected a redirect')
  const clientId = new URL(result.authorizationUrl).searchParams.get(
    'client_id',
  )
  return {
    server,
    options,
    tokenStore,
    clientId,
    state: new URL(result.authorizationUrl).searchParams.get('state') ?? '',
  }
}

describe('clientMetadataUrl', () => {
  it('is the client ID when the server supports metadata documents', async () => {
    const { server, options, tokenStore, clientId, state } = await setup(true)
    expect(clientId).toBe(clientMetadataUrl)

    const client = await finishMCPOAuthRedirect({
      ...options,
      code: 'code-1',
      state,
    })
    cleanups.push(() => client.close())

    expect(server.seen.registrations).toEqual([])
    expect(server.seen.tokenRequests[0]?.get('client_id')).toBe(
      clientMetadataUrl,
    )
    expect(await tokenStore.load()).toMatchObject({
      accessToken: 'access-1',
      client: { clientId: clientMetadataUrl, issuer: server.issuer },
    })
  })

  it('registers a client when the server does not support them', async () => {
    const { server, clientId } = await setup(false)
    expect(clientId).toBe('client-1')
    expect(server.seen.registrations).toHaveLength(1)
  })
})
