import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenRouterResponsesText } from '@tanstack/ai-openrouter'
import { HTTPClient } from '@openrouter/sdk'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

type TextSource = 'deltas' | 'terminal-only' | 'refusal'

const REFUSAL_TEXT = "I'm sorry, I can't help with that."

function makeRefusalStream(): ReadableStream<Uint8Array> {
  const ids = { item_id: 'msg_1', output_index: 0, content_index: 0 }
  const events = [
    {
      type: 'response.created',
      sequence_number: 0,
      response: {
        id: 'resp_refusal',
        object: 'response',
        created_at: 1,
        model: 'openai/gpt-5.2',
        status: 'in_progress',
        output: [],
      },
    },
    {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        status: 'in_progress',
        content: [],
      },
    },
    {
      type: 'response.content_part.added',
      sequence_number: 2,
      ...ids,
      part: { type: 'refusal', refusal: '' },
    },
    {
      type: 'response.refusal.delta',
      sequence_number: 3,
      ...ids,
      delta: "I'm sorry, ",
    },
    {
      type: 'response.refusal.delta',
      sequence_number: 4,
      ...ids,
      delta: "I can't help with that.",
    },
    {
      type: 'response.refusal.done',
      sequence_number: 5,
      ...ids,
      refusal: REFUSAL_TEXT,
    },
    {
      type: 'response.content_part.done',
      sequence_number: 6,
      ...ids,
      part: { type: 'refusal', refusal: REFUSAL_TEXT },
    },
    {
      type: 'response.completed',
      sequence_number: 7,
      response: {
        id: 'resp_refusal',
        object: 'response',
        created_at: 1,
        model: 'openai/gpt-5.2',
        status: 'completed',
        output: [
          {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'refusal', refusal: REFUSAL_TEXT }],
          },
        ],
        usage: {
          input_tokens: 12,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 9,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 21,
        },
      },
    },
  ]
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
}

/**
 * An OpenRouter Responses stream that hits `max_output_tokens` and ends with
 * `response.incomplete`. With `deltas`, the text streams first. With
 * `terminal-only`, the text is only in the output of the terminal event.
 * aimock has no `response.incomplete` event, so this route serves the stream.
 */
function makeIncompleteStream(source: TextSource): ReadableStream<Uint8Array> {
  const responseId = 'resp_or_incomplete'
  const itemId = 'msg_or_incomplete'
  const text = '1, 2, 3, 4, 5, 6, 7, 8'
  const events = [
    {
      type: 'response.created',
      sequence_number: 0,
      response: {
        id: responseId,
        object: 'response',
        model: 'openai/gpt-5.2',
        status: 'in_progress',
        output: [],
      },
    },
    ...(source === 'deltas'
      ? [
          {
            type: 'response.output_text.delta',
            sequence_number: 1,
            item_id: itemId,
            output_index: 0,
            content_index: 0,
            delta: text,
          },
        ]
      : []),
    {
      type: 'response.incomplete',
      sequence_number: 2,
      response: {
        id: responseId,
        object: 'response',
        model: 'openai/gpt-5.2',
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [
          {
            id: itemId,
            type: 'message',
            role: 'assistant',
            status: 'incomplete',
            content: [{ type: 'output_text', text }],
          },
        ],
        usage: { input_tokens: 19, output_tokens: 16, total_tokens: 35 },
      },
    },
  ]
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
}

export const Route = createFileRoute('/api/openrouter-responses-incomplete')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body: unknown = await request.json().catch(() => ({}))
        const rawSource =
          typeof body === 'object' && body !== null && 'source' in body
            ? body.source
            : undefined
        const source: TextSource =
          rawSource === 'terminal-only' || rawSource === 'refusal'
            ? rawSource
            : 'deltas'

        const adapter = createOpenRouterResponsesText(
          'openai/gpt-5.2',
          DUMMY_KEY,
          {
            serverURL: 'http://openrouter.test/api/v1',
            httpClient: new HTTPClient({
              fetcher: () =>
                Promise.resolve(
                  new Response(
                    source === 'refusal'
                      ? makeRefusalStream()
                      : makeIncompleteStream(source),
                    {
                      headers: { 'Content-Type': 'text/event-stream' },
                    },
                  ),
                ),
            }),
          },
        )

        const hooks: Array<string> = []
        const text: Array<string> = []
        let terminal: Record<string, unknown> | undefined
        try {
          for await (const chunk of chat({
            threadId: 'openrouter-responses-incomplete',
            adapter,
            messages: [{ role: 'user', content: 'Count from 1 to 300.' }],
            middleware: [
              {
                name: 'probe',
                onFinish: (_ctx, info) => {
                  hooks.push(`onFinish:${info.finishReason}`)
                },
                onError: () => {
                  hooks.push('onError')
                },
              },
            ],
          })) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') text.push(chunk.delta)
            if (chunk.type === 'RUN_FINISHED' || chunk.type === 'RUN_ERROR') {
              terminal = {
                type: chunk.type,
                usage: chunk.usage,
                ...(chunk.type === 'RUN_ERROR' && {
                  code: chunk.code,
                  message: chunk.message,
                }),
              }
            }
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }

        return Response.json({
          ok: true,
          terminal,
          hooks,
          text: text.join(''),
        })
      },
    },
  },
})
