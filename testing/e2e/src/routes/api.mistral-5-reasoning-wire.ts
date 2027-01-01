import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMistralText } from '@tanstack/ai-mistral'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const MODEL = 'mistral-5-flash'

const chunk = (delta: unknown, finishReason: string | null = null) =>
  `data: ${JSON.stringify({
    id: 'cmpl-mistral-5',
    object: 'chat.completion.chunk',
    created: 0,
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`

const STREAM_BODY =
  chunk({
    content: [
      { type: 'thinking', thinking: [{ type: 'text', text: 'Read it.' }] },
    ],
  }) +
  chunk({ content: 'A contract.' }, 'stop') +
  'data: [DONE]\n\n'

/**
 * Runs Mistral 5 with reasoning and a PDF. `wrapFetch` records the request
 * and answers with a thinking chunk before the text.
 */
export const Route = createFileRoute('/api/mistral-5-reasoning-wire')({
  server: {
    handlers: {
      POST: async () => {
        let body: Record<string, unknown> = {}
        let thinking = ''
        let text = ''
        const stream = chat({
          threadId: 'mistral-5-reasoning-wire',
          adapter: createMistralText(MODEL, DUMMY_KEY),
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', content: 'What is this?' },
                {
                  type: 'document',
                  source: { type: 'url', value: 'https://example.com/a.pdf' },
                },
              ],
            },
          ],
          reasoning: 'max',
          wrapFetch: () => async (input, init) => {
            body = await new Request(input, init).json()
            return new Response(STREAM_BODY, {
              headers: { 'content-type': 'text/event-stream' },
            })
          },
        })
        for await (const event of stream) {
          if (event.type === 'REASONING_MESSAGE_CONTENT')
            thinking += event.delta
          if (event.type === 'TEXT_MESSAGE_CONTENT') text += event.delta
        }
        return Response.json({
          model: body.model,
          reasoningEffort: body.reasoning_effort,
          messages: body.messages,
          thinking,
          text,
        })
      },
    },
  },
})
