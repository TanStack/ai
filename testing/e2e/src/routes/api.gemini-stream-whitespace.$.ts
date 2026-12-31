import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createGeminiChat } from '@tanstack/ai-gemini'
import { z } from 'zod'

const model = 'gemini-2.5-flash'

const textChunk = (text: string, finishReason?: string) => ({
  candidates: [
    {
      content: { role: 'model', parts: [{ text }] },
      index: 0,
      ...(finishReason && { finishReason }),
    },
  ],
  modelVersion: model,
})

/**
 * Runs real Gemini chat() and structured streaming against this same route as
 * the Gemini SSE upstream, emitting standalone whitespace-only text tokens
 * mid-stream (plus a leading newline before text starts).
 */
export const Route = createFileRoute('/api/gemini-stream-whitespace/$')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const [scenario, ...upstreamPath] = (params._splat ?? '').split('/')
        if (upstreamPath.length > 0) {
          const chunks =
            scenario === 'upstream-structured'
              ? [
                  textChunk('{"greeting":"foo'),
                  textChunk(' '),
                  textChunk('bar"}', 'STOP'),
                ]
              : [
                  textChunk('\n'),
                  textChunk('Hello'),
                  textChunk('\n\n'),
                  textChunk('World'),
                  textChunk(' '),
                  textChunk('!', 'STOP'),
                ]
          return new Response(
            chunks
              .map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`)
              .join(''),
            { headers: { 'Content-Type': 'text/event-stream' } },
          )
        }

        const origin = new URL(request.url).origin
        const adapter = createGeminiChat(model, 'test-placeholder', {
          httpOptions: {
            baseUrl: `${origin}/api/gemini-stream-whitespace/upstream-${scenario}`,
          },
        })

        if (scenario === 'structured') {
          let object: unknown = null
          let raw = ''
          for await (const event of chat({
            threadId: 'gemini-stream-whitespace-structured',
            adapter,
            messages: [{ role: 'user', content: 'Return a greeting' }],
            outputSchema: z.object({ greeting: z.string() }),
            stream: true,
            debug: false,
          })) {
            if (event.type === 'TEXT_MESSAGE_CONTENT') raw += event.delta
            if (
              event.type === 'CUSTOM' &&
              event.name === 'structured-output.complete'
            ) {
              object = (event.value as { object: unknown }).object
            }
          }
          return Response.json({ object, raw })
        }

        const deltas: Array<string> = []
        let text = ''
        for await (const event of chat({
          threadId: 'gemini-stream-whitespace-chat',
          adapter,
          messages: [{ role: 'user', content: 'Say hello' }],
          debug: false,
        })) {
          if (event.type === 'TEXT_MESSAGE_CONTENT') {
            deltas.push(event.delta)
            text += event.delta
          }
        }
        return Response.json({ text, deltas })
      },
    },
  },
})
