import { createFileRoute } from '@tanstack/react-router'
import { chat, maxIterations, toolDefinition } from '@tanstack/ai'
import {
  createOpenRouterResponsesText,
  createOpenRouterText,
} from '@tanstack/ai-openrouter'
import { HTTPClient } from '@openrouter/sdk'
import { z } from 'zod'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'
// Not a combined tools-and-schema model, so structured output is its own call.
const MODEL = 'anthropic/claude-opus-4.1'

const shapeSchema = z.object({
  shape: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('circle'), radius: z.number().optional() }),
    z.object({ kind: z.literal('square'), side: z.number() }),
  ]),
})

// The strict wire made `radius` required + nullable, so the model sends null.
const ANSWER = JSON.stringify({ shape: { kind: 'circle', radius: null } })

const drawSchema = shapeSchema.extend({
  backdrop: shapeSchema.shape.shape.optional(),
})
const DRAW_ARGS = JSON.stringify({
  shape: { kind: 'circle', radius: null },
  backdrop: null,
})

function sse(events: Array<unknown>): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`)
  return new Response(`${body.join('')}data: [DONE]\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

function chatTextStream(text: string): Response {
  return sse([
    {
      id: 'chatcmpl-union',
      object: 'chat.completion.chunk',
      created: 0,
      model: MODEL,
      choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }],
    },
  ])
}

/** A Responses stream that ends with one output item. */
function responsesStream(item: Record<string, unknown>): Response {
  const response = { id: 'resp_union', object: 'response', model: MODEL }
  const text =
    item.type === 'message'
      ? [
          {
            type: 'response.output_text.delta',
            sequence_number: 1,
            item_id: item.id,
            output_index: 0,
            content_index: 0,
            delta: (item.content as Array<{ text: string }>)[0]!.text,
          },
        ]
      : [
          {
            type: 'response.output_item.added',
            sequence_number: 1,
            output_index: 0,
            item: { ...item, arguments: '', status: 'in_progress' },
          },
          {
            type: 'response.function_call_arguments.done',
            sequence_number: 2,
            item_id: item.id,
            output_index: 0,
            arguments: item.arguments,
          },
        ]
  return sse([
    {
      type: 'response.created',
      sequence_number: 0,
      response: { ...response, status: 'in_progress', output: [] },
    },
    ...text,
    {
      type: 'response.completed',
      sequence_number: 3,
      response: {
        ...response,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
      },
    },
  ])
}

function responsesText(text: string): Response {
  return responsesStream({
    id: 'msg_union',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text }],
  })
}

function responsesToolCall(args: string): Response {
  return responsesStream({
    id: 'call_union',
    call_id: 'call_union',
    type: 'function_call',
    name: 'draw_shape',
    arguments: args,
    status: 'completed',
  })
}

/**
 * Drives an OpenRouter text adapter with a `z.discriminatedUnion` in
 * `outputSchema`, and on the Responses API in a tool input too. The capturing
 * `fetch` answers with synthetic streams, so this needs no fixture.
 */
export const Route = createFileRoute(
  '/api/openrouter-discriminated-union-wire',
)({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const params = new URL(request.url).searchParams
        const responses = params.get('api') === 'responses'
        const mode = params.get('mode')
        const requestBodies: Array<any> = []
        let executedInput: unknown

        const httpClient = new HTTPClient({
          fetcher: async (input, init) => {
            const req =
              input instanceof Request ? input : new Request(input, init)
            requestBodies.push(JSON.parse(await req.text()))
            if (mode === 'tool') {
              return requestBodies.length === 1
                ? responsesToolCall(DRAW_ARGS)
                : responsesText('Drawn.')
            }
            return responses ? responsesText(ANSWER) : chatTextStream(ANSWER)
          },
        })
        const config = {
          serverURL: 'http://openrouter.test/api/v1',
          httpClient,
        }
        const adapter = responses
          ? createOpenRouterResponsesText(MODEL, DUMMY_KEY, config)
          : createOpenRouterText(MODEL, DUMMY_KEY, config)

        const drawShape = toolDefinition({
          name: 'draw_shape',
          description: 'Draw a shape',
          inputSchema: drawSchema,
        }).server((toolInput) => {
          executedInput = toolInput
          return { drawn: true }
        })

        try {
          if (mode === 'tool') {
            let text = ''
            for await (const chunk of chat({
              threadId: 'openrouter-discriminated-union-tool',
              adapter,
              messages: [{ role: 'user', content: 'Draw a circle.' }],
              tools: [drawShape],
              agentLoopStrategy: maxIterations(3),
            })) {
              if (chunk.type === 'RUN_ERROR') throw new Error(chunk.message)
              if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
            }
            return Response.json({
              ok: true,
              requestBodies,
              executedInput,
              text,
            })
          }
          const result = await chat({
            threadId: 'openrouter-discriminated-union-output',
            adapter,
            messages: [{ role: 'user', content: 'Pick a shape.' }],
            outputSchema: shapeSchema,
          })
          return Response.json({ ok: true, requestBodies, result })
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
