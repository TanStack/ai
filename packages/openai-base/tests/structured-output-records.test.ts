import { describe, expect, it } from 'vitest'
import { chat, convertSchemaToJsonSchema } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { z } from 'zod'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'
import { stubClient } from './stub-client'

function asyncIterable<T>(items: Array<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0
      return {
        next() {
          return Promise.resolve(
            index < items.length
              ? { value: items[index++]!, done: false }
              : { value: undefined as T, done: true },
          )
        },
      }
    },
  }
}

const outputSchema = z.object({
  labels: z.record(z.string(), z.string()),
})

const reply = '{"labels":[{"key":"env","value":"prod"}]}'

function wireSchema(
  request: Record<string, any>,
  api: 'chat-completions' | 'responses',
): Record<string, any> {
  return api === 'chat-completions'
    ? request['response_format'].json_schema.schema
    : request['text'].format.schema
}

function chatCompletionsAdapter(
  requests: Array<Record<string, any>>,
  replyText = reply,
) {
  const client = stubClient({
    completions: (params: Record<string, any>) => {
      requests.push(params)
      if (!params.stream) {
        return Promise.resolve({
          id: 'chatcmpl-1',
          model: 'test-model',
          choices: [{ message: { content: replyText } }],
        })
      }
      return Promise.resolve(
        asyncIterable([
          {
            id: 'chatcmpl-1',
            model: 'test-model',
            choices: [{ delta: { content: replyText }, finish_reason: null }],
          },
          {
            id: 'chatcmpl-1',
            model: 'test-model',
            choices: [{ delta: {}, finish_reason: 'stop' }],
          },
        ]),
      )
    },
  })
  class Adapter extends OpenAIBaseChatCompletionsTextAdapter<string> {
    constructor() {
      super('test-model', 'openai-base', client)
    }
  }
  return new Adapter()
}

function responsesAdapter(
  requests: Array<Record<string, any>>,
  replyText = reply,
) {
  const client = stubClient({
    responses: (params: Record<string, any>) => {
      requests.push(params)
      if (!params.stream) {
        return Promise.resolve({
          id: 'resp-1',
          model: 'test-model',
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: replyText }],
            },
          ],
        })
      }
      return Promise.resolve(
        asyncIterable([
          {
            type: 'response.created',
            response: {
              id: 'resp-1',
              model: 'test-model',
              output: [],
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          },
          { type: 'response.output_text.delta', delta: replyText },
          {
            type: 'response.completed',
            response: {
              id: 'resp-1',
              model: 'test-model',
              status: 'completed',
              output: [],
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          },
        ]),
      )
    },
  })
  class Adapter extends OpenAIBaseResponsesTextAdapter<string> {
    constructor() {
      super('test-model', 'openai-base', client)
    }
  }
  return new Adapter()
}

