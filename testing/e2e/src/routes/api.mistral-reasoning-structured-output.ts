import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMistralText } from '@tanstack/ai-mistral'
import { z } from 'zod'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const MODEL = 'mistral-small-latest'

const STREAM_BODY = `data: ${JSON.stringify({
  id: 'cmpl-text',
  object: 'chat.completion.chunk',
  created: 0,
  model: MODEL,
  choices: [{ index: 0, delta: { content: 'Paris.' }, finish_reason: 'stop' }],
})}\n\ndata: [DONE]\n\n`

// With reasoning on, Mistral sends `content` as a list of chunks.
const STRUCTURED_BODY = {
  id: 'cmpl-structured',
  object: 'chat.completion',
  created: 0,
  model: MODEL,
  choices: [
    {
      index: 0,
      message: {
        role: 'assistant',
        content: [
          {
            type: 'thinking',
            thinking: [{ type: 'text', text: 'France, so Paris.' }],
          },
          { type: 'text', text: '{"city":"Paris"}' },
        ],
      },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 8, completion_tokens: 20, total_tokens: 28 },
}

/**
 * Runs chat({ outputSchema }) with reasoning on. `wrapFetch` answers the
 * structured output request with a thinking chunk before the JSON text chunk.
 */
export const Route = createFileRoute(
  '/api/mistral-reasoning-structured-output',
)({
  server: {
    handlers: {
      POST: async () => {
        let reasoningEffort: unknown
        try {
          const data = await chat({
            threadId: 'mistral-reasoning-structured-output',
            adapter: createMistralText(MODEL, DUMMY_KEY),
            messages: [{ role: 'user', content: 'Capital of France?' }],
            reasoning: 'high',
            outputSchema: z.object({ city: z.string() }),
            wrapFetch: () => async (input, init) => {
              const body = await new Request(input, init).json()
              if (body.stream) {
                return new Response(STREAM_BODY, {
                  headers: { 'content-type': 'text/event-stream' },
                })
              }
              reasoningEffort = body.reasoning_effort
              return Response.json(STRUCTURED_BODY)
            },
          })
          return Response.json({ ok: true, data, reasoningEffort })
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
  },
})
