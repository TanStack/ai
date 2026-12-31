import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createMockConverse } from '@/lib/bedrock-converse'
import { z } from 'zod'
import type { BedrockConverseModels } from '@tanstack/ai-bedrock'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

const outputSchema = z.object({
  answer: z.string(),
})

/**
 * Runs chat({ outputSchema }), with and without streaming, on a Claude model
 * that rejects a forced tool. The mock is
 * `bedrockConverseStructuredNoForcedToolMount` in global-setup.ts.
 */
export const Route = createFileRoute(
  '/api/bedrock-converse-structured-no-forced-tool',
)({
  server: {
    handlers: {
      POST: async () => {
        const options = {
          threadId: 'bedrock-converse-structured-no-forced-tool',
          adapter: createMockConverse(
            `${LLMOCK_DEFAULT_BASE}/bedrock-converse-structured-no-forced-tool`,
            undefined,
            // Not in the Bedrock catalog yet.
            'us.anthropic.claude-opus-5-5-v1:0' as BedrockConverseModels,
          ),
          messages: [
            {
              role: 'user' as const,
              content: 'What is the capital of France?',
            },
          ],
          outputSchema,
          debug: false,
        }
        let streamed: unknown = null
        let error = ''
        for await (const event of chat({ ...options, stream: true })) {
          if (event.type === 'RUN_ERROR') error = event.message
          if (
            event.type === 'CUSTOM' &&
            event.name === 'structured-output.complete'
          ) {
            streamed = event.value.object
          }
        }
        const result = await chat({ ...options, stream: false }).catch(
          (e: unknown) => String(e),
        )
        return Response.json({ streamed, error, result })
      },
    },
  },
})
