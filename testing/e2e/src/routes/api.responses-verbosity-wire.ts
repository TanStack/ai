import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import type { FetchWrapper } from '@tanstack/ai'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'

const outputSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    price: { type: 'number' },
    reason: { type: 'string' },
    rating: { type: 'number' },
  },
  required: ['name', 'price', 'reason', 'rating'],
}

/**
 * Wire check for the `verbosity` model option on the OpenAI Responses API
 * (#2291). The route records the raw request bodies with `wrapFetch`,
 * because aimock's journal normalizes bodies. `mode` picks the call:
 * - `chat`: streamed chat with no schema.
 * - `structured`: `await chat({ outputSchema })`.
 * - `structured-stream`: `chat({ outputSchema, stream: true })`.
 */
export const Route = createFileRoute('/api/responses-verbosity-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url)
        const testId = url.searchParams.get('testId') ?? undefined
        const mode = url.searchParams.get('mode') ?? 'chat'

        const bodies: Array<Record<string, unknown>> = []
        const capture: FetchWrapper = (next) => async (input, init) => {
          const body = new Request(input, init).clone()
          bodies.push(JSON.parse(await body.text()) as Record<string, unknown>)
          return next(input, init)
        }

        const adapter = createOpenaiChat('gpt-5.4-mini', DUMMY_KEY, {
          baseURL: `${LLMOCK_DEFAULT_BASE}/v1`,
          defaultHeaders: testId ? { 'X-Test-Id': testId } : undefined,
        })
        const modelOptions = { verbosity: 'low' as const }

        try {
          if (mode === 'structured') {
            await chat({
              threadId: 'responses-verbosity-wire',
              adapter,
              messages: [
                {
                  role: 'user',
                  content: '[structured] recommend a guitar as json',
                },
              ],
              modelOptions,
              outputSchema,
              wrapFetch: capture,
            })
          } else if (mode === 'structured-stream') {
            for await (const _ of chat({
              threadId: 'responses-verbosity-wire',
              adapter,
              messages: [
                {
                  role: 'user',
                  content: '[structured-stream] recommend a guitar as json',
                },
              ],
              modelOptions,
              outputSchema,
              stream: true,
              wrapFetch: capture,
            })) {
              // Drain the stream. The test checks only the request bodies.
            }
          } else {
            for await (const _ of chat({
              threadId: 'responses-verbosity-wire',
              adapter,
              messages: [
                { role: 'user', content: '[chat] recommend a guitar' },
              ],
              modelOptions,
              wrapFetch: capture,
            })) {
              // Drain the stream. The test checks only the request bodies.
            }
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            bodies,
          })
        }

        return Response.json({ ok: true, bodies })
      },
    },
  },
})
