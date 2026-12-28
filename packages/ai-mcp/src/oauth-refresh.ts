import { OAuthErrorCode } from '@modelcontextprotocol/client'
import { isRecord } from './events/value'

// The SDK only calls saveTokens after validating the response. Never
// keep a response in the shared cache if that callback cannot run.
function canSaveTokens(body: unknown) {
  return (
    isRecord(body) &&
    typeof body.access_token === 'string' &&
    body.access_token.length > 0 &&
    typeof body.token_type === 'string' &&
    (body.expires_in === undefined ||
      ((typeof body.expires_in === 'number' ||
        typeof body.expires_in === 'string') &&
        Number.isFinite(Number(body.expires_in)))) &&
    ['refresh_token', 'id_token', 'scope'].every(
      (key) => body[key] === undefined || typeof body[key] === 'string',
    )
  )
}

/**
 * One token refresh for parallel requests.
 *
 * The MCP SDK starts a refresh for each request that gets a 401. When the
 * authorization server rotates refresh tokens, it accepts the first refresh
 * and refuses the others with `invalid_grant`. The SDK then tells the provider
 * to drop its tokens, which are the new ones by then.
 */
export function shareRefreshes(baseFetch: typeof fetch | undefined) {
  /** The refresh of each refresh token, until its new tokens are saved. */
  const running = new Map<string, Promise<Response>>()
  const accepted = new Set<string>()
  const failed = new Set<string>()
  const sharedFetch: typeof fetch = async (input, init) => {
    const send = () => (baseFetch ?? fetch)(input, init)
    const token =
      init?.body instanceof URLSearchParams
        ? init.body.get('refresh_token')
        : null
    if (!token) return send()
    let refresh = running.get(token)
    if (!refresh) {
      refresh = send().then(async (response) => {
        // Some servers send an OAuth error with status 200: read the body.
        const body: unknown = await response
          .clone()
          .json()
          .catch(() => undefined)
        if (response.ok && canSaveTokens(body)) {
          failed.delete(token)
          accepted.add(token)
        } else {
          if (
            isRecord(body) &&
            (body.error === OAuthErrorCode.InvalidGrant ||
              body.error === OAuthErrorCode.InvalidClient ||
              body.error === OAuthErrorCode.UnauthorizedClient)
          )
            failed.add(token)
          running.delete(token)
        }
        return response
      })
      running.set(token, refresh)
      refresh.catch(() => running.delete(token))
    }
    return (await refresh).clone()
  }
  return {
    /** Use this `fetch` for the transport. */
    fetch: sharedFetch,
    /** Call this after the new tokens are saved: later requests read them. */
    saved: () => {
      for (const token of accepted) running.delete(token)
      accepted.clear()
    },
    /** True when the server did not accept `refreshToken` on this connection. */
    hasFailed: (refreshToken: string | undefined) =>
      refreshToken !== undefined && failed.has(refreshToken),
  }
}
