import { createFileRoute } from '@tanstack/react-router'
import { chat, toolDefinition } from '@tanstack/ai'
import { BedrockConverseTextAdapter } from '@tanstack/ai-bedrock'
import { NodeHttpHandler } from '@smithy/node-http-handler'
import { z } from 'zod'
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
 * POST ?scenario=cut runs chat() against a Converse stream that ends in the
 * middle of a tool call, with no `messageStop`. `?scenario=complete` gets the
 * whole stream, and `?scenario=malformed` a `malformed_tool_use` stop with no
 * content. The mock is `bedrockConverseIncompleteStreamMount` in
 * global-setup.ts.
 */
export const Route = createFileRoute('/api/bedrock-converse-incomplete-stream')(
  {
    server: {
      handlers: {
        POST: async ({ request }) => {
          const scenario = new URL(request.url).searchParams.get('scenario')
          const adapter = new Http1ConverseAdapter(
            {
              apiKey: 'sk-e2e-test-dummy-key',
              baseURL: `${LLMOCK_DEFAULT_BASE}/bedrock-converse-incomplete-stream/${scenario}`,
              region: 'us-east-1',
            },
            MODEL,
          )
          // No server implementation: a complete call stops the run for the client.
          const lookup = toolDefinition({
            name: 'lookup',
            description: 'Looks something up.',
            inputSchema: z.object({ query: z.string() }),
          })
          const result = {
            events: new Array<string>(),
            text: '',
            finishCount: 0,
            errorCount: 0,
            errorCode: '',
          }
          for await (const event of chat({
            threadId: 'bedrock-converse-incomplete-stream',
            adapter,
            tools: [lookup],
            messages: [{ role: 'user', content: 'Reply' }],
            debug: false,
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
            if (event.type === 'TEXT_MESSAGE_CONTENT')
              result.text += event.delta
            if (event.type === 'RUN_ERROR') result.errorCode = event.code ?? ''
          }
          return Response.json(result)
        },
      },
    },
  },
)
