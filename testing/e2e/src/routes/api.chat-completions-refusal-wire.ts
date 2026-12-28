import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import { z } from 'zod'

const MODEL = 'gpt-5.6-sol'

/**
 * A Chat Completions stream where the model refuses in two deltas, then the
 * connection fails before the `[DONE]` event.
 */
function refusalThenFailure(): Response {
  const events = ["I can't ", 'help with that.'].map((refusal) => ({
    id: 'chatcmpl-refusal',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    choices: [{ index: 0, delta: { refusal }, finish_reason: null }],
  }))
  const text = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join('')
  let sent = false
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return controller.error(new Error('socket hang up'))
      sent = true
      controller.enqueue(new TextEncoder().encode(text))
    },
  })
  return new Response(body, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

/**
 * The model refuses, then the stream fails. `mode=chat` streams a plain chat.
 * `mode=output` asks for structured output on its own call (JSON mode), and
 * `mode=combined` sends the schema with the chat call. The capturing `fetch`
 * needs no fixture.
 */
export const Route = createFileRoute('/api/chat-completions-refusal-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const mode = new URL(request.url).searchParams.get('mode')
        const adapter = openaiCompatibleText(MODEL, {
          baseURL: 'http://chat-completions.test/v1',
          apiKey: 'test-placeholder',
          maxRetries: 0,
          fetch: async () => refusalThenFailure(),
        })
        const messages = [{ role: 'user' as const, content: 'Do the thing.' }]

        if (mode === 'chat') {
          const events: Array<{
            type: string
            code?: string
            message?: string
          }> = []
          for await (const chunk of chat({
            threadId: 'chat-completions-refusal',
            adapter,
            messages,
          })) {
            events.push({
              type: chunk.type,
              ...('code' in chunk && { code: chunk.code }),
              ...('message' in chunk && { message: chunk.message }),
            })
          }
          return Response.json({ events })
        }

        try {
          const result = await chat({
            threadId: 'chat-completions-refusal-output',
            adapter,
            messages,
            outputSchema: z.object({ title: z.string() }),
            ...(mode === 'output' && {
              modelOptions: { response_format: { type: 'json_object' } },
            }),
          })
          return Response.json({ result })
        } catch (error) {
          return Response.json({
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
  },
})
