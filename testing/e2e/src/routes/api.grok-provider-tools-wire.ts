import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createGrokText } from '@tanstack/ai-grok'
import { grokWebSearchTool, grokXSearchTool } from '@tanstack/ai-grok/tools'

const DUMMY_KEY = 'xai-e2e-test-dummy-key'

/**
 * Wire-format verification for xAI server tools on `grok-4.7`, `grok-4.6`,
 * and `grok-4.5`. POST `?model=` to pick one.
 *
 * Each call site names its model literally, so the tools are checked against
 * that model's `supports.tools` at compile time. A custom `fetch` records the
 * outgoing request and answers with a synthetic Responses stream, the same
 * approach as `api.anthropic-opus-5-combined-wire.ts`.
 */
function searchStream(model: string | null, fetch: typeof globalThis.fetch) {
  const options = {
    threadId: 'grok-provider-tools-wire',
    messages: [{ role: 'user' as const, content: 'Find the latest release.' }],
    tools: [grokWebSearchTool(), grokXSearchTool()],
  }
  switch (model) {
    case 'grok-4.6':
      return chat({
        adapter: createGrokText('grok-4.6', DUMMY_KEY, { fetch }),
        ...options,
      })
    case 'grok-4.5':
      return chat({
        adapter: createGrokText('grok-4.5', DUMMY_KEY, { fetch }),
        ...options,
      })
    default:
      return chat({
        adapter: createGrokText('grok-4.7', DUMMY_KEY, { fetch }),
        ...options,
      })
  }
}

/** Minimal xAI Responses stream with one text message. */
function makeSyntheticResponsesStream(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const message = {
    type: 'message',
    id: 'msg_grok_provider_tools',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'Done.', annotations: [] }],
  }
  const events = [
    {
      type: 'response.created',
      response: { id: 'resp_grok_provider_tools', status: 'in_progress' },
    },
    {
      type: 'response.output_text.delta',
      item_id: message.id,
      output_index: 0,
      content_index: 0,
      delta: 'Done.',
    },
    {
      type: 'response.completed',
      response: {
        id: 'resp_grok_provider_tools',
        status: 'completed',
        output: [message],
        usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
      },
    },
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

export const Route = createFileRoute('/api/grok-provider-tools-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const capturedRequests: Array<Record<string, unknown>> = []

        const capturingFetch: typeof fetch = async (input, init) => {
          const req =
            input instanceof Request ? input : new Request(input, init)
          capturedRequests.push(
            JSON.parse(await req.text()) as Record<string, unknown>,
          )
          return new Response(makeSyntheticResponsesStream(), {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }

        try {
          for await (const _ of searchStream(
            new URL(request.url).searchParams.get('model'),
            capturingFetch,
          )) {
            // Drain the stream.
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            capturedRequests,
          })
        }

        return Response.json({ ok: true, capturedRequests })
      },
    },
  },
})
