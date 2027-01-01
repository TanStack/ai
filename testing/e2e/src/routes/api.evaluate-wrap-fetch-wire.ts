import { createFileRoute } from '@tanstack/react-router'
import { boolean, decide } from '@tanstack/ai'
import { createGeminiDecider } from '@tanstack/ai-gemini'
import { createNeonDecider } from '@tanstack/ai-neon'
import { createOpenaiDecider } from '@tanstack/ai-openai'
import { createTypesafeDecider } from '@tanstack/ai-typesafe'
import type { FetchWrapper } from '@tanstack/ai'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const BASE = `${LLMOCK_DEFAULT_BASE}/evaluate-wrap-fetch`

/** The same call for every provider: one question, and a wrapper that adds a header. */
const call = {
  state: 'Please refund the extra payment.',
  questions: {
    refund: boolean({
      instructions: 'Is the customer asking for a refund?',
    }),
  },
  wrapFetch: ((next) => (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set('x-wrap-fetch', 'e2e-trace')
    return next(input, { ...init, headers })
  }) satisfies FetchWrapper,
}

async function decideWith(provider: string, testId: string) {
  const defaultHeaders = { 'X-Test-Id': testId }
  switch (provider) {
    case 'openai':
      return decide({
        ...call,
        adapter: createOpenaiDecider('gpt-6-luna', DUMMY_KEY, {
          baseURL: `${BASE}/v1`,
          defaultHeaders,
          maxRetries: 0,
        }),
      })
    case 'gemini':
      return decide({
        ...call,
        adapter: createGeminiDecider('gemini-decision-1', DUMMY_KEY, {
          baseURL: BASE,
          defaultHeaders,
        }),
      })
    case 'typesafe':
      return decide({
        ...call,
        adapter: createTypesafeDecider('jev-latest', DUMMY_KEY, {
          baseURL: BASE,
          defaultHeaders,
        }),
      })
    case 'neon':
      return decide({
        ...call,
        adapter: createNeonDecider('typesafeai-jev-1-14-0', DUMMY_KEY, {
          baseURL: BASE,
          defaultHeaders,
        }),
      })
    default:
      return undefined
  }
}

/**
 * POST /api/evaluate-wrap-fetch-wire runs one `decide()` call with the given
 * provider and a `wrapFetch` that adds a header, so the
 * `/evaluate-wrap-fetch` aimock mount shows whether the header reached the
 * provider.
 */
export const Route = createFileRoute('/api/evaluate-wrap-fetch-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body: unknown = await request.json()
        if (typeof body !== 'object' || body === null) {
          return Response.json(
            { error: 'Expected a JSON object' },
            { status: 400 },
          )
        }
        const testId =
          'testId' in body && typeof body.testId === 'string' ? body.testId : ''
        const provider =
          'provider' in body && typeof body.provider === 'string'
            ? body.provider
            : ''
        const result = await decideWith(provider, testId)
        if (!result) {
          return Response.json({ error: 'Unknown provider' }, { status: 400 })
        }
        return Response.json({ refund: result.refund.value })
      },
    },
  },
})
