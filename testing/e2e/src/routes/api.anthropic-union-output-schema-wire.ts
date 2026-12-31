import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { z } from 'zod'

const DUMMY_KEY = 'sk-ant-e2e-test-dummy-key'

const operationsSchema = z.object({
  operations: z.array(
    z.discriminatedUnion('op', [
      z.object({ op: z.literal('add'), text: z.string() }),
      z.object({ op: z.literal('remove'), id: z.number() }),
    ]),
  ),
  priority: z.enum(['low', 'high']).optional(),
})

const ANSWER = JSON.stringify({
  operations: [
    { op: 'add', text: 'buy milk' },
    { op: 'remove', id: 2 },
  ],
  priority: null,
})

/** Claude 4.5+ combined-mode turn: the whole final text is the schema JSON. */
function makeStructuredAnthropicStream(
  json: string,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_union_output_schema_wire',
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
      delta: { type: 'text_delta', text: json },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 20 },
    },
    { type: 'message_stop' },
  ]

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(
          encoder.encode(
            `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
          ),
        )
      }
      controller.close()
    },
  })
}

/**
 * A structured turn whose `outputSchema` holds a discriminated union of
 * objects and an optional enum, captured on the wire. Anthropic rejects
 * `oneOf`, any object without `additionalProperties: false`, and a nullable
 * enum that does not list null, so the companion spec reads the schema the
 * request carried.
 *
 * The capturing `fetch` answers with a synthetic Claude stream, so this needs
 * no fixture and never touches aimock's shared journal.
 */
export const Route = createFileRoute('/api/anthropic-union-output-schema-wire')(
  {
    server: {
      handlers: {
        POST: async () => {
          const requestBodies: Array<unknown> = []

          const capturingFetch: typeof fetch = async (input, init) => {
            const req =
              input instanceof Request ? input : new Request(input, init)
            const rawBody = await req.text()
            requestBodies.push(rawBody ? JSON.parse(rawBody) : null)

            return new Response(makeStructuredAnthropicStream(ANSWER), {
              status: 200,
              headers: {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
              },
            })
          }

          const adapter = createAnthropicChat('claude-sonnet-4-5', DUMMY_KEY, {
            fetch: capturingFetch,
          })

          try {
            const result = await chat({
              threadId: 'anthropic-union-output-schema-wire',
              adapter,
              messages: [{ role: 'user', content: 'Plan the list edits.' }],
              outputSchema: operationsSchema,
            })
            return Response.json({ ok: true, result, requestBodies })
          } catch (error) {
            return Response.json({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        },
      },
    },
  },
)
