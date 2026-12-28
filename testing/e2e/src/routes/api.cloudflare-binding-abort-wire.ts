import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions } from '@tanstack/ai'
import { createCloudflareText } from '@tanstack/ai-cloudflare'
import type { CloudflareBindingConfig } from '@tanstack/ai-cloudflare'

const LLMOCK_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

/**
 * Stops a `chat()` in Cloudflare binding mode while the model has not answered
 * yet, then asks the mount whether the HTTP request was closed. The stand-in
 * `env.AI` does what the real binding does with the `signal` run option: it
 * passes it to its own fetch. A closed request proves that the abort reached
 * `env.AI.run`.
 */
export const Route = createFileRoute('/api/cloudflare-binding-abort-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // A retry reuses `testId`, and the mount still holds its last result.
        const testId = `${new URL(request.url).searchParams.get('testId')}-${crypto.randomUUID()}`
        // This mount never answers a POST to `/v1/embeddings`.
        const base = `${LLMOCK_BASE}/embedding-abort`
        const abortController = new AbortController()

        // Reads the mount until `key` is true, for up to 5 s.
        const waitForStatus = async (key: 'watching' | 'closedByClient') => {
          for (let i = 0; i < 100; i++) {
            const response = await fetch(
              `${base}/status?testId=${encodeURIComponent(testId)}`,
            )
            const status = (await response.json()) as Record<string, unknown>
            if (status[key] === true) return true
            await new Promise((r) => setTimeout(r, 50))
          }
          return false
        }

        const run = async (
          model: string,
          inputs: Record<string, unknown>,
          options: { signal?: AbortSignal },
        ) => {
          const pending = fetch(`${base}/v1/embeddings`, {
            method: 'POST',
            headers: { 'x-test-id': testId },
            body: JSON.stringify({ model, ...inputs }),
            signal: options.signal,
          })
          // It can fail during the wait below; the last line still throws it.
          pending.catch(() => {})
          // Stop once the mount watches the request, so it sees the close.
          await waitForStatus('watching')
          abortController.abort()
          return await pending
        }
        // ponytail: only `run` is exercised; the real binding type has more.
        const binding = { run } as unknown as CloudflareBindingConfig['binding']

        const adapter = createCloudflareText('@cf/zai-org/glm-5.3-flash', {
          binding,
        })
        for await (const _ of chat({
          ...createChatOptions({ adapter }),
          threadId: 'cloudflare-binding-abort-wire',
          messages: [{ role: 'user', content: 'Hi' }],
          abortController,
        })) {
          // Drain the stream.
        }

        // The socket close can land just after the stream ends.
        const closedByClient = await waitForStatus('closedByClient')

        return Response.json({ closedByClient })
      },
    },
  },
})
