import { describe, expect, it } from 'vitest'
import { createOpenAIClient } from '../src/client'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'
import type { AdapterYieldChunk } from '@tanstack/ai'

const logger = resolveDebugOption(false)
const model = 'gpt-5.5'

class Responses extends OpenAIBaseResponsesTextAdapter<string> {}

const call = {
  type: 'function_call',
  call_id: 'call_1',
  name: 'get_weather',
  arguments: '{"city":"Paris"}',
  status: 'completed',
}

/**
 * A stateless GitHub Copilot stream gives a new item id on each event of
 * the same output item. Only `output_index` stays the same.
 */
const events = [
  {
    type: 'response.output_item.added',
    output_index: 0,
    item: { ...call, id: 'fc_a', arguments: '', status: 'in_progress' },
  },
  {
    type: 'response.function_call_arguments.delta',
    output_index: 0,
    item_id: 'fc_b',
    delta: '{"city":',
  },
  {
    type: 'response.function_call_arguments.delta',
    output_index: 0,
    item_id: 'fc_c',
    delta: '"Paris"}',
  },
  {
    type: 'response.function_call_arguments.done',
    output_index: 0,
    item_id: 'fc_d',
    arguments: '{"city":"Paris"}',
  },
  {
    type: 'response.output_item.done',
    output_index: 0,
    item: { ...call, id: 'fc_e' },
  },
  {
    type: 'response.completed',
    response: {
      id: 'response-1',
      model,
      status: 'completed',
      output: [{ ...call, id: 'fc_f' }],
    },
  },
]

async function run(
  stream: Array<unknown> = events,
  method: 'chatStream' | 'structuredOutputStream' = 'chatStream',
) {
  const client = createOpenAIClient({
    apiKey: 'test-key',
    fetch: async () =>
      new Response(
        stream.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  })
  const chunks: Array<AdapterYieldChunk> = []
  const adapter = new Responses(model, 'openai', client)
  const options = {
    threadId: 'thread-1',
    logger,
    model,
    messages: [{ role: 'user' as const, content: 'Weather in Paris?' }],
  }
  for await (const chunk of method === 'chatStream'
    ? adapter.chatStream(options)
    : adapter.structuredOutputStream({
        chatOptions: options,
        outputSchema: { type: 'object', properties: {} },
      })) {
    chunks.push(chunk)
  }
  return chunks
}

describe('Responses adapter with item ids that change on each event', () => {
  it('streams one tool call with all of its arguments', async () => {
    const chunks = await run()
    const starts = chunks.filter((chunk) => chunk.type === 'TOOL_CALL_START')
    const args = chunks.flatMap((chunk) =>
      chunk.type === 'TOOL_CALL_ARGS' ? [chunk.delta] : [],
    )
    const ends = chunks.flatMap((chunk) =>
      chunk.type === 'TOOL_CALL_END' ? [chunk] : [],
    )
    expect(starts).toHaveLength(1)
    expect(args).toStrictEqual(['{"city":', '"Paris"}'])
    expect(ends).toHaveLength(1)
    expect(ends[0]?.toolCallId).toBe('call_1')
    expect(ends[0]?.input).toStrictEqual({ city: 'Paris' })
  })

  it('joins the completed item by call id when its position differs', async () => {
    // Reasoning takes output index 0 in the stream, but the completed output
    // holds only the call, at position 0.
    const shifted = events.map((event) =>
      event.type === 'response.completed'
        ? event
        : { ...event, output_index: 1 },
    )
    const chunks = await run([
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'reasoning', id: 'rs_1', summary: [] },
      },
      ...shifted,
    ])
    expect(
      chunks.filter((chunk) => chunk.type === 'TOOL_CALL_START'),
    ).toHaveLength(1)
    expect(
      chunks.filter((chunk) => chunk.type === 'TOOL_CALL_END'),
    ).toHaveLength(1)
  })

  it.each([
    ['chatStream', 'No way.'],
    ['structuredOutputStream', 'Model refused: No way.'],
  ] as const)(
    'reports one streamed refusal from %s',
    async (method, message) => {
      const refusal = (type: string, id: string, fields: object) => ({
        type: `response.${type}`,
        item_id: id,
        output_index: 0,
        content_index: 0,
        ...fields,
      })
      const chunks = await run(
        [
          refusal('content_part.added', 'msg_a', {
            part: { type: 'refusal', refusal: '' },
          }),
          refusal('refusal.delta', 'msg_b', { delta: 'No ' }),
          refusal('refusal.delta', 'msg_c', { delta: 'way' }),
          refusal('refusal.done', 'msg_d', { refusal: 'No way.' }),
          {
            type: 'response.completed',
            response: {
              id: 'response-1',
              model,
              status: 'completed',
              output: [],
            },
          },
        ],
        method,
      )
      const errors = chunks.filter((chunk) => chunk.type === 'RUN_ERROR')
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ message, code: 'refusal' })
    },
  )
})
