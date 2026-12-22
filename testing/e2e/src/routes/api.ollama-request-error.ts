import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOllamaChat } from '@tanstack/ai-ollama'

/**
 * Runs chat() against an Ollama request that fails with HTTP 404, the answer
 * for a model that is not pulled. `wrapFetch` answers the SDK's request.
 */
export const Route = createFileRoute('/api/ollama-request-error')({
  server: {
    handlers: {
      POST: async () => {
        const wrapFetch = () => async () =>
          Response.json({ error: "model 'nope' not found" }, { status: 404 })
        const result: Record<string, unknown> = {}
        for await (const event of chat({
          threadId: 'ollama-request-error',
          adapter: createOllamaChat('nope'),
          messages: [{ role: 'user', content: 'Reply' }],
          wrapFetch,
        })) {
          if (event.type === 'RUN_ERROR') {
            result.message = event.message
            result.status = event.metadata?.tanstack?.status
          }
        }
        return Response.json(result)
      },
    },
  },
})
