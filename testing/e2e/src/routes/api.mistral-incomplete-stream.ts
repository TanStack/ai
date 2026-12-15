import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMistralText } from '@tanstack/ai-mistral'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

// One content chunk, then `[DONE]` with no finish_reason ever sent.
const CUT_BODY =
  'data: {"id":"cmpl-cut","object":"chat.completion.chunk","created":0,"model":"mistral-large-latest","choices":[{"index":0,"delta":{"role":"assistant","content":"partial"},"finish_reason":null}]}\n\ndata: [DONE]\n\n'

/**
 * Runs chat() against a Mistral stream that ends before a finish_reason.
 * `wrapFetch` answers the adapter's raw stream request with the cut body.
 */
export const Route = createFileRoute('/api/mistral-incomplete-stream')({
  server: {
    handlers: {
      POST: async () => {
        const adapter = createMistralText('mistral-large-latest', DUMMY_KEY)
        const wrapFetch = () => async () =>
          new Response(CUT_BODY, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          })
        const result = {
          events: new Array<string>(),
          text: '',
          finishCount: 0,
          errorCount: 0,
          errorCode: '',
        }
        try {
          for await (const event of chat({
            threadId: 'mistral-incomplete-stream',
            adapter,
            messages: [{ role: 'user', content: 'Reply' }],
            wrapFetch,
            middleware: [
              {
                name: 'observe',
                onFinish: () => {
                  result.finishCount++
                },
                onError: () => {
                  result.errorCount++
                },
              },
            ],
          })) {
            result.events.push(event.type)
            if (event.type === 'TEXT_MESSAGE_CONTENT') {
              result.text += event.delta
            }
            if (event.type === 'RUN_ERROR') result.errorCode = event.code ?? ''
          }
        } catch {
          // The RUN_ERROR above already reported the failure.
        }
        return Response.json(result)
      },
    },
  },
})
