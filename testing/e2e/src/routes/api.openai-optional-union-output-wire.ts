import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { z } from 'zod'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

const answerSchema = z.object({
  title: z.string(),
  value: z.union([z.string(), z.number()]).optional(),
  confirmed: z.literal('yes').optional(),
  shape: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('circle'), radius: z.number().optional() }),
      z.object({ kind: z.literal('square'), side: z.number() }),
    ])
    .optional(),
})

// Strict decoding answers an omitted optional field with null.
const ANSWER = JSON.stringify({
  title: 'Ship it',
  value: null,
  confirmed: null,
  shape: { kind: 'circle', radius: null },
})

function makeResponse(model: string) {
  return {
    id: 'resp_optional_union_output',
    object: 'response',
    created_at: 1,
    status: 'completed',
    model,
    output: [
      {
        type: 'message',
        id: 'msg_optional_union_output',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: ANSWER, annotations: [] }],
      },
    ],
    usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
  }
}

function makeResponseStream(model: string): ReadableStream<Uint8Array> {
  const response = makeResponse(model)
  const message = response.output[0]!
  const part = { item_id: message.id, output_index: 0, content_index: 0 }
  const events = [
    {
      type: 'response.created',
      response: { ...response, status: 'in_progress', output: [] },
    },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...message, status: 'in_progress', content: [] },
    },
    { type: 'response.output_text.delta', ...part, delta: ANSWER },
    { type: 'response.output_text.done', ...part, text: ANSWER },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response },
  ]
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      events.forEach((event, sequence_number) => {
        const data = JSON.stringify({ ...event, sequence_number })
        controller.enqueue(
          encoder.encode(`event: ${event.type}\ndata: ${data}\n\n`),
        )
      })
      controller.close()
    },
  })
}

/**
 * A structured turn whose `outputSchema` has an optional union and an optional
 * literal, captured on the wire. Strict mode makes every field required, so
 * each one needs a null option the model can send instead of leaving it out.
 */
export const Route = createFileRoute('/api/openai-optional-union-output-wire')({
  server: {
    handlers: {
      POST: async () => {
        const requestBodies: Array<{ model: string; stream?: boolean }> = []

        const capturingFetch: typeof fetch = async (input, init) => {
          const req =
            input instanceof Request ? input : new Request(input, init)
          const body = JSON.parse(await req.text())
          requestBodies.push(body)

          return body.stream
            ? new Response(makeResponseStream(body.model), {
                headers: { 'Content-Type': 'text/event-stream' },
              })
            : Response.json(makeResponse(body.model))
        }

        const adapter = createOpenaiChat('gpt-5.2', DUMMY_KEY, {
          fetch: capturingFetch,
        })

        try {
          const result = await chat({
            threadId: 'openai-optional-union-output-wire',
            adapter,
            messages: [{ role: 'user', content: 'Name the task.' }],
            outputSchema: answerSchema,
          })
          return Response.json({ ok: true, result, requestBodies })
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            requestBodies,
          })
        }
      },
    },
  },
})
