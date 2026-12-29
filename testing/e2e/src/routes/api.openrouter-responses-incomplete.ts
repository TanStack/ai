import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenRouterResponsesText } from '@tanstack/ai-openrouter'
import { HTTPClient } from '@openrouter/sdk'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

type TextSource = 'deltas' | 'terminal-only'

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
        const source: TextSource =
          typeof body === 'object' &&
          body !== null &&
          'source' in body &&
          body.source === 'terminal-only'
            ? 'terminal-only'
            : 'deltas'

        const serverURL =
          typeof body === 'object' &&
          body !== null &&
          'serverURL' in body &&
          typeof body.serverURL === 'string'
            ? body.serverURL
            : undefined

        const adapter = serverURL
          ? createOpenRouterResponsesText('openai/gpt-5.2', DUMMY_KEY, {
              serverURL,
            })
          : createOpenRouterResponsesText('openai/gpt-5.2', DUMMY_KEY, {
              serverURL: 'http://openrouter.test/api/v1',
              httpClient: new HTTPClient({
                fetcher: () =>
                  Promise.resolve(
                    new Response(makeIncompleteStream(source), {
                      headers: { 'Content-Type': 'text/event-stream' },
                    }),
                  ),
              }),
            })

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
