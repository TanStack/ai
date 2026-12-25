import type { JSONSchema, LazyToolsConfig } from '../../../types'

/**
 * Extract the first sentence of a description (up to the first ., !, or ?
 * followed by whitespace or end-of-string). Falls back to the whole trimmed
 * string when there is no sentence terminator.
 */
export function firstSentence(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  const match = trimmed.match(/^.*?[.!?](?=\s|$)/)
  return (match ? match[0] : trimmed).trim()
}

/**
 * Render one entry in a lazy-tool catalog according to `includeDescription`.
 * - 'none' (default) → bare name (preserves legacy chat behavior)
 * - 'first-sentence' → `name — <first sentence>`
 * - 'full' → `name — <full description>`
 * Falls back to the bare name when there is no description.
 */
export function renderLazyCatalogEntry(
  name: string,
  description: string,
  includeDescription: LazyToolsConfig['includeDescription'] = 'none',
): string {
  if (includeDescription === 'none' || !description.trim()) return name
  const desc =
    includeDescription === 'first-sentence'
      ? firstSentence(description)
      : description.trim()
  return desc ? `${name} — ${desc}` : name
}

/**
 * Words that show up in almost every tool description ("A tool to…").
 * They must not decide the top 10.
 */
const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'for',
  'of',
  'and',
  'or',
  'in',
  'on',
  'with',
  'tool',
  'tools',
  'function',
  'functions',
])

/**
 * Lowercase words of a text, split at non-alphanumerics and camelCase. Most
 * singular and plural words become one form: "query" and "queries", "branch"
 * and "branches", but not "index" and "indices". "news" and "ios" stay,
 * because they are not the plural of "new" and "io".
 */
function words(text: string): Set<string> {
  return new Set(
    text
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 0 && !STOP_WORDS.has(word))
      .map((word) =>
        word
          .replace(/(?<=..(?:ch|sh|s|x|z))es?$/, '')
          .replace(/(?<=..)(?<!s|^new|^io)s$/, '')
          .replace(/(?<=..)(ie|y)$/, 'i'),
      ),
  )
}

/**
 * Lazy tools that match a search query, best match first (BM25). A query word
 * scores more when fewer tools have it, when it is in the name of the tool,
 * and when the tool has a short text. Common words such as "a", "to", and
 * "tool" do not score. At most `limit` tools (default 10).
 */
// ponytail: BM25 on whole words, no synonyms. Swap in embeddings here if
// recall on large catalogs is not good enough.
export function searchLazyTools<
  TTool extends { name: string; description: string },
>(tools: Iterable<TTool>, query: string, limit = 10): Array<TTool> {
  const asked = words(query)
  if (asked.size === 0) return []
  const entries = Array.from(tools, (tool) => ({
    tool,
    name: words(tool.name),
    all: words(`${tool.name} ${tool.description}`),
    score: 0,
  }))
  const averageSize =
    entries.reduce((sum, { all }) => sum + all.size, 0) / entries.length
  for (const word of asked) {
    const matches = entries.filter(({ all }) => all.has(word))
    const rarity = Math.log(
      1 + (entries.length - matches.length + 0.5) / (matches.length + 0.5),
    )
    for (const match of matches) {
      const weight = match.name.has(word) ? 3 : 1
      const length = 0.25 + (0.75 * match.all.size) / averageSize
      match.score += (rarity * weight) / (weight + 1.2 * length)
    }
  }
  return entries
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.tool)
}

/**
 * Discovery input when `lazyToolsConfig.catalog` is `'search'`.
 * `query` and `toolNames` are both optional. The handler rejects a call
 * that has neither. Root `properties` keep the fields visible to providers
 * that copy only `type` / `properties` / `required`. There is no `anyOf`:
 * a sibling `anyOf` is unsatisfiable after OpenAI strict conversion.
 */
export const lazySearchInputSchema: JSONSchema = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description:
        'What you need to do, in a few words. Returns the best matching tools.',
    },
    toolNames: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exact names of tools to discover.',
    },
  },
}
