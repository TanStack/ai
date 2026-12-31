/**
 * Thin TanStack Source REST client. Token and fetch are injected so tests
 * never touch the network and callers control auth.
 */

export interface SourceClient {
  rest: (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ) => Promise<unknown>
  /**
   * GET every page of a Source list (`{ items, next }`). Stops when `next` is
   * null, or before the first item for which `until` returns true.
   */
  paginate: <T>(
    path: string,
    options?: { until?: (item: T) => boolean },
  ) => Promise<Array<T>>
}

export interface SourceClientOptions {
  token: string
  /** For example `https://source.tanstack.com/api/v1`, with no trailing `/`. */
  baseUrl: string
  fetchImpl?: typeof fetch
  /** Per-request deadline; a stalled connection aborts instead of hanging the job. */
  timeoutMs?: number
}

interface Page<T> {
  items: Array<T>
  next: string | null
}

function withCursor(path: string, cursor: string) {
  const separator = path.includes('?') ? '&' : '?'
  return `${path}${separator}cursor=${encodeURIComponent(cursor)}`
}

/**
 * Create a Source client. `path` arguments start with `/` and are relative to
 * `baseUrl`, for example `/repos/TanStack/ai/pulls?state=open`.
 * Throws `Source REST <METHOD> <path> -> HTTP <status>: <body start>` on a
 * response that is not 2xx.
 */
export function createSourceClient(options: SourceClientOptions): SourceClient {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000
  const headers = {
    authorization: `Bearer ${options.token}`,
    accept: 'application/json',
    'content-type': 'application/json',
    'user-agent': 'tanstack-ai-maintainer-toolset',
  }

  async function rest(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const response = await fetchImpl(`${options.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(
        `Source REST ${method} ${path} -> HTTP ${response.status}: ${text.slice(0, 500)}`,
      )
    }
    return text.length > 0 ? JSON.parse(text) : null
  }

  return {
    rest,

    async paginate<T>(
      path: string,
      paginateOptions?: { until?: (item: T) => boolean },
    ) {
      const until = paginateOptions?.until
      const all: Array<T> = []
      let pagePath = path
      for (;;) {
        const payload = await rest('GET', pagePath)
        const isPage =
          typeof payload === 'object' &&
          payload !== null &&
          'items' in payload &&
          Array.isArray(payload.items)
        if (!isPage) {
          throw new Error(
            `Source REST GET ${pagePath} -> expected { items, next }, got: ${JSON.stringify(payload).slice(0, 200)}`,
          )
        }
        // The JSON shape is not checked per item: callers name T for the list they read.
        const page = payload as Page<T>
        for (const item of page.items) {
          if (until?.(item)) return all
          all.push(item)
        }
        if (typeof page.next !== 'string' || page.next === '') return all
        pagePath = withCursor(path, page.next)
      }
    },
  }
}
