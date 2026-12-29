import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions } from '@tanstack/ai'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createTextAdapter } from '@/lib/providers'
import type { ModelMessage } from '@tanstack/ai'
import type { Provider } from '@/lib/types'

// 1x1 transparent PNG (base64) — enough to assert structured passthrough.
const PNG_1x1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/1eYAAAAAElFTkSuQmCC'

const ANTHROPIC_DONE_SSE = [
  {
    type: 'message_start',
    message: {
      id: 'msg_tool_blank',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'claude-sonnet-4-6',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 0 },
    },
  },
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Done.' },
  },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
  },
  { type: 'message_stop' },
]
  .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  .join('')

/**
 * Wire-format verification for multimodal tool-result messages (#363).
 *
 * A tool message's `content` can now be `Array<ContentPart>`, and the
 * OpenAI / Anthropic / Gemini / Mistral adapters convert it to structured
 * provider tool output instead of `JSON.stringify`. This route drives a single `chat()` call
 * whose `messages` already contain a multimodal tool result so the companion
 * spec can inspect aimock's journal (`GET /v1/_requests`) and assert the
 * adapter emitted STRUCTURED tool output (image block present) per provider.
 */
export const Route = createFileRoute('/api/multimodal-tool-result-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url)
        const provider = (url.searchParams.get('provider') ??
          'openai') as Provider
        const testId = url.searchParams.get('testId') ?? undefined
        const blankText = url.searchParams.get('blankText') === '1'

        if (provider === 'anthropic' && blankText) {
          const bodies: Array<{
            messages: Array<{ role: string; content: unknown }>
          }> = []
          const adapter = createAnthropicChat(
            'claude-sonnet-4-6',
            'sk-ant-e2e-test-dummy-key',
            {
              fetch: async (input, init) => {
                const req =
                  input instanceof Request ? input : new Request(input, init)
                bodies.push(JSON.parse(await req.text()))
                return new Response(ANTHROPIC_DONE_SSE, {
                  status: 200,
                  headers: { 'Content-Type': 'text/event-stream' },
                })
              },
            },
          )
          const blankMessages: Array<ModelMessage> = [
            { role: 'user', content: 'Look at the screenshot.' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'getShot', arguments: '{}' },
                },
                {
                  id: 'call_2',
                  type: 'function',
                  function: { name: 'emptyShot', arguments: '{}' },
                },
              ],
            },
            {
              role: 'tool',
              toolCallId: 'call_1',
              content: [
                { type: 'text', content: '   \n\t' },
                {
                  type: 'image',
                  source: {
                    type: 'data',
                    value: PNG_1x1,
                    mimeType: 'image/png',
                  },
                },
              ],
            },
            {
              role: 'tool',
              toolCallId: 'call_2',
              content: [{ type: 'text', content: '' }],
            },
          ]
          try {
            let runError: string | undefined
            for await (const chunk of chat({
              threadId: 'multimodal-tool-result-wire',
              ...createChatOptions({ adapter }),
              promptCache: 'none',
              messages: blankMessages,
            })) {
              if (chunk.type === 'RUN_ERROR') {
                runError = chunk.message || 'RUN_ERROR'
              }
            }
            if (runError !== undefined) {
              return new Response(
                JSON.stringify({ ok: false, error: runError }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              )
            }
          } catch (error) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          const toolMsg = bodies[0]?.messages.find(
            (m) =>
              Array.isArray(m.content) &&
              (m.content[0] as { type?: string } | undefined)?.type ===
                'tool_result',
          )
          return new Response(
            JSON.stringify({ ok: true, toolResults: toolMsg?.content ?? null }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        const { adapter } = createTextAdapter(
          provider,
          undefined,
          undefined,
          testId,
        )

        const messages: Array<ModelMessage> = [
          { role: 'user', content: 'Look at the screenshot.' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'getShot', arguments: '{}' },
              },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'call_1',
            content: [
              { type: 'text', content: 'screenshot' },
              {
                type: 'image',
                source: { type: 'data', value: PNG_1x1, mimeType: 'image/png' },
              },
            ],
          },
        ]

        try {
          for await (const _ of chat({
            threadId: 'multimodal-tool-result-wire',
            ...createChatOptions({ adapter }),
            messages,
          })) {
            // Drain the stream.
          }
        } catch (error) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    },
  },
})
