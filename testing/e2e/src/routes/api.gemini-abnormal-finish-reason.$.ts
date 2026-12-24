import { createFileRoute } from '@tanstack/react-router'
import { chat, toolDefinition } from '@tanstack/ai'
import { createGeminiChat } from '@tanstack/ai-gemini'
import { z } from 'zod'

const model = 'gemini-2.5-flash'

const finishReasons: Record<string, string> = {
  'malformed-function-call': 'MALFORMED_FUNCTION_CALL',
  language: 'LANGUAGE',
}

/**
 * POST /api/gemini-abnormal-finish-reason/<scenario> runs chat() with one tool
 * against this same route as the Gemini upstream. The upstream ends the stream
 * with the scenario's finishReason and no function call.
 */
export const Route = createFileRoute('/api/gemini-abnormal-finish-reason/$')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const [scenario = '', ...upstreamPath] = (params._splat ?? '').split(
          '/',
        )
        if (upstreamPath.length > 0) {
          const chunk = {
            candidates: [
              {
                finishReason: finishReasons[scenario.replace('upstream-', '')],
                index: 0,
              },
            ],
            usageMetadata: {
              promptTokenCount: 5,
              candidatesTokenCount: 3,
              totalTokenCount: 8,
            },
            modelVersion: model,
          }
          return new Response(`data: ${JSON.stringify(chunk)}\r\n\r\n`, {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }

        const origin = new URL(request.url).origin
        const adapter = createGeminiChat(model, 'test-placeholder', {
          httpOptions: {
            baseUrl: `${origin}/api/gemini-abnormal-finish-reason/upstream-${scenario}`,
          },
        })
        const result = {
          events: new Array<string>(),
          finishCount: 0,
          errorCount: 0,
          toolCallCount: 0,
          errorCode: '',
          providerStopReason: '',
          usage: {},
        }
        const lookup = toolDefinition({
          name: 'lookup',
          description: 'Looks something up',
          inputSchema: z.object({ query: z.string() }),
        }).server(() => {
          result.toolCallCount++
          return { found: true }
        })
        for await (const event of chat({
          threadId: 'gemini-abnormal-finish-reason',
          adapter,
          messages: [{ role: 'user', content: 'Look it up' }],
          tools: [lookup],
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
          if (event.type === 'RUN_ERROR') {
            result.errorCode = event.code ?? ''
            result.providerStopReason = event.metadata?.providerStopReason
            result.usage = event.usage ?? {}
          }
        }
        return Response.json(result)
      },
    },
  },
})
