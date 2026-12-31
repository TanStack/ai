import { createFileRoute } from '@tanstack/react-router'
import { summarize } from '@tanstack/ai'
import { createOllamaSummarize, ollamaSummarize } from '@tanstack/ai-ollama'

const TEXT =
  '[summarize] The Fender Stratocaster is a versatile electric guitar'

/**
 * Summarizes through aimock with the Ollama host given only as the `host`
 * option, which the summarize factories used to ignore.
 */
export const Route = createFileRoute('/api/ollama-summarize-host')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await import('@/lib/llmock-server').then((m) => m.ensureLLMock())
        const { aimockPort } = (await request.json()) as { aimockPort: number }
        const host = `http://127.0.0.1:${aimockPort}`
        const adapters = {
          ollamaSummarize: ollamaSummarize('mistral', { host }),
          createOllamaSummarize: createOllamaSummarize('mistral', undefined, {
            host,
          }),
        }

        const results: Record<string, string> = {}
        for (const [name, adapter] of Object.entries(adapters)) {
          try {
            results[name] = (
              await summarize({
                threadId: 'ollama-summarize-host',
                adapter,
                text: TEXT,
              })
            ).summary
          } catch (error) {
            results[name] =
              `error: ${error instanceof Error ? error.message : String(error)}`
          }
        }
        return Response.json(results)
      },
    },
  },
})
