import { createFileRoute } from '@tanstack/react-router'
import { chat, summarize } from '@tanstack/ai'
import {
  createAnthropicChat,
  createAnthropicSummarize,
} from '@tanstack/ai-anthropic'
import { webSearchTool } from '@tanstack/ai-anthropic/tools'

const DUMMY_KEY = 'sk-ant-e2e-test-dummy-key'

/**
 * Wire-format verification for `claude-sonnet-5-5` model options.
 *
 * The route sets `reasoning: 'medium'`, and the companion spec asserts that
 * the adapter sends it as `output_config.effort` in the Messages request.
 * `?reasoning=off` sends `off` with `summary: false` instead, which the
 * adapter sends as `thinking: { type: 'between_tools' }` alone, and no
 * thinking-binding beta.
 *
 * A custom `fetch` captures the outgoing request and answers with a synthetic
 * Claude SSE stream, so the run finishes without a real Anthropic key or an
 * aimock fixture, the same approach as `api.anthropic-opus-5-combined-wire.ts`.
 */

/** Minimal Anthropic Messages stream with one text block. */
function makeSyntheticAnthropicStream(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_sonnet_5_5_wire',
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-5-5',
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
      usage: { output_tokens: 2 },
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

export const Route = createFileRoute('/api/anthropic-sonnet-5-5-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const capturedRequests: Array<Record<string, unknown> | null> = []
        const capturedHeaders: Array<Record<string, string>> = []
        const capturedBetaHeaders: Array<string | null> = []

        /** Records the outgoing request and answers with the synthetic stream. */
        const capturingFetch: typeof fetch = async (input, init) => {
          const req =
            input instanceof Request ? input : new Request(input, init)
          const rawBody = await req.text()
          capturedBetaHeaders.push(req.headers.get('anthropic-beta'))
          capturedRequests.push(
            rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null,
          )
          capturedHeaders.push({
            'anthropic-beta': req.headers.get('anthropic-beta') ?? '',
          })
          return new Response(makeSyntheticAnthropicStream(), {
            status: 200,
            headers: {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
            },
          })
        }

        const off = new URL(request.url).searchParams.get('reasoning') === 'off'

        try {
          // `?activity=summarize`: this model rejects sampling, so the
          // summarize default `temperature: 0.3` must stay off the wire (#1703).
          if (
            new URL(request.url).searchParams.get('activity') === 'summarize'
          ) {
            await summarize({
              threadId: 'anthropic-sonnet-5-5-summarize-wire',
              adapter: createAnthropicSummarize(
                'claude-sonnet-5-5',
                DUMMY_KEY,
                {
                  fetch: capturingFetch,
                },
              ),
              text: '[sonnet-5-5] summarize a short trip plan',
              maxLength: 64,
            })
            return Response.json({
              ok: true,
              capturedRequests,
              capturedHeaders,
              capturedBetaHeaders,
            })
          }

          const reasoningOff = off
          for await (const _ of chat({
            threadId: 'anthropic-sonnet-5-5-wire',
            adapter: createAnthropicChat('claude-sonnet-5-5', DUMMY_KEY, {
              fetch: capturingFetch,
            }),
            messages: [
              { role: 'user', content: '[sonnet-5-5] plan a short trip' },
            ],
            tools: [
              webSearchTool({
                name: 'web_search',
                type: 'web_search_20250305',
              }),
            ],
            // The adapter sends the level as output_config.effort.
            // `off` sends thinking.type `between_tools` and ignores summary.
            reasoning: reasoningOff
              ? { level: 'off', summary: false }
              : 'medium',
            modelOptions: { max_tokens: 1024 },
          })) {
            // Drain the stream.
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            capturedRequests,
            capturedHeaders,
            capturedBetaHeaders,
          })
        }

        return Response.json({
          ok: true,
          capturedRequests,
          capturedHeaders,
          capturedBetaHeaders,
        })
      },
    },
  },
})