describe('structured output records', () => {
  it.each([
    ['chat-completions', chatCompletionsAdapter],
    ['responses', responsesAdapter],
  ] as const)(
    'round-trips a string-valued record through %s validation',
    async (api, makeAdapter) => {
      const requests: Array<Record<string, any>> = []
      const result = await chat({
        threadId: 'thread-1',
        adapter: makeAdapter(requests),
        messages: [{ role: 'user', content: 'Return the labels' }],
        outputSchema,
      })

      expect(wireSchema(requests[0]!, api).properties.labels).toMatchObject({
        type: 'array',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            value: { type: 'string' },
          },
          required: ['key', 'value'],
          additionalProperties: false,
        },
      })
      expect(result).toEqual({ labels: { env: 'prod' } })
    },
  )

  it.each([
    ['chat-completions', chatCompletionsAdapter],
    ['responses', responsesAdapter],
  ] as const)(
    'restores a direct %s structuredOutput result through the adapter hook',
    async (api, makeAdapter) => {
      const requests: Array<Record<string, any>> = []
      const adapter = makeAdapter(requests)
      const jsonSchema = convertSchemaToJsonSchema(outputSchema)!
      const result = await adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          logger: resolveDebugOption(false),
          model: 'test-model',
          messages: [{ role: 'user', content: 'Return the labels' }],
        },
        outputSchema: jsonSchema,
      })

      expect(wireSchema(requests[0]!, api).properties.labels.type).toBe('array')
      // The adapter returns the wire shape. The engine restores it once,
      // through the hook, as it does for strict nulls.
      expect(
        adapter.normalizeStructuredOutput(result.data, jsonSchema),
      ).toEqual({ labels: { env: 'prod' } })
    },
  )

  it.each([
    ['chat-completions', chatCompletionsAdapter],
    ['responses', responsesAdapter],
  ] as const)(
    'restores records on a streamed %s result',
    async (_api, make) => {
      const stream = chat({
        threadId: 'thread-1',
        adapter: make([]),
        messages: [{ role: 'user', content: 'Return the labels' }],
        outputSchema,
        stream: true,
      })
      let object: unknown
      for await (const chunk of stream as AsyncIterable<any>) {
        if (chunk.name === 'structured-output.complete') {
          object = chunk.value.object
        }
      }
      expect(object).toEqual({ labels: { env: 'prod' } })
    },
  )

  it.each([
    ['chat-completions', chatCompletionsAdapter],
    ['responses', responsesAdapter],
  ] as const)(
    'drops strict nulls inside record values on %s',
    async (api, makeAdapter) => {
      const requests: Array<Record<string, any>> = []
      const result = await chat({
        threadId: 'thread-1',
        adapter: makeAdapter(
          requests,
          '{"entries":[{"key":"first","value":{"label":"A","note":null}}]}',
        ),
        messages: [{ role: 'user', content: 'Return the entries' }],
        outputSchema: z.object({
          entries: z.record(
            z.string(),
            z.object({ label: z.string(), note: z.string().optional() }),
          ),
        }),
      })

      expect(
        wireSchema(requests[0]!, api).properties.entries.items.properties.value
          .properties.note.type,
      ).toEqual(['string', 'null'])
      expect(result).toEqual({ entries: { first: { label: 'A' } } })
    },
  )

  it.each([
    ['chat-completions', chatCompletionsAdapter],
    ['responses', responsesAdapter],
  ] as const)(
    'keeps a discriminated union strict and drops its strict nulls on %s',
    async (api, makeAdapter) => {
      const requests: Array<Record<string, any>> = []
      const result = await chat({
        threadId: 'thread-1',
        adapter: makeAdapter(
          requests,
          '{"filters":[{"key":"stage","value":{"type":"LIST","values":["2"],"label":null}}]}',
        ),
        messages: [{ role: 'user', content: 'Return the filters' }],
        outputSchema: z.object({
          filters: z.record(
            z.string(),
            z.discriminatedUnion('type', [
              z.object({
                type: z.literal('LIST'),
                values: z.array(z.string()),
                label: z.string().optional(),
              }),
              z.object({ type: z.literal('TEXT'), value: z.string() }),
            ]),
          ),
        }),
      })

      const request = requests[0]!
      const format =
        api === 'chat-completions'
          ? request['response_format'].json_schema
          : request['text'].format
      expect(format.strict).toBe(true)
      const value = wireSchema(request, api).properties.filters.items.properties
        .value
      expect(value.oneOf).toBeUndefined()
      expect(value.anyOf).toHaveLength(2)
      expect(result).toEqual({
        filters: { stage: { type: 'LIST', values: ['2'] } },
      })
    },
  )

  // `@tanstack/ai` leaves an optional union out of `required`, so the adapter
  // adds the null branch itself and can still drop a null inside a variant.
  const variants = [
    z.object({ kind: z.literal('circle'), radius: z.number().optional() }),
    z.object({ kind: z.literal('square'), side: z.number() }),
  ] as const
  const adapters = [
    ['chat-completions', chatCompletionsAdapter],
    ['responses', responsesAdapter],
  ] as const
  const unions = [
    ['z.union', z.union(variants)],
    ['z.discriminatedUnion', z.discriminatedUnion('kind', variants)],
  ] as const
  it.each(
    adapters.flatMap(([api, makeAdapter]) =>
      unions.map(([name, union]) => ({ api, makeAdapter, name, union })),
    ),
  )(
    'drops the strict nulls of an optional $name on $api',
    async ({ api, makeAdapter, union }) => {
      const requests: Array<Record<string, any>> = []
      const ask = (answer: string) =>
        chat({
          threadId: 'thread-1',
          adapter: makeAdapter(requests, answer),
          messages: [{ role: 'user', content: 'Return a shape' }],
          outputSchema: z.object({ shape: union.optional() }),
        })

      expect(await ask('{"shape":{"kind":"circle","radius":null}}')).toEqual({
        shape: { kind: 'circle' },
      })
      expect(await ask('{"shape":null}')).toEqual({})
      const { shape } = wireSchema(requests[0]!, api).properties
      expect(shape.oneOf).toBeUndefined()
      expect(shape.anyOf).toHaveLength(3)
      expect(shape.anyOf[2]).toEqual({ type: 'null' })
    },
  )
})
