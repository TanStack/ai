import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMockConverse } from '@/lib/bedrock-converse'
import { z } from 'zod'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

const outputSchema = z.object({
  answer: z.string(),
})

/**
 * Runs chat({ outputSchema, stream: true }) against a Converse stream that
 * stops with stopReason='model_context_window_exceeded'.
 * The mock is `bedrockConverseStructuredOverflowMount` in global-setup.ts.
 */
export const Route = createFileRoute(
  '/api/bedrock-converse-structured-overflow',
)({
  server: {
    handlers: {
      POST: async () => {
        const adapter = createMockConverse(
          `${LLMOCK_DEFAULT_BASE}/bedrock-converse-structured-overflow`,
        )
        const events: Array<string> = []
        let errorCode = ''
        let errorMessage = ''
        let usage: unknown = null
        for await (const event of chat({
          threadId: 'bedrock-converse-structured-overflow-stream',
          adapter,
          messages: [{ role: 'user', content: 'Answer in JSON' }],
          outputSchema,
          stream: true,
          debug: false,
        })) {
          events.push(event.type)
          if (event.type === 'RUN_ERROR') {
            errorCode = event.code ?? ''
            errorMessage = event.error?.message ?? event.message ?? ''
            usage = event.usage ?? null
          }
        }
        return Response.json({
          events,
          errorCode,
          errorMessage,
          usage,
        })
      },
    },
  },
})
