import { describe, expect, it } from 'vitest'
import { chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createOpenAIClient } from '../src/client'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'
import type { AdapterYieldChunk, JSONSchema } from '@tanstack/ai'

const logger = resolveDebugOption(false)
const model = 'gpt-5.4-mini'
const messages = [{ role: 'user' as const, content: 'Plan the operations' }]

class Responses extends OpenAIBaseResponsesTextAdapter<string> {}

const outputSchema: JSONSchema = {
  type: 'object',
  properties: { operations: { type: 'string' } },
  required: ['operations'],
  additionalProperties: false,
}

// GPT-5.x can send two message items in one response: first a
// `commentary` message, then the `final_answer` message. In structured
// output, the commentary often holds a copy of the JSON.
const commentaryText = '{"operations":"[]"}'
const answerText = '{"operations":"done"}'

function message(id: string, phase: string, text: string) {
  return {
    type: 'message',
    id,
    role: 'assistant',
    status: 'completed',
    phase,
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

const commentary = message('msg_commentary', 'commentary', commentaryText)
const answer = message('msg_answer', 'final_answer', answerText)

type Shape = 'deltas' | 'content_part.added' | 'content_part.done' | 'none'

/** The stream events of one message item. `shape` sets where its text is. */
function itemEvents(
  item: ReturnType<typeof message>,
  outputIndex: number,
  shape: Shape,
) {
  const text = item.content[0]!.text
  const at = { item_id: item.id, output_index: outputIndex, content_index: 0 }
  const part = (value: string) => ({
    type: 'output_text',
    text: value,
    annotations: [],
  })
  return [
    {
      type: 'response.output_item.added',
      output_index: outputIndex,
      item: { ...item, status: 'in_progress', content: [] },
    },
    {
      type: 'response.content_part.added',
      ...at,
      part: part(shape === 'content_part.added' ? text : ''),
    },
    ...(shape === 'deltas'
      ? [{ type: 'response.output_text.delta', ...at, delta: text }]
      : []),
    {
      type: 'response.content_part.done',
      ...at,
      part: part(shape === 'none' ? '' : text),
    },
    { type: 'response.output_item.done', output_index: outputIndex, item },
  ]
}

function streamEvents(shape: Shape) {
  return [
    {
      type: 'response.created',
      response: { id: 'resp_1', model, status: 'in_progress', output: [] },
    },
    ...itemEvents(commentary, 0, shape),
    ...itemEvents(answer, 1, shape),
    {
      type: 'response.completed',
      response: {
        id: 'resp_1',
        model,
        status: 'completed',
        output: [commentary, answer],
        usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
      },
    },
  ]
}

/** An adapter whose client answers each request from these fakes. */
function adapterFor(events: Array<unknown>) {
  const client = createOpenAIClient({
    apiKey: 'test-key',
    maxRetries: 0,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { stream?: boolean }
      if (!body.stream) {
        return Response.json({
          id: 'resp_1',
          object: 'response',
          model,
          status: 'completed',
          output: [commentary, answer],
        })
      }
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    },
  })
  return new Responses(model, 'openai', client)
}

async function collect(stream: AsyncIterable<AdapterYieldChunk>) {
  const chunks: Array<AdapterYieldChunk> = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function textOf(chunks: Array<AdapterYieldChunk>) {
  return chunks
    .flatMap((chunk) =>
      chunk.type === 'TEXT_MESSAGE_CONTENT' ? [chunk.delta] : [],
    )
    .join('')
}

function responseItemsOf(chunks: Array<AdapterYieldChunk>) {
  const finished = chunks.find((chunk) => chunk.type === 'RUN_FINISHED')
  return (
    finished?.metadata as
      | { tanstack?: { responseItems?: Array<unknown> } }
      | undefined
  )?.tanstack?.responseItems
}

const shapes: Array<Shape> = [
  'deltas',
  'content_part.added',
  'content_part.done',
  'none',
]

describe.each(shapes)('Responses commentary message, text in %s', (shape) => {
  it('chat() with an outputSchema returns only the final_answer JSON', async () => {
    const result = await chat({
      threadId: 'thread-1',
      adapter: adapterFor(streamEvents(shape)),
      messages,
      outputSchema,
    })
    expect(result).toStrictEqual({ operations: 'done' })
  })

  it('chatStream with an outputSchema leaves the commentary out', async () => {
    const chunks = await collect(
      adapterFor(streamEvents(shape)).chatStream({
        threadId: 'thread-1',
        logger,
        model,
        messages,
        outputSchema,
      }),
    )
    expect(textOf(chunks)).toBe(answerText)
    expect(responseItemsOf(chunks)).toStrictEqual([
      { id: 'msg_answer', phase: 'final_answer', textLength: 21 },
    ])
  })

  it('chat() with no outputSchema keeps the commentary', async () => {
    const chunks = await collect(
      chat({
        threadId: 'thread-1',
        adapter: adapterFor(streamEvents(shape)),
        messages,
      }),
    )
    expect(textOf(chunks)).toBe(commentaryText + answerText)
    expect(responseItemsOf(chunks)).toStrictEqual([
      { id: 'msg_commentary', phase: 'commentary', textLength: 19 },
      { id: 'msg_answer', phase: 'final_answer', textLength: 21 },
    ])
  })
})

describe('Responses structured output with a commentary message', () => {
  it('structuredOutputStream returns only the final_answer JSON', async () => {
    const chunks = await collect(
      adapterFor(streamEvents('deltas')).structuredOutputStream({
        chatOptions: { threadId: 'thread-1', logger, model, messages },
        outputSchema,
      }),
    )
    const complete = chunks.find(
      (chunk) =>
        chunk.type === 'CUSTOM' && chunk.name === 'structured-output.complete',
    )
    expect(chunks.some((chunk) => chunk.type === 'RUN_ERROR')).toBe(false)
    expect(complete?.type === 'CUSTOM' && complete.value).toMatchObject({
      object: { operations: 'done' },
      raw: answerText,
    })
  })

  it('structuredOutput returns only the final_answer JSON', async () => {
    const result = await adapterFor([]).structuredOutput({
      chatOptions: { threadId: 'thread-1', logger, model, messages },
      outputSchema,
    })
    expect(result.data).toStrictEqual({ operations: 'done' })
    expect(result.rawText).toBe(answerText)
  })
})
