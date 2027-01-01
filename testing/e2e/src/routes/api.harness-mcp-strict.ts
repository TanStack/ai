import { createFileRoute } from '@tanstack/react-router'
import { createHarnessHost, defineHarness } from '@tanstack/ai-harness'
import { createMCPClient } from '@tanstack/ai-mcp'
import { createHarnessMcpServer } from '@tanstack/ai-mcp/harness'
import { memoryPersistence } from '@tanstack/ai-persistence'
import { createTextAdapter } from '@/lib/providers'

/**
 * The built-in tools of `createHarnessMcpServer` over a real MCP client.
 * The model is the OpenAI adapter against aimock
 * (`fixtures/harness/mcp-strict.json`). The server has no `filePaths`.
 *
 * The route lists the `chat` input, then calls `chat` and `status` with
 * valid arguments and with arguments they do not know.
 */
export const Route = createFileRoute('/api/harness-mcp-strict')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const testId = new URL(request.url).searchParams.get('testId')
        const harness = defineHarness({
          name: 'e2e/harness-mcp-strict',
          adapter: createTextAdapter(
            'openai',
            undefined,
            undefined,
            testId ?? undefined,
          ).adapter,
        })
        const host = createHarnessHost({ persistence: memoryPersistence() })
        try {
          const server = await createHarnessMcpServer({
            host,
            harness,
            openAccess: true,
          })
          const mcp = await createMCPClient({
            transport: {
              type: 'http',
              url: 'https://harness.example.com/mcp',
              fetch: (input, init) => server.fetch(new Request(input, init)),
            },
          })
          try {
            const tools = await mcp.tools()
            const chatTool = tools.find((tool) => tool.name === 'chat')
            const message = '[harness-mcp-strict] what is in this picture'
            const image = { url: 'https://example.com/dot.png' }
            return Response.json({
              chatInput: chatTool?.inputSchema,
              valid: await mcp.callTool('chat', {
                message,
                attachments: [image],
              }),
              unknownArgument: await mcp.callTool('chat', {
                message,
                attachment: image,
              }),
              attachmentUnknown: await mcp.callTool('chat', {
                message,
                attachments: [{ ...image, size: 5 }],
              }),
              pathAttachment: await mcp.callTool('chat', {
                message,
                attachments: [{ path: '/etc/hosts' }],
              }),
              decisionUnknown: await mcp.callTool('resolve', {
                decisions: [{ interruptId: 'i-1', aproved: true }],
              }),
              status: await mcp.callTool('status', {}),
              statusUnknown: await mcp.callTool('status', { verbose: true }),
            })
          } finally {
            await mcp.close()
          }
        } catch (error) {
          return Response.json({
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          await host.close()
        }
      },
    },
  },
})
