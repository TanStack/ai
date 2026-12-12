import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions, toolDefinition } from '@tanstack/ai'
import { createOpenRouterText } from '@tanstack/ai-openrouter'
import { HTTPClient } from '@openrouter/sdk'
import { z } from 'zod'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'

const lookup = toolDefinition({
  name: 'lookup',
  description: 'Look up a city',
  inputSchema: z.object({ city: z.string() }),
}).server(({ city }) => city)

async function captureReasoningReplay(
  scenario: 'details' | 'text' | 'malformed' | 'fallback',
) {
  const model = 'openai/gpt-5.5'
  const requests: Array<unknown> = []
  const httpClient = new HTTPClient()
  httpClient.addHook('beforeRequest', async (request) => {
    requests.push(await request.clone().json())
    return request
  })
  const errors: Array<string> = []
  let text = ''
  for await (const event of chat({
    ...createChatOptions({
      adapter: createOpenRouterText(model, DUMMY_KEY, {
        serverURL: `${LLMOCK_DEFAULT_BASE}/openrouter-reasoning-replay/${scenario}/v1`,
        httpClient,
      }),
    }),
    threadId: 'openrouter-reasoning-replay',
    messages: [{ role: 'user', content: 'Look up Boston' }],
    tools: [lookup],
  })) {
    if (event.type === 'RUN_ERROR') errors.push(event.message)
    if (event.type === 'TEXT_MESSAGE_CONTENT') text += event.delta
  }
  return Response.json({ requests, errors, text })
}

/**
 * Drives the real OpenRouter SDK request path with `chat({ reasoning: 'off' })`
 * or no reasoning at all. The companion spec inspects aimock's request journal
 * to verify the adapter sends `effort: 'none'` or omits the field before the
 * SDK serializes the request body.
 */
export const Route = createFileRoute('/api/openrouter-reasoning-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url)
        const replay = url.searchParams.get('replay')
        if (
          replay === 'details' ||
          replay === 'text' ||
          replay === 'malformed' ||
          replay === 'fallback'
        )
          return captureReasoningReplay(replay)
        const testId = url.searchParams.get('testId') ?? undefined
        const scenario =
          url.searchParams.get('scenario') === 'empty' ? 'empty' : 'disabled'

        const httpClient = new HTTPClient()
        if (testId) {
          httpClient.addHook('beforeRequest', (req) => {
            const next = new Request(req)
            next.headers.set('X-Test-Id', testId)
            return next
          })
        }

        const adapter = createOpenRouterText('openai/gpt-5.5', DUMMY_KEY, {
          serverURL: `${LLMOCK_DEFAULT_BASE}/v1`,
          httpClient,
        })

        try {
          for await (const _ of chat({
            threadId: 'openrouter-reasoning-wire',
            ...createChatOptions({ adapter }),
            messages: [
              {
                role: 'user',
                content:
                  scenario === 'empty'
                    ? '[reasoning-wire] empty reasoning'
                    : '[reasoning-wire] disable reasoning',
              },
            ],
            ...(scenario === 'empty' ? {} : { reasoning: 'off' as const }),
          })) {
            // Drain the stream.
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }

        return Response.json({ ok: true })
      },
    },
  },
})
