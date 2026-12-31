import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createGeminiChat } from '@tanstack/ai-gemini'

const model = 'gemini-2.5-flash'

/**
 * POST /api/gemini-tool-use-usage runs chat() against this same route as the
 * Gemini upstream. The upstream answers like Gemini with a built-in tool (URL
 * context, Google Search): the tool results are billed as input and reported
 * in `toolUsePromptTokenCount`, which `totalTokenCount` includes.
 */
export const Route = createFileRoute('/api/gemini-tool-use-usage/$')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        if ((params._splat ?? '').length > 0) {
          const chunk = {
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'done' }] },
                index: 0,
                finishReason: 'STOP',
              },
            ],
            usageMetadata: {
              promptTokenCount: 100,
              candidatesTokenCount: 50,
              toolUsePromptTokenCount: 20,
              totalTokenCount: 170,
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
            baseUrl: `${origin}/api/gemini-tool-use-usage/upstream`,
          },
        })
        let usage: unknown
        for await (const event of chat({
          threadId: 'gemini-tool-use-usage',
          adapter,
          messages: [{ role: 'user', content: 'Reply' }],
          debug: false,
        })) {
          if (event.type === 'RUN_FINISHED') usage = event.usage
        }
        return new Response(JSON.stringify({ usage }), {
          headers: { 'Content-Type': 'application/json' },
        })
      },
    },
  },
})
