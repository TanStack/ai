import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
  OAuthTokens,
  StoredOAuthClientInformation,
} from '@modelcontextprotocol/client'
import { createMCPClient } from './client'
import { shareRefreshes } from './oauth-refresh'
import type { MCPClient } from './client'
import type { MCPClientOptions } from './types'

export type McpTokenSet = {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scope?: string
  client?: {
    clientId: string
    clientSecret?: string
    issuer?: string
  }
}

/** PKCE + client registration saved between redirect and callback. */
export type McpOAuthPending = {
  codeVerifier: string
  client?: {
    clientId: string
    clientSecret?: string
    issuer?: string
  }
  /** Restored on callback so discovery is not repeated with a different AS. */
  discovery?: OAuthDiscoveryState
}

export type McpTokenStore = {
  load: () => Promise<McpTokenSet | undefined>
  save: (tokens: McpTokenSet) => Promise<void>
  /** For your sign-out. The helper never calls it: a new sign-in calls `save`. */
  clear: () => Promise<void>
  /** Optional but required for a multi-request redirect flow. */
  loadPending?: () => Promise<McpOAuthPending | undefined>
  savePending?: (pending: McpOAuthPending) => Promise<void>
  clearPending?: () => Promise<void>
}

export type CreateMCPClientWithOAuthRedirectOptions = {
  /** Streamable HTTP MCP server URL. */
  url: string
  /** Must match the redirect URI registered with the authorization server. */
  callbackUrl: string
  tokenStore: McpTokenStore
  /**
   * An OAuth client that you registered with the authorization server. The
   * helper then registers no client. `issuer` is the `issuer` in the metadata
   * of that server. When a sign-in or a refresh finds another issuer, the
   * helper throws and does not send the secret.
   */
  registeredClient?: {
    clientId: string
    clientSecret?: string
    issuer: string
  }
  /** Shown on the consent screen. Default `'TanStack AI'`. */
  clientName?: string
  /**
   * The `https` URL of your client ID metadata document. When the
   * authorization server supports these documents, this URL is the client ID.
   * Otherwise the helper registers a client.
   */
  clientMetadataUrl?: string
  /** OAuth scopes. Default: whatever the server offers. */
  scopes?: ReadonlyArray<string>
  /** Extra MCP client options (prefix, toolFilter, …). `transport` is set by this helper. */
  client?: Omit<MCPClientOptions, 'transport'>
  fetch?: typeof fetch
}

export type MCPClientWithOAuthResult =
  | { status: 'connected'; client: MCPClient }
  | { status: 'redirect'; authorizationUrl: string }

function storedClientFromPending(
  pendingClient: NonNullable<McpOAuthPending['client']>,
): StoredOAuthClientInformation {
  return {
    client_id: pendingClient.clientId,
    ...(pendingClient.clientSecret
      ? { client_secret: pendingClient.clientSecret }
      : {}),
    ...(pendingClient.issuer ? { issuer: pendingClient.issuer } : {}),
  }
}

