import { searchRequest } from './schema'
import { getPerplexityApiKeyFromEnv } from '../utils/api-key'
import { getPerplexityIntegrationHeaders } from '../utils/attribution'

export interface PerplexitySearchClientConfig {
  /** Perplexity API key. Falls back to `PERPLEXITY_API_KEY` / `PPLX_API_KEY` env vars. */
  apiKey?: string
  /** Override the API base URL (defaults to https://api.perplexity.ai). */
  baseURL?: string
  /** Optional `fetch` implementation; defaults to globalThis.fetch. */
  fetch?: typeof fetch
}

export interface PerplexitySearchRequest {
  /** The search query, or up to 5 queries. */
  query: string | ReadonlyArray<string>
  /** Maximum number of results to return (1–20). Defaults to the API default (10). */
  max_results?: number
  /** Maximum tokens of content to return per page. */
  max_tokens_per_page?: number
  /**
   * Restrict (or exclude) results by domain (max 20 entries).
   *
   * Hostnames, optional paths, or TLDs. Use bare entries to allowlist
   * (`["nytimes.com"]`) or `-` prefixed entries to denylist
   * (`["-pinterest.com"]`). Allow and deny entries must NOT be mixed.
   */
  search_domain_filter?: Array<string>
  /** Restrict results by recency: `hour | day | week | month | year`. */
  search_recency_filter?: 'hour' | 'day' | 'week' | 'month' | 'year'
  /** Only include results published on or after this date (m/d/yyyy). */
  search_after_date_filter?: string
  /** Only include results published on or before this date (m/d/yyyy). */
  search_before_date_filter?: string
}

export interface PerplexitySearchResult {
  title: string
  url: string
  snippet: string
  date?: string
  last_updated?: string
}

export interface PerplexitySearchResponse {
  id?: string
  results: Array<PerplexitySearchResult>
}

const DEFAULT_BASE_URL = 'https://api.perplexity.ai'

/**
 * Low-level HTTP client for the Perplexity Search API.
 *
 * Calls `POST {baseURL}/search` with bearer auth.
 */
export class PerplexitySearchClient {
  private readonly apiKey: string
  private readonly baseURL: string
  private readonly fetchImpl: typeof fetch

  constructor(config: PerplexitySearchClientConfig = {}) {
    const { apiKey } = config
    const resolvedApiKey =
      typeof apiKey === 'string' && apiKey.trim().length > 0
        ? apiKey
        : getPerplexityApiKeyFromEnv()

    this.apiKey = resolvedApiKey
    this.baseURL = (config.baseURL ?? DEFAULT_BASE_URL).replace(/\/$/, '')
    this.fetchImpl = config.fetch ?? globalThis.fetch
  }

  async search(
    request: PerplexitySearchRequest,
    init: { signal?: AbortSignal } = {},
  ): Promise<PerplexitySearchResponse> {
    const result = searchRequest.safeParse(request)
    if (!result.success)
      throw new Error(result.error.issues[0]?.message ?? result.error.message)
    const body = result.data
    if (!body.search_domain_filter?.length) delete body.search_domain_filter
    if (!body.search_after_date_filter) delete body.search_after_date_filter
    if (!body.search_before_date_filter) delete body.search_before_date_filter

    const response = await this.fetchImpl(`${this.baseURL}/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...getPerplexityIntegrationHeaders(),
      },
      body: JSON.stringify(body),
      signal: init.signal,
    })

    if (!response.ok) {
      const text = await safeReadText(response)
      throw new Error(
        `Perplexity Search API request failed: ${response.status} ${response.statusText}${
          text ? ` — ${text}` : ''
        }`,
      )
    }

    return parseSearchResponse(await response.json())
  }
}

function isSearchResult(value: unknown): value is PerplexitySearchResult {
  if (typeof value !== 'object' || value === null) return false
  const result = value as {
    title?: unknown
    url?: unknown
    snippet?: unknown
    date?: unknown
    last_updated?: unknown
  }
  return (
    typeof result.title === 'string' &&
    typeof result.url === 'string' &&
    typeof result.snippet === 'string' &&
    (result.date === undefined ||
      result.date === null ||
      typeof result.date === 'string') &&
    (result.last_updated === undefined ||
      result.last_updated === null ||
      typeof result.last_updated === 'string')
  )
}

function parseSearchResponse(value: unknown): PerplexitySearchResponse {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Perplexity Search API returned an invalid response.')
  }
  const data = value as { id?: unknown; results?: unknown }
  if (!Array.isArray(data.results) || !data.results.every(isSearchResult)) {
    throw new Error('Perplexity Search API returned an invalid response.')
  }
  return {
    ...(typeof data.id === 'string' ? { id: data.id } : {}),
    results: data.results.map((result) => ({
      title: result.title,
      url: result.url,
      snippet: result.snippet,
      ...(result.date ? { date: result.date } : {}),
      ...(result.last_updated ? { last_updated: result.last_updated } : {}),
    })),
  }
}

async function safeReadText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ''
  }
}
