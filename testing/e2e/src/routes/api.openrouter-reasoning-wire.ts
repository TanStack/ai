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
  const httpClient = new HTTPClient({
    fetcher: async (request) => {
      if (!(request instanceof Request)) throw new Error('Expected a Request')
      requests.push(await request.json())
      const first = requests.length === 1
      const choices = first
        ? [
            {
              delta:
                scenario !== 'text'
                  ? {
                      reasoning: 'Look up ',
                      reasoning_details: [
                        {
                          type: 'reasoning.text',
                          index: 0,
                          id: 'reason-1',
                          format: 'anthropic-claude-v1',
                          text: 'Look up ',
                        },
                      ],
                    }
                  : { reasoning: 'Look up ' },
            },
            {
              delta:
                scenario !== 'text'
                  ? {
                      reasoning: 'Boston',
                      reasoning_details: [
                        {
                          type: 'reasoning.text',
                          index: 0,
                          id: '',
                          text: 'Boston',
                          signature: 'opaque-signature',
                        },
                        {
                          type: 'reasoning.encrypted',
                          index: 1,
                          data: 'opaque-reasoning',
                        },
                        {
                          type: 'reasoning.summary',
                          id: 'summary-1',
                          summary: 'Use ',
                        },
                      ],
                    }
                  : { reasoning: 'Boston' },
            },
            {
              delta: {
                ...(scenario !== 'text' && {
                  reasoning_details: [
                    {
                      type: 'reasoning.summary',
                      id: 'summary-1',
                      summary: 'the city',
                    },
                    ...(scenario === 'malformed'
                      ? [{ type: 'reasoning.unknown', value: 'unknown-frame' }]
                      : []),
                  ],
                }),
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_lookup',
                    type: 'function',
                    function: {
                      name: 'lookup',
                      arguments: '{"city":"Boston"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ]
        : [{ delta: { content: 'Done' }, finish_reason: 'stop' }]
      const events = choices.map((choice) => ({
        id: first ? 'gen-1' : 'gen-2',
        object: 'chat.completion.chunk',
        created: 1,
        model: first && scenario === 'fallback' ? 'openai/gpt-5.4' : model,
        choices: [{ index: 0, ...choice }],
      }))
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    },
  })
  const errors: Array<string> = []
  let text = ''
  for await (const event of chat({
    ...createChatOptions({
      adapter: createOpenRouterText(model, DUMMY_KEY, { httpClient }),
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
