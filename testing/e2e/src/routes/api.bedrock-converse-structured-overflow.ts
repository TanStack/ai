import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { BedrockConverseTextAdapter } from '@tanstack/ai-bedrock'
import { NodeHttpHandler } from '@smithy/node-http-handler'
import { z } from 'zod'
import type { ResolvedBedrockAuth } from '@tanstack/ai-bedrock'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0'

class Http1ConverseAdapter extends BedrockConverseTextAdapter<typeof MODEL> {
  protected override buildClientConfig(
    resolved: ResolvedBedrockAuth,
    region: string,
    endpoint: string | undefined,
  ) {
    return {
      ...super.buildClientConfig(resolved, region, endpoint),
      requestHandler: new NodeHttpHandler(),
    }
  }
}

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
        const adapter = new Http1ConverseAdapter(
          {
            apiKey: 'sk-e2e-test-dummy-key',
            baseURL: `${LLMOCK_DEFAULT_BASE}/bedrock-converse-structured-overflow`,
            region: 'us-east-1',
          },
          MODEL,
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
