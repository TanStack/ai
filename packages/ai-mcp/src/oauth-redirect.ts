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

const PENDING_TTL_MS = 10 * 60 * 1000
const STATE_PATTERN = /^[a-f0-9]{64}$/

function createOAuthState(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

async function matchesOAuthState(
  expected: string,
  received: string,
): Promise<boolean> {
  // Use native MAC verification for the constant-time comparison.
  const key = await crypto.subtle.generateKey(
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
  const encoder = new TextEncoder()
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(expected),
  )
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(received))
}

/** OAuth transaction saved between redirect and callback. */
export type McpOAuthPending = {
  codeVerifier: string
  /** Callback state. The callback rejects a record without it. */
  state: string
  /** Epoch milliseconds. The callback rejects a record without it. */
  expiresAt: number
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
  loadPending: () => Promise<McpOAuthPending | undefined>
  /** Save every field. The callback needs all of them. */
  savePending: (pending: McpOAuthPending) => Promise<void>
  /**
   * Atomically delete the pending record if its state matches. Return `true`
   * only if this call deleted it.
   */
  consumePending: (state: string) => Promise<boolean>
  /** For your own cancel route. The redirect helpers do not call it. */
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
    pending?: McpOAuthPending
    refreshes: ReturnType<typeof shareRefreshes>
  },
  hooks: {
    onRedirect?: (
      url: URL,
      client: StoredOAuthClientInformation | undefined,
    ) => void
    state?: () => string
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
    let pending = options.pending
    if (!pending) {
      // Ignore an expired record: its client or discovery data can be stale,
      // and a new start would save them again.
      const stored = await options.tokenStore.loadPending()
      if (stored && stored.expiresAt > Date.now()) pending = stored
    }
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
    state: hooks.state,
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
      if (refusedToken !== undefined) {
        const pendingNow = await options.tokenStore.loadPending()
        if (pendingNow?.client && pendingNow.expiresAt > Date.now()) {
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
      allowStoredTokens = true
    },
    // The SDK calls this when the server refuses a refresh or a code. The
    // store keeps its tokens: another request or process can save new ones at
    // the same time, and a delete here would remove them. This connection
    // ignores a refused refresh token, so the user signs in again, and that
    // sign-in replaces the tokens.
    invalidateCredentials: async () => {
      // A rejected code exchange says nothing about the saved tokens, which
      // another session can own. The SDK then retries: keep the callback client
      // so the retry reports the server's error, not a missing client.
      if (options.pending && !allowStoredTokens) return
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

/** Report a store that drops or changes a field, which is not an expired state. */
function assertCompletePending(pending: McpOAuthPending): void {
  let field: keyof McpOAuthPending
  if (!pending.codeVerifier) field = 'codeVerifier'
  else if (!STATE_PATTERN.test(pending.state)) field = 'state'
  else if (!Number.isFinite(pending.expiresAt)) field = 'expiresAt'
  else return
  throw new Error(
    `The pending MCP OAuth record has a missing or invalid \`${field}\`. The token store must return every field as it was saved. Then start a new authorization.`,
  )
}

async function persistPending(
  tokenStore: McpTokenStore,
  provider: OAuthClientProvider,
  state: string,
  information: StoredOAuthClientInformation | undefined,
): Promise<void> {
  const verifier =
    typeof provider.codeVerifier === 'function' ? provider.codeVerifier() : ''
  const discovery = await provider.discoveryState?.()
  await tokenStore.savePending({
    codeVerifier: typeof verifier === 'string' ? verifier : await verifier,
    state,
    expiresAt: Date.now() + PENDING_TTL_MS,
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
 *   user there, then call {@link finishMCPOAuthRedirect} with the callback query.
 *
 * Scope the pending data in `tokenStore` to the browser session that starts
 * the redirect.
 */
export async function createMCPClientWithOAuthRedirect(
  options: CreateMCPClientWithOAuthRedirectOptions,
): Promise<MCPClientWithOAuthResult> {
  const saved = await options.tokenStore.load()
  let authorizationUrl: string | undefined
  let state: string | undefined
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
      state: () => (state ??= createOAuthState()),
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
  if (!state) throw new Error('MCP OAuth redirect is missing state')
  // Keep the client that built the URL even if the token store changes.
  await persistPending(options.tokenStore, provider, state, redirectClient)
  return { status: 'redirect', authorizationUrl }
}

/**
 * Finish an OAuth redirect: exchange `code`, save tokens, return a connected
 * MCP client. Call this from your callback route.
 *
 * Prefer `callbackParams` (the full callback query) when the authorization
 * server may send `iss`. `code` + `state` + optional `iss` also works.
 */
export async function finishMCPOAuthRedirect(
  options: CreateMCPClientWithOAuthRedirectOptions &
    (
      | {
          callbackParams: URLSearchParams
          code?: never
          state?: never
          iss?: never
        }
      | { code: string; state: string; iss?: string; callbackParams?: never }
    ),
): Promise<MCPClient> {
  const { tokenStore } = options
  const callbackParams = options.callbackParams
    ? new URLSearchParams(options.callbackParams)
    : undefined
  const states = callbackParams?.getAll('state') ?? [options.state]
  const [state] = states
  const code = options.code ?? ''
  // An error callback has no code. `finishAuth` reports its error below, after
  // the state check.
  if (
    (!callbackParams && !code) ||
    states.length !== 1 ||
    !state ||
    !STATE_PATTERN.test(state)
  ) {
    throw new Error('MCP OAuth callback requires a code and a valid state')
  }

  const serverUrl = new URL(options.url)
  const pending = await tokenStore.loadPending()
  if (pending) assertCompletePending(pending)
  if (
    !pending ||
    !(await matchesOAuthState(pending.state, state)) ||
    pending.expiresAt <= Date.now() ||
    !(await tokenStore.consumePending(pending.state))
  ) {
    throw new Error(
      'MCP OAuth state is invalid or expired. Start a new authorization.',
    )
  }

  const refreshes = shareRefreshes(oauthFetch(options))
  const provider = await tokenStoreProvider(
    {
      redirectUri: options.callbackUrl,
      clientName: options.clientName ?? 'TanStack AI',
      registeredClient: options.registeredClient,
      clientMetadataUrl: options.clientMetadataUrl,
      scopes: options.scopes,
      tokenStore,
      useSavedTokens: false,
      pending,
      refreshes,
    },
    {},
  )
  const transport = new StreamableHTTPClientTransport(serverUrl, {
    authProvider: provider,
    fetch: refreshes.fetch,
  })
  if (callbackParams) {
    await transport.finishAuth(callbackParams)
  } else {
    await transport.finishAuth(code, options.iss)
  }
  return createMCPClient({
    ...options.client,
    transport,
  })
}

/**
 * Build a {@link McpTokenStore} scoped to one user + server id.
 * Back it with your database via `backend`. The backend must also scope pending
 * records to the browser session.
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
    getPending: (
      userId: string,
      serverId: string,
    ) => Promise<McpOAuthPending | undefined>
    setPending: (
      userId: string,
      serverId: string,
      pending: McpOAuthPending,
    ) => Promise<void>
    deletePending?: (userId: string, serverId: string) => Promise<void>
    /** Delete only the record with this state, in one atomic operation. */
    consumePending: (
      userId: string,
      serverId: string,
      state: string,
    ) => Promise<boolean>
  }
}): McpTokenStore {
  const { userId, serverId, backend } = options
  const deletePending = backend.deletePending?.bind(backend)
  return {
    load: () => backend.get(userId, serverId),
    save: (tokens) => backend.set(userId, serverId, tokens),
    clear: () => backend.delete(userId, serverId),
    loadPending: () => backend.getPending(userId, serverId),
    savePending: (pending) => backend.setPending(userId, serverId, pending),
    clearPending: deletePending
      ? () => deletePending(userId, serverId)
      : undefined,
    consumePending: (state) => backend.consumePending(userId, serverId, state),
  }
}
