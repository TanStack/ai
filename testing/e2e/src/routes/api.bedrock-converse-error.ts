import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMockConverse } from '@/lib/bedrock-converse'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

/**
 * Runs chat() against a Converse request that fails with a
 * `ValidationException`. The mock is `bedrockConverseErrorMount` in
 * global-setup.ts.
 */
export const Route = createFileRoute('/api/bedrock-converse-error')({
  server: {
    handlers: {
      POST: async () => {
        const adapter = createMockConverse(
          `${LLMOCK_DEFAULT_BASE}/bedrock-converse-error`,
        )
        const result: Record<string, unknown> = {}
        for await (const event of chat({
          threadId: 'bedrock-converse-error',
          adapter,
          messages: [{ role: 'user', content: 'Reply' }],
          debug: false,
        })) {
          if (event.type === 'RUN_ERROR') {
            const tanstack = event.metadata?.tanstack
            result.message = event.message
            result.errorType = tanstack?.errorType
            result.status = tanstack?.status
            result.requestId = tanstack?.requestId
          }
        }
        return Response.json(result)
      },
    },
  },
})
