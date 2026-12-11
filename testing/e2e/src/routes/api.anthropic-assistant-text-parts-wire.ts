import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions } from '@tanstack/ai'
import { createAnthropicChat } from '@tanstack/ai-anthropic'

const DUMMY_KEY = 'sk-ant-e2e-test-dummy-key'

type SseEvent = Record<string, unknown> & { type: string }

const answer: Array<SseEvent> = [
  {
    type: 'message_start',
    message: {
      id: 'msg_text_parts',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'claude-sonnet-4-5',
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
    delta: { type: 'text_delta', text: 'SAP it is.' },
  },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 4 },
  },
  { type: 'message_stop' },
]

type Body = {
  messages: Array<{ role: string; content: unknown }>
}

/**
 * Sends a history whose assistant message holds its text as content parts
 * beside a tool call, as history built or stored outside `chat()` can. A
 * capturing `fetch` answers with a canned stream and records the request,
 * and the route returns the blocks of that assistant message on the wire.
 */
export const Route = createFileRoute(
  '/api/anthropic-assistant-text-parts-wire',
)({
  server: {
    handlers: {
      POST: async () => {
        try {
          const bodies: Array<Body> = []
          const fetchImpl: typeof fetch = async (input, init) => {
            const req =
              input instanceof Request ? input : new Request(input, init)
            bodies.push(JSON.parse(await req.text()))
            return new Response(
              answer
                .map(
                  (event) =>
                    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
                )
                .join(''),
              {
                status: 200,
                headers: { 'Content-Type': 'text/event-stream' },
              },
            )
          }
          const adapter = createAnthropicChat('claude-sonnet-4-5', DUMMY_KEY, {
            fetch: fetchImpl,
          })
          for await (const _ of chat({
            threadId: 'anthropic-assistant-text-parts-wire',
            ...createChatOptions({ adapter }),
            messages: [
              { role: 'user', content: 'Which systems are used?' },
              {
                role: 'assistant',
                content: [
                  { type: 'text', content: 'Let me ask ' },
                  { type: 'text', content: '' },
                  { type: 'text', content: 'you.' },
                ],
                toolCalls: [
                  {
                    id: 'toolu_1',
                    type: 'function',
                    function: { name: 'ask', arguments: '{}' },
                  },
                ],
              },
              { role: 'tool', toolCallId: 'toolu_1', content: 'SAP' },
              { role: 'user', content: 'Go on.' },
            ],
            stream: true,
          })) {
            // consume
          }
          const assistant = bodies[0]?.messages.find(
            (message) => message.role === 'assistant',
          )
          return Response.json({ ok: true, blocks: assistant?.content })
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
  },
})
