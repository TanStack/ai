import { z } from 'zod'

const emptyQuery = 'PerplexitySearchClient.search requires a non-empty `query`.'
const query = z.string(emptyQuery).trim().min(1, emptyQuery)
const resultLimit = 'max_results must be an integer between 1 and 20.'
const tokenLimit = 'max_tokens_per_page must be a positive integer.'
const emptyDomain =
  'search_domain_filter entries must be non-empty domains, optionally prefixed with `-`.'

export const searchInput = z.object({
  query: query.describe('The search query string.'),
  max_results: z
    .number(resultLimit)
    .int(resultLimit)
    .min(1, resultLimit)
    .max(20, resultLimit)
    .optional()
    .describe(
      'Maximum number of results to return. Defaults to defaultMaxResults when configured, otherwise the API default (10).',
    ),
  search_domain_filter: z
    .array(
      z
        .string(emptyDomain)
        .trim()
        .refine((entry) => entry.length > 0 && entry !== '-', emptyDomain),
    )
    .max(20, 'search_domain_filter must contain at most 20 entries.')
    .refine(
      (entries) =>
        entries.every(
          (entry) => entry.startsWith('-') === entries[0]?.startsWith('-'),
        ),
      'search_domain_filter cannot mix allowlist and denylist entries. Use only `-domain.com` for negation, or only bare domains for allowlist.',
    )
    .optional()
    .describe(
      'Restrict results by domain (max 20). Use bare hostnames to allowlist (e.g. ["nytimes.com"]) or "-domain.com" to denylist. Allow and deny entries must NOT be mixed.',
    ),
  search_recency_filter: z
    .enum(['hour', 'day', 'week', 'month', 'year'])
    .optional()
    .describe('Only include results from the given recency window.'),
  search_after_date_filter: z
    .string()
    .optional()
    .describe(
      'Only include results published on or after this date (m/d/yyyy).',
    ),
  search_before_date_filter: z
    .string()
    .optional()
    .describe(
      'Only include results published on or before this date (m/d/yyyy).',
    ),
})

// The HTTP client also takes batched queries and a per-page token limit.
export const searchRequest = searchInput.extend({
  query: z
    .union([query, z.array(query).min(1, emptyQuery)], emptyQuery)
    .refine(
      (value) => typeof value === 'string' || value.length <= 5,
      'query array must contain at most 5 entries.',
    ),
  max_tokens_per_page: z.int(tokenLimit).positive(tokenLimit).optional(),
})
