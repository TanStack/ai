import { getApiKeyFromEnv } from '@tanstack/ai-utils'

/**
 * Configuration for the Cohere HTTP client used by the adapters in this
 * package. Requests are made with plain `fetch` — no Cohere SDK dependency.
 */
export interface CohereClientConfig {
  /** Cohere API key. */
  apiKey: string

  /**
   * Base URL for every request (defaults to `https://api.cohere.com`). Same
   * option name as the other adapters, so a gateway config can be spread into
   * any of them. Wins over `baseUrl` when both are set.
   */
  baseURL?: string

  /** Alias of `baseURL`. */
  baseUrl?: string

  /**
   * Headers sent with every request. Same option name as the other adapters.
   * Wins over `headers` when both are set.
   */
  defaultHeaders?: Record<string, string>

  /** Alias of `defaultHeaders`. */
  headers?: Record<string, string>

  /**
   * Cohere's embed API does not fetch remote image URLs itself. When this is
   * enabled the adapter downloads http(s) image URLs and inlines them as
   * base64 `data:` URIs before sending the request. Disabled by default.
   */
  allowUrlFetch?: boolean

  /** Request timeout in milliseconds for API and image URL fetches (default: 30_000). */
  timeout?: number
}

export const COHERE_DEFAULT_BASE_URL = 'https://api.cohere.com'

/** Resolve the effective base URL (no trailing slash) and headers. */
export function resolveCohereTransport(config: CohereClientConfig): {
  baseUrl: string
  headers: Record<string, string>
} {
  return {
    baseUrl: (
      config.baseURL ??
      config.baseUrl ??
      COHERE_DEFAULT_BASE_URL
    ).replace(/\/+$/, ''),
    headers: config.defaultHeaders ?? config.headers ?? {},
  }
}

/**
 * Gets Cohere API key from environment variables.
 *
 * Looks for `COHERE_API_KEY` in:
 * - `process.env` (Node.js)
 * - `window.env` (Browser with injected env)
 *
 * @throws Error if COHERE_API_KEY is not found
 */
export function getCohereApiKeyFromEnv(): string {
  return getApiKeyFromEnv('COHERE_API_KEY')
}

/**
 * `read` runs before the deadline is cleared, so a stall while consuming
 * the body still aborts. A timeout rejects with `TimeoutError`. `AbortError`
 * stays reserved for the caller's signal.
 */
export async function fetchWithTimeout<T>(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  read: (response: Response) => Promise<T>,
  send: typeof fetch = fetch,
): Promise<T> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => {
    controller.abort(
      new DOMException(
        `Request timed out after ${timeoutMs}ms`,
        'TimeoutError',
      ),
    )
  }, timeoutMs)
  const callerSignal = init?.signal
  const onAbort = () => controller.abort(callerSignal?.reason)
  if (callerSignal?.aborted) onAbort()
  else callerSignal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await send(url, { ...init, signal: controller.signal })
    return await read(response)
  } finally {
    clearTimeout(timeoutId)
    callerSignal?.removeEventListener('abort', onAbort)
  }
}