async function tokenStoreProvider(
  options: {
    redirectUri: string
    clientName: string
    registeredClient: CreateMCPClientWithOAuthRedirectOptions['registeredClient']
    clientMetadataUrl: string | undefined
    scopes: ReadonlyArray<string> | undefined
    tokenStore: McpTokenStore
    /** When true, `tokens()` returns saved credentials (reconnect path). */
    useSavedTokens: boolean
    refreshes: ReturnType<typeof shareRefreshes>
  },
  hooks: {
    onRedirect?: (
      url: URL,
      client: StoredOAuthClientInformation | undefined,
    ) => void
  },
): Promise<OAuthClientProvider> {
  if (
    options.registeredClient &&
    // Without an issuer, the SDK sends the secret to any server.
    !(options.registeredClient.clientId && options.registeredClient.issuer)
  ) {
    throw new Error('registeredClient needs a clientId and an issuer')
  }
  const registered =
    options.registeredClient &&
    storedClientFromPending(options.registeredClient)
  let client: StoredOAuthClientInformation | undefined
  let verifier = ''
  let discovery: OAuthDiscoveryState | undefined
  /** The saved refresh token that the server refused. */
  let refusedToken: string | undefined
  const isRefused = (saved: McpTokenSet) =>
    refusedToken !== undefined && saved.refreshToken === refusedToken
  // Fresh-auth / callback start: hide pre-existing store tokens so the SDK
  // begins authorization. After `saveTokens`, flip this so the new bearer is
  // available for the post-callback connection.
  let allowStoredTokens = options.useSavedTokens
  // Reconnect with saved tokens must ignore leftover PKCE pending data so a
  // later refresh does not mix the old access token with a different client_id.
  if (!options.useSavedTokens) {
    const pending = await options.tokenStore.loadPending?.()
    if (pending?.codeVerifier) verifier = pending.codeVerifier
    if (pending?.discovery) discovery = pending.discovery
    if (pending?.client) {
      client = storedClientFromPending(pending.client)
    }
  }
  return {
    get redirectUrl() {
      return options.redirectUri
    },
    clientMetadataUrl: options.clientMetadataUrl,
    get clientMetadata() {
      return {
        client_name: options.clientName,
        redirect_uris: [options.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...(options.scopes?.length ? { scope: options.scopes.join(' ') } : {}),
      }
    },
    clientInformation: async () => {
      if (registered) return registered
      const saved = await options.tokenStore.load()
      const savedClient =
        saved?.client && !isRefused(saved)
          ? storedClientFromPending(saved.client)
          : undefined
      // Another sign-in can save tokens that belong to another client.
      if (allowStoredTokens && savedClient) client = savedClient
      if (client) return client
      if (!options.useSavedTokens || refusedToken !== undefined) {
        const pendingNow = await options.tokenStore.loadPending?.()
        if (pendingNow?.client) {
          client = storedClientFromPending(pendingNow.client)
          return client
        }
      }
      client = savedClient
      return client
    },
    // Without this method, the SDK registers no client, and it throws when
    // `registered` belongs to another authorization server.
    saveClientInformation: registered
      ? undefined
      : (information) => {
          client = information
        },
    tokens: async () => {
      if (!allowStoredTokens) return undefined
      const saved = await options.tokenStore.load()
      if (!saved || isRefused(saved)) return undefined
      // The same store may outlive a change in application registration.
      if (
        registered &&
        (saved.client?.clientId !== registered.client_id ||
          saved.client.issuer !== registered.issuer)
      )
        return undefined
      return {
        access_token: saved.accessToken,
        token_type: 'Bearer',
        ...(saved.refreshToken ? { refresh_token: saved.refreshToken } : {}),
        ...(saved.expiresAt !== undefined
          ? {
              expires_in: Math.max(
                0,
                Math.floor((saved.expiresAt - Date.now()) / 1000),
              ),
            }
          : {}),
        ...(saved.scope ? { scope: saved.scope } : {}),
        ...(saved.client?.issuer ? { issuer: saved.client.issuer } : {}),
      } satisfies OAuthTokens
    },
    saveTokens: async (tokens) => {
      const information = registered ?? client
      if (!information) {
        throw new Error('The MCP SDK saved OAuth tokens before the client.')
      }
      // SDK parses OAuthTokensSchema (access_token: string); still reject empty
      // so we never persist a McpTokenSet that cannot authorize.
      if (
        typeof tokens.access_token !== 'string' ||
        tokens.access_token.length === 0
      ) {
        throw new Error('MCP OAuth token response is missing access_token')
      }
      const stampedIssuer =
        'issuer' in tokens &&
        typeof tokens.issuer === 'string' &&
        tokens.issuer.length > 0
          ? tokens.issuer
          : information.issuer
      await options.tokenStore.save({
        accessToken: tokens.access_token,
        ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
        ...(typeof tokens.expires_in === 'number'
          ? { expiresAt: Date.now() + tokens.expires_in * 1000 }
          : {}),
        ...(tokens.scope ? { scope: tokens.scope } : {}),
        client: {
          clientId: information.client_id,
          // The secret of a registered client stays in the app config.
          ...(information.client_secret && !registered
            ? { clientSecret: information.client_secret }
            : {}),
          ...(stampedIssuer ? { issuer: stampedIssuer } : {}),
        },
      })
      options.refreshes.saved()
      await options.tokenStore.clearPending?.()
      allowStoredTokens = true
    },
    // The SDK calls this when the server refuses a refresh or a code. The
    // store keeps its tokens: another request or process can save new ones at
    // the same time, and a delete here would remove them. This connection
    // ignores a refused refresh token, so the user signs in again, and that
    // sign-in replaces the tokens.
    invalidateCredentials: async () => {
      const saved = await options.tokenStore.load()
      if (!options.refreshes.hasFailed(saved?.refreshToken)) return
      refusedToken = saved?.refreshToken
      client = undefined
    },
    redirectToAuthorization: (url) => {
      if (!hooks.onRedirect) {
        throw new Error(
          'MCP OAuth requires a browser redirect, but no redirect handler is set.',
        )
      }
      hooks.onRedirect(url, client)
    },
    saveCodeVerifier: (value) => {
      verifier = value
    },
    codeVerifier: () => verifier,
    saveDiscoveryState: (state) => {
      discovery = state
    },
    discoveryState: () => discovery,
  }
}

async function persistPending(
  tokenStore: McpTokenStore,
  provider: OAuthClientProvider,
  information: StoredOAuthClientInformation | undefined,
): Promise<void> {
  if (!tokenStore.savePending) {
    throw new Error(
      'tokenStore.savePending is required for the OAuth redirect flow across requests',
    )
  }
  const verifier =
    typeof provider.codeVerifier === 'function' ? provider.codeVerifier() : ''
  const discovery = await provider.discoveryState?.()
  await tokenStore.savePending({
    codeVerifier: typeof verifier === 'string' ? verifier : await verifier,
    ...(information
      ? {
          client: {
            clientId: information.client_id,
            ...(information.client_secret
              ? { clientSecret: information.client_secret }
              : {}),
            ...(information.issuer ? { issuer: information.issuer } : {}),
          },
        }
      : {}),
    ...(discovery ? { discovery } : {}),
  })
}

// The SDK validates the initial token endpoint. A redirect could replay
// the form (including a client secret) at a different destination.
function oauthFetch(
  options: CreateMCPClientWithOAuthRedirectOptions,
): typeof fetch {
  const send = options.fetch ?? fetch
  if (!options.registeredClient?.clientSecret) return send
  return (input, init) =>
    init?.body instanceof URLSearchParams && init.body.has('grant_type')
      ? send(input, { ...init, redirect: 'error' })
      : send(input, init)
}

/**
 * Connect to an OAuth-protected MCP server.
 *
 * - When tokens are already in `tokenStore`, returns `{ status: 'connected' }`.
 * - If those tokens are rejected and consent is required, returns a redirect.
 * - Otherwise returns `{ status: 'redirect', authorizationUrl }` — send the
 *   user there, then call {@link finishMCPOAuthRedirect} with the `code`.
 *
 * For a redirect that spans HTTP requests, `tokenStore` must implement
 * `loadPending` / `savePending` / `clearPending`.
 */
export async function createMCPClientWithOAuthRedirect(
  options: CreateMCPClientWithOAuthRedirectOptions,
): Promise<MCPClientWithOAuthResult> {
  const saved = await options.tokenStore.load()
  let authorizationUrl: string | undefined
  let redirectClient: StoredOAuthClientInformation | undefined
  const refreshes = shareRefreshes(oauthFetch(options))
  const provider = await tokenStoreProvider(
    {
      redirectUri: options.callbackUrl,
      clientName: options.clientName ?? 'TanStack AI',
      registeredClient: options.registeredClient,
      clientMetadataUrl: options.clientMetadataUrl,
      scopes: options.scopes,
      tokenStore: options.tokenStore,
      useSavedTokens: Boolean(saved?.accessToken),
      refreshes,
    },
    {
      onRedirect: (url, client) => {
        redirectClient = options.registeredClient ? undefined : client
        authorizationUrl = url.href
      },
    },
  )

  try {
    const client = await createMCPClient({
      ...options.client,
      transport: {
        type: 'http',
        url: options.url,
        authProvider: provider,
        fetch: refreshes.fetch,
      },
    })
    return { status: 'connected', client }
  } catch (error) {
    // Auth redirect before the session opens is expected. Other failures
    // (offline server, bad URL, …) must stay visible.
    if (!authorizationUrl) throw error
  }
  // Keep the client that built the URL even if the token store changes.
  await persistPending(options.tokenStore, provider, redirectClient)
  return { status: 'redirect', authorizationUrl }
}

/**
 * Finish an OAuth redirect: exchange `code`, save tokens, return a connected
 * MCP client. Call this from your callback route.
 *
 * Prefer `callbackParams` (the full callback query) when the authorization
 * server may send `iss`. `code` + optional `iss` also works.
 */
export async function finishMCPOAuthRedirect(
  options: CreateMCPClientWithOAuthRedirectOptions &
    (
      | { callbackParams: URLSearchParams; code?: never; iss?: never }
      | { code: string; iss?: string; callbackParams?: never }
    ),
): Promise<MCPClient> {
  const refreshes = shareRefreshes(oauthFetch(options))
  const provider = await tokenStoreProvider(
    {
      redirectUri: options.callbackUrl,
      clientName: options.clientName ?? 'TanStack AI',
      registeredClient: options.registeredClient,
      clientMetadataUrl: options.clientMetadataUrl,
      scopes: options.scopes,
      tokenStore: options.tokenStore,
      useSavedTokens: false,
      refreshes,
    },
    {},
  )
  const transport = new StreamableHTTPClientTransport(new URL(options.url), {
    authProvider: provider,
    fetch: refreshes.fetch,
  })
  if ('callbackParams' in options && options.callbackParams) {
    await transport.finishAuth(options.callbackParams)
  } else {
    await transport.finishAuth(options.code, options.iss)
  }
  return createMCPClient({
    ...options.client,
    transport,
  })
}

/**
 * Build a {@link McpTokenStore} scoped to one user + server id.
 * Back it with your DB / KV via `backend`.
 */
export function createUserMcpTokenStore(options: {
  userId: string
  serverId: string
  backend: {
    get: (userId: string, serverId: string) => Promise<McpTokenSet | undefined>
    set: (
      userId: string,
      serverId: string,
      tokens: McpTokenSet,
    ) => Promise<void>
    delete: (userId: string, serverId: string) => Promise<void>
    getPending?: (
      userId: string,
      serverId: string,
    ) => Promise<McpOAuthPending | undefined>
    setPending?: (
      userId: string,
      serverId: string,
      pending: McpOAuthPending,
    ) => Promise<void>
    deletePending?: (userId: string, serverId: string) => Promise<void>
  }
}): McpTokenStore {
  const { userId, serverId, backend } = options
  const getPending = backend.getPending?.bind(backend)
  const setPending = backend.setPending?.bind(backend)
  const deletePending = backend.deletePending?.bind(backend)
  return {
    load: () => backend.get(userId, serverId),
    save: (tokens) => backend.set(userId, serverId, tokens),
    clear: () => backend.delete(userId, serverId),
    loadPending: getPending ? () => getPending(userId, serverId) : undefined,
    savePending: setPending
      ? (pending) => setPending(userId, serverId, pending)
      : undefined,
    clearPending: deletePending
      ? () => deletePending(userId, serverId)
      : undefined,
  }
}
