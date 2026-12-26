import { createFileRoute } from '@tanstack/react-router'
import {
  chat,
  chatParamsFromRequestBody,
  maxIterations,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { createMCPClient } from '@tanstack/ai-mcp'
import { createTextAdapter } from '@/lib/providers'

/**
 * Chat endpoint for the `/devtools-mcp` E2E route. Both MCP clients connect,
 * but discovery fails on the second one: its `toolFilter` names a tool that the
 * server does not have. `forwardedProps.skipFailed` lets the run go on, and
 * `forwardedProps.noMcp` runs without MCP servers.
 */
export const Route = createFileRoute('/api/devtools-mcp')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let params
        try {
          params = await chatParamsFromRequestBody(await request.json())
        } catch (error) {
          return new Response(
            error instanceof Error ? error.message : 'Bad request',
            { status: 400 },
          )
        }

        const fp = params.forwardedProps
        const testId = typeof fp.testId === 'string' ? fp.testId : undefined
        const aimockPort =
          fp.aimockPort != null ? Number(fp.aimockPort) : undefined

        const url = `${new URL(request.url).origin}/api/mcp-server`
        const clients = fp.noMcp
          ? []
          : await Promise.all([
              createMCPClient({ transport: { type: 'http', url } }),
              createMCPClient({
                transport: { type: 'http', url },
                prefix: 'typo',
                toolFilter: ['no_such_tool'],
              }),
            ])

        const stream = chat({
          ...createTextAdapter('openai', undefined, aimockPort, testId),
          messages: params.messages,
          threadId: params.threadId,
          runId: params.runId,
          mcp: {
            clients,
            ...(fp.skipFailed ? { onDiscoveryError: () => {} } : {}),
          },
          agentLoopStrategy: maxIterations(5),
        })

        return toServerSentEventsResponse(stream)
      },
    },
  },
})
