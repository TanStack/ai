import { defineAgent } from '@tanstack/ai'
import { z } from 'zod'
import { researcher, searchErrors } from './researcher-agent'
import type { SubagentsBag } from '@tanstack/ai'

const limit = 5
const textPart = z.object({ type: z.literal('text'), text: z.string() })

export function canSearch(peer: string | undefined) {
  return (
    import.meta.env.DEV &&
    (peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1')
  )
}

const search = z.object({
  query: z.preprocess(
    (content) =>
      Array.isArray(content)
        ? content.map((part) => textPart.safeParse(part).data?.text).join('')
        : content,
    z.string().trim().min(1).max(500),
  ),
  domain: z
    .hostname()
    .toLowerCase()
    .regex(/\.[a-z0-9-]+$/),
})

const response = z.object({
  results: z.array(
    z.object({
      title: z.string().nullish(),
      url: z.string(),
      description: z.string().nullish(),
    }),
  ),
})

export function sourcePlan(input: unknown): SubagentsBag | Response {
  const parsed = search.safeParse(input)
  if (!parsed.success) {
    return new Response(searchErrors[400], { status: 400 })
  }
  const key = process.env.CONTEXT_DEV_API_KEY?.trim()
  if (!key || !/^[!-~]+$/.test(key)) {
    return new Response(searchErrors[503], { status: 503 })
  }
  const { query, domain } = parsed.data
  const agent = defineAgent({
    ...researcher,
    run: async ({ input: { task }, abortSignal }) => {
      const timeout = AbortSignal.timeout(15000)
      const result = await fetch('https://api.context.dev/v1/search', {
        method: 'POST',
        redirect: 'error',
        signal: abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: task,
          limit,
          index: { id: 'web', includeDomains: [domain], languages: ['en'] },
        }),
      }).catch(() => null)
      if (!result?.ok) throw new Error('Source search failed.')
      const data = response.safeParse(await result.json().catch(() => null))
      if (!data.success) throw new Error('Invalid search response.')
      const sources = data.data.results.slice(0, limit).flatMap((row) => {
        const url = URL.parse(row.url)
        if (
          url?.protocol !== 'https:' ||
          url.username ||
          url.password ||
          !(url.hostname === domain || url.hostname.endsWith(`.${domain}`))
        )
          return []
        return [
          [row.title, url.href, row.description].filter(Boolean).join('\n'),
        ]
      })
      const text = sources.join('\n\n')
      if (text.includes(key)) throw new Error('Invalid search response.')
      return text || 'No matching sources.'
    },
  })
  return {
    agents: [agent],
    router: () => ({ name: agent.name, input: { task: query } }),
    strategy: 'handoff',
  }
}
