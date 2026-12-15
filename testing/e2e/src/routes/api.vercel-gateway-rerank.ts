import { createFileRoute } from '@tanstack/react-router'
import { rerank } from '@tanstack/ai'
import { createVercelGatewayRerank } from '@tanstack/ai-vercel-gateway'

const LLMOCK_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

/**
 * Drives `rerank()` with the Vercel AI Gateway adapter against
 * `vercelGatewayRerankMount`. `?top=1` sends `topN: 1`.
 */
export const Route = createFileRoute('/api/vercel-gateway-rerank')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const params = new URL(request.url).searchParams
        const documents = [
          { id: 'sun', text: 'sunny day at the beach' },
          { id: 'rain', text: 'rainy afternoon in the city' },
          { id: 'snow', text: 'snow in the mountains' },
        ]
        const result = await rerank({
          adapter: createVercelGatewayRerank(
            'cohere/rerank-v3.5',
            'sk-e2e-test-dummy-key',
            {
              baseURL: LLMOCK_BASE,
              defaultHeaders: { 'X-Test-Id': params.get('testId') ?? '' },
            },
          ),
          query: 'talk about rain',
          documents,
          topN: params.get('top') === '1' ? 1 : undefined,
        })
        return Response.json({
          ...result,
          originalDocumentsPreserved: result.ranking.every(
            ({ index, document }) => document === documents[index],
          ),
        })
      },
    },
  },
})
