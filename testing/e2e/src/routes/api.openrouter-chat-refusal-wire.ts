import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenRouterText } from '@tanstack/ai-openrouter'
import { HTTPClient } from '@openrouter/sdk'
import { z } from 'zod'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

/**
 * A Chat Completions stream where the model refuses in two deltas. With
 * `cutOff`, the connection fails after them, before the `[DONE]` event.
 */
function refusalStream(model: string, cutOff: boolean): Response {
  const chunk = (delta: unknown, finishReason: string | null) => ({
    id: 'chatcmpl-refusal',
    object: 'chat.completion.chunk',
    created: 0,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })
  const events = [
    chunk({ role: 'assistant', content: null, refusal: "I can't " }, null),
    chunk({ refusal: 'help with that.' }, 'stop'),
  ]
  const text = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join('')
  let sent = false
  const cutOffBody = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return controller.error(new Error('socket hang up'))
      sent = true
      controller.enqueue(new TextEncoder().encode(text))
    },
  })
  return new Response(cutOff ? cutOffBody : `${text}data: [DONE]\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

/**
 * OpenRouter Chat Completions answers with `delta.refusal` and no content.
 * `mode=chat` streams a plain chat. `mode=output` asks for structured output
 * on its own call, and `mode=combined` uses a model that sends the schema with
 * the chat call. `cutOff=true` makes the stream fail after the refusal. The
 * capturing `fetch` needs no fixture.
 */
export const Route = createFileRoute('/api/openrouter-chat-refusal-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { searchParams } = new URL(request.url)
        const mode = searchParams.get('mode')
        const cutOff = searchParams.get('cutOff') === 'true'
        const model =
          mode === 'combined' ? 'openai/gpt-5.2' : 'anthropic/claude-opus-4.1'
        const httpClient = new HTTPClient({
          fetcher: async () => refusalStream(model, cutOff),
        })
        const adapter = createOpenRouterText(model, DUMMY_KEY, {
          serverURL: 'http://openrouter.test/api/v1',
          httpClient,
        })
        const messages = [{ role: 'user' as const, content: 'Do the thing.' }]

        if (mode === 'chat') {
          const events: Array<{
            type: string
            code?: string
            message?: string
          }> = []
          for await (const chunk of chat({
            threadId: 'openrouter-chat-refusal',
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
            threadId: 'openrouter-chat-refusal-output',
            adapter,
            messages,
            outputSchema: z.object({ title: z.string() }),
          })
          return Response.json({ result })
        } catch (error) {
          return Response.json({
            error: error instanceof Error ? error.message : String(error),
            code: (error as { code?: unknown }).code,
          })
        }
      },
    },
  },
})
