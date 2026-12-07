import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMistralText } from '@tanstack/ai-mistral'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

function makeTextStream(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const events = [
    {
      id: 'cmpl-text',
      model: 'mistral-large-latest',
      object: 'chat.completion.chunk',
      created: 0,
      choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }],
    },
    {
      id: 'cmpl-text',
      model: 'mistral-large-latest',
      object: 'chat.completion.chunk',
      created: 0,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    },
  ]
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
}

/**
 * Returns the Mistral request body for a chat call that mixes string and
 * object-form `systemPrompts`.
 */
export const Route = createFileRoute('/api/mistral-system-prompts-wire')({
  server: {
    handlers: {
      POST: async () => {
        let requestBody: unknown
        try {
          const adapter = createMistralText('mistral-large-latest', DUMMY_KEY)
          for await (const _chunk of chat({
            threadId: 'mistral-system-prompts-wire',
            adapter,
            systemPrompts: ['Be concise.', { content: 'Answer in French.' }],
            messages: [{ role: 'user', content: 'Hi' }],
            // Capture this call's request only. Swapping `globalThis.fetch`
            // would also catch other routes' requests.
            wrapFetch: (next) => async (input, init) => {
              const request =
                input instanceof Request ? input : new Request(input, init)
              if (!request.url.includes('/v1/chat/completions')) {
                return next(input, init)
              }
              requestBody = JSON.parse(await request.text())
              return new Response(makeTextStream(), {
                headers: { 'Content-Type': 'text/event-stream' },
              })
            },
          })) {
            // drain
          }
          return Response.json({ ok: true, requestBody })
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
