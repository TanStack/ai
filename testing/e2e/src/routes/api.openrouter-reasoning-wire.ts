import { createFileRoute } from '@tanstack/react-router'
import {
  StreamProcessor,
  chat,
  createChatOptions,
  toolDefinition,
} from '@tanstack/ai'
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
  scenario:
    | 'recorded'
    | 'details'
    | 'text'
    | 'malformed'
    | 'fallback'
    | 'conflict'
    | 'null-entry',
) {
  // The recording is from Claude. The adapter replays only to the same model.
  const model =
    scenario === 'recorded' ? 'anthropic/claude-haiku-5.5' : 'openai/gpt-5.5'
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
          replay === 'recorded' ||
          replay === 'details' ||
          replay === 'text' ||
          replay === 'malformed' ||
          replay === 'fallback' ||
          replay === 'conflict' ||
          replay === 'null-entry'
        )
          return captureReasoningReplay(replay)
        const testId = url.searchParams.get('testId') ?? undefined
        const rawScenario = url.searchParams.get('scenario')

        if (rawScenario === 'interleaved') {
          const adapter = createOpenRouterText('openai/gpt-5.5', DUMMY_KEY, {
            serverURL: `${LLMOCK_DEFAULT_BASE}/openrouter-interleaved-reasoning/v1`,
          })

          const events: Array<{
            type: string
            messageId?: string
            delta?: string
            content?: string
          }> = []
          const processor = new StreamProcessor()

          try {
            for await (const chunk of chat({
              threadId: 'openrouter-reasoning-interleaved',
              ...createChatOptions({ adapter }),
              messages: [{ role: 'user', content: 'Interleaved reasoning' }],
            })) {
              processor.processChunk(chunk)
              events.push({
                type: chunk.type,
                ...('messageId' in chunk && typeof chunk.messageId === 'string'
                  ? { messageId: chunk.messageId }
                  : {}),
                ...('delta' in chunk && typeof chunk.delta === 'string'
                  ? { delta: chunk.delta }
                  : {}),
                ...('content' in chunk && typeof chunk.content === 'string'
                  ? { content: chunk.content }
                  : {}),
              })
            }
          } catch (error) {
            return Response.json({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            })
          }

          const assistant = processor
            .getMessages()
            .find((m) => m.role === 'assistant')
          return Response.json({
            ok: true,
            events,
            parts: assistant?.parts ?? [],
            content: processor.getState().content,
          })
        }

        const scenario = rawScenario === 'empty' ? 'empty' : 'disabled'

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
