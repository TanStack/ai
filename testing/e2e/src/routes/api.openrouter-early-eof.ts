import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenRouterText } from '@tanstack/ai-openrouter'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

const CUT_BODY =
  'data: {"id":"chatcmpl-cut","object":"chat.completion.chunk","created":0,"model":"openai/gpt-5","choices":[{"index":0,"delta":{"role":"assistant","content":"half a sentence"},"finish_reason":null}]}\n\n'

export const Route = createFileRoute('/api/openrouter-early-eof')({
  server: {
    handlers: {
      POST: async () => {
        // Answer with a normal 200 SSE body that closes after one content frame:
        // no finish_reason, no usage tail and no [DONE], unlike a truncated read.
        const wrapFetch = () => async () =>
          new Response(CUT_BODY, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          })

        const adapter = createOpenRouterText('openai/gpt-5', DUMMY_KEY)

        const types: Array<string> = []
        let error: string | null = null
        try {
          for await (const event of chat({
            threadId: 'openrouter-early-eof',
            adapter,
            messages: [{ role: 'user', content: 'say hello' }],
            wrapFetch,
          })) {
            types.push(event.type)
          }
        } catch (caught) {
          error = caught instanceof Error ? caught.message : String(caught)
        }

        return Response.json({ types, error })
      },
    },
  },
})
