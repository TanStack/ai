import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { BedrockConverseTextAdapter } from '@tanstack/ai-bedrock'
import { NodeHttpHandler } from '@smithy/node-http-handler'
import type { ResolvedBedrockAuth } from '@tanstack/ai-bedrock'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0'

/** HTTP/1.1, because aimock does not speak HTTP/2 (see the cache route). */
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

/**
 * Runs chat() against a Converse request that fails with a
 * `ValidationException`. The mock is `bedrockConverseErrorMount` in
 * global-setup.ts.
 */
export const Route = createFileRoute('/api/bedrock-converse-error')({
  server: {
    handlers: {
      POST: async () => {
        const adapter = new Http1ConverseAdapter(
          {
            apiKey: 'sk-e2e-test-dummy-key',
            baseURL: `${LLMOCK_DEFAULT_BASE}/bedrock-converse-error`,
            region: 'us-east-1',
          },
          MODEL,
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
