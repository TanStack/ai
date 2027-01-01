import { createFileRoute } from '@tanstack/react-router'
import { chat, toolDefinition } from '@tanstack/ai'
import { createMockConverse } from '@/lib/bedrock-converse'
import { z } from 'zod'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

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
          const adapter = createMockConverse(
            `${LLMOCK_DEFAULT_BASE}/bedrock-converse-incomplete-stream/${scenario}`,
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
