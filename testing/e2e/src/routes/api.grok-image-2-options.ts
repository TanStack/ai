import { createFileRoute } from '@tanstack/react-router'
import { generateImage } from '@tanstack/ai'
import { createGrokImage } from '@tanstack/ai-grok'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'

/**
 * Generates one image on grok-imagine-image-2.0 for each 2.0-only size,
 * with `quality: 'auto'`, through aimock's `/v1/images/generations` handler.
 * The adapter validates the size before sending, so a size it does not list
 * fails here with "is not supported by model".
 */
export const Route = createFileRoute('/api/grok-image-2-options')({
  server: {
    handlers: {
      POST: async () => {
        const results: Record<string, { imageCount?: number; error?: string }> =
          {}
        for (const size of ['21:9', '5:2', '16:9_1.5k'] as const) {
          try {
            const result = await generateImage({
              threadId: 'grok-image-2-options',
              adapter: createGrokImage('grok-imagine-image-2.0', DUMMY_KEY, {
                baseURL: `${LLMOCK_DEFAULT_BASE}/v1`,
              }),
              prompt: 'a guitar in a music store',
              size,
              modelOptions: { quality: 'auto' },
            })
            results[size] = { imageCount: result.images.length }
          } catch (error) {
            results[size] = {
              error: error instanceof Error ? error.message : String(error),
            }
          }
        }

        return new Response(JSON.stringify(results), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    },
  },
})
