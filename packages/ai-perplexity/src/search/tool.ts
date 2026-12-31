import { toolDefinition } from '@tanstack/ai'
import { z } from 'zod'
import { PerplexitySearchClient } from './client'
import { searchInput } from './schema'
import type { PerplexitySearchClientConfig } from './client'

const outputSchema = z.object({
  results: z.array(
    z.object({
      title: z.string(),
      url: z.string(),
      snippet: z.string(),
      date: z.string().optional(),
      last_updated: z.string().optional(),
    }),
  ),
})

/**
 * Build a TanStack AI tool that performs real-time web search via Perplexity.
 *
 * Returns `{ results: Array<{ title, url, snippet, date?, last_updated? }> }`
 * for citation/grounding in an LLM agent loop.
 *
 * @example
 * ```ts
 * import { chat } from '@tanstack/ai'
 * import { openaiText } from '@tanstack/ai-openai'
 * import { perplexitySearchTool } from '@tanstack/ai-perplexity'
 *
 * const search = perplexitySearchTool({ defaultMaxResults: 5 })
 * chat({ adapter: openaiText('gpt-5.2'), tools: [search], messages })
 * ```
 */
export function perplexitySearchTool(
  config: PerplexitySearchClientConfig & {
    /** Override the tool name (defaults to `perplexity_search`). */
    name?: string
    /** Override the tool description shown to the model. */
    description?: string
    /** Default max_results applied when the model does not provide one. */
    defaultMaxResults?: number
  } = {},
) {
  const { name, description, defaultMaxResults, ...clientConfig } = config
  if (!searchInput.shape.max_results.safeParse(defaultMaxResults).success) {
    throw new Error('defaultMaxResults must be an integer between 1 and 20.')
  }

  // Lazily construct the client so missing API keys don't blow up at import
  // time (e.g. on bundlers that statically evaluate module top-level).
  let client: PerplexitySearchClient | null = null
  const getClient = () => {
    if (!client) client = new PerplexitySearchClient(clientConfig)
    return client
  }

  return toolDefinition({
    name: name ?? 'perplexity_search',
    description:
      description ??
      'Search the web for up-to-date information using the Perplexity Search API. Returns a ranked list of web results with titles, URLs, snippets, and optional publication dates.',
    inputSchema: searchInput,
    outputSchema,
  }).server(async (args, ctx) => {
    const response = await getClient().search(
      {
        query: args.query,
        max_results: args.max_results ?? defaultMaxResults,
        search_domain_filter: args.search_domain_filter,
        search_recency_filter: args.search_recency_filter,
        search_after_date_filter: args.search_after_date_filter,
        search_before_date_filter: args.search_before_date_filter,
      },
      { signal: ctx?.abortSignal },
    )

    return {
      results: response.results.map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.snippet,
        ...(result.date ? { date: result.date } : {}),
        ...(result.last_updated ? { last_updated: result.last_updated } : {}),
      })),
    }
  })
}
