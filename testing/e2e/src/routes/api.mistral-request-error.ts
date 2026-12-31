import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMistralText } from '@tanstack/ai-mistral'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

const ERROR_BODY = {
  object: 'error',
  message: 'Rate limit exceeded',
  type: 'rate_limited',
  param: null,
  code: '1300',
}

/**
 * Runs chat() against a Mistral request that fails with HTTP 429 and a JSON
 * error body. `wrapFetch` answers the adapter's raw stream request.
 */
export const Route = createFileRoute('/api/mistral-request-error')({
  server: {
    handlers: {
      POST: async () => {
        const adapter = createMistralText('mistral-large-latest', DUMMY_KEY)
        const wrapFetch = () => async () =>
          Response.json(ERROR_BODY, { status: 429 })
        const result: Record<string, unknown> = {}
        try {
          for await (const event of chat({
            threadId: 'mistral-request-error',
            adapter,
            messages: [{ role: 'user', content: 'Reply' }],
            wrapFetch,
          })) {
            if (event.type === 'RUN_ERROR') {
              const tanstack = event.metadata?.tanstack
              result.message = event.message
              result.status = tanstack?.status
              result.errorType = tanstack?.errorType
              result.rawEvent = event.rawEvent
            }
          }
        } catch {
          // The RUN_ERROR above already reported the failure.
        }
        return Response.json(result)
      },
    },
  },
})
