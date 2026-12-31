import type { FetchWrapper } from '@tanstack/ai'
import { withVercelGatewayDefaults } from './client'
import type { VercelGatewayClientConfig } from './client'

/** The `<kind>` in `POST /v4/ai/<kind>-model` and `ai-<kind>-model-specification-version`. */
export type GatewayModelKind =
  | 'speech'
  | 'transcription'
  | 'video'
  | 'reranking'
  | 'decision'

export interface GatewayModelRequest {
  kind: GatewayModelKind
  /** Sub-route after `<kind>-model`, e.g. video `start` and `status`. */
  path?: 'start' | 'status'
  model: string
  body: Record<string, unknown>
  abortSignal?: AbortSignal
  /** Wraps the fetch of this one request. */
  wrapFetch?: FetchWrapper
}

const DEFAULT_ORIGIN = 'https://ai-gateway.vercel.sh'

/** The gateway rejects the request with 400 when this header is absent. */
const GATEWAY_PROTOCOL_VERSION = '0.0.1'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extraRequestHeaders(defaultHeaders: unknown) {
  const headers: Record<string, string> = {}
  if (typeof Headers !== 'undefined' && defaultHeaders instanceof Headers) {
    const entries = defaultHeaders.entries()
    for (const [key, value] of entries) headers[key] = value
    return headers
  }
  if (Array.isArray(defaultHeaders)) {
    for (const entry of defaultHeaders) {
      if (!Array.isArray(entry)) continue
      const [key, value] = entry
      if (typeof key === 'string' && typeof value === 'string') {
        headers[key] = value
      }
    }
    return headers
  }
  if (!isRecord(defaultHeaders)) return headers
  const keys = Object.keys(defaultHeaders)
  for (const key of keys) {
    const value = defaultHeaders[key]
    if (typeof value === 'string') headers[key] = value
  }
  return headers
}

function gatewayOrigin(baseURL: string | null | undefined) {
  if (!baseURL) return DEFAULT_ORIGIN
  try {
    return new URL(baseURL).origin
  } catch {
    return DEFAULT_ORIGIN
  }
}

/**
 * Resolves the gateway origin, headers and API key once, and returns `post`,
 * which sends `POST <origin>/v4/ai/<kind>-model[/<path>]` and gives back the
 * parsed JSON body. Only the origin of `baseURL` is used.
 *
 * `post` throws an `Error` with a numeric `status` when the response is not ok.
 */
export function createGatewayModelCaller(config: VercelGatewayClientConfig) {
  // withVercelGatewayDefaults spreads defaultHeaders, which drops a Headers
  // instance and the tuple-array form. Flatten them to a record first.
  const defaults = withVercelGatewayDefaults({
    ...config,
    defaultHeaders: extraRequestHeaders(config.defaultHeaders),
  })
  const origin = gatewayOrigin(defaults.baseURL)
  const extraHeaders = extraRequestHeaders(defaults.defaultHeaders)

  return async function post({
    kind,
    path,
    model,
    body,
    abortSignal,
    wrapFetch,
  }: GatewayModelRequest) {
    const url = `${origin}/v4/ai/${kind}-model${path ? `/${path}` : ''}`
    // Read at call time so a fetch stubbed after construction is still used.
    const base = config.fetch ?? fetch
    const send = wrapFetch ? wrapFetch(base) : base
    const response = await send(url, {
      method: 'POST',
      headers: {
        ...extraHeaders,
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        'ai-gateway-protocol-version': GATEWAY_PROTOCOL_VERSION,
        [`ai-${kind}-model-specification-version`]: '4',
        'ai-model-id': model,
      },
      body: JSON.stringify(body),
      ...(abortSignal ? { signal: abortSignal } : {}),
    })

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw Object.assign(
        new Error(
          `Vercel Gateway ${kind} request failed: ${response.status} ${response.statusText}${
            detail ? ` — ${detail}` : ''
          }`,
        ),
        { status: response.status },
      )
    }

    const json: unknown = await response.json()
    return json
  }
}
