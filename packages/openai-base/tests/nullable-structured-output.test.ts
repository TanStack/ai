import { describe, expect, it } from 'vitest'
import { chat } from '@tanstack/ai'
import { z } from 'zod'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'
import { stubClient } from './stub-client'

type JsonSchema = Record<string, any>

type Format = { strict: boolean; schema: JsonSchema }

class ChatCompletionsAdapter extends OpenAIBaseChatCompletionsTextAdapter<string> {}
class ResponsesAdapter extends OpenAIBaseResponsesTextAdapter<string> {}

async function* chatCompletionsStream(reply: string) {
  yield {
    id: 'chatcmpl-1',
    model: 'test-model',
    choices: [{ delta: { content: reply }, finish_reason: 'stop' }],
  }
}

async function* responsesStream(reply: string) {
  const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 }
  const response = { id: 'resp-1', model: 'test-model', output: [], usage }
  yield { type: 'response.created', response }
  yield { type: 'response.output_text.delta', delta: reply }
  yield {
    type: 'response.completed',
    response: { ...response, status: 'completed' },
  }
}

const adapters = {
  'chat-completions': (reply: string, onFormat: (format: Format) => void) => {
    const client = stubClient({
      completions: async (params) => {
        onFormat(params['response_format'].json_schema)
        return chatCompletionsStream(reply)
      },
    })
    return new ChatCompletionsAdapter('test-model', 'openai-base', client)
  },
  responses: (reply: string, onFormat: (format: Format) => void) => {
    const client = stubClient({
      responses: async (params) => {
        onFormat(params['text'].format)
        return responsesStream(reply)
      },
    })
    return new ResponsesAdapter('test-model', 'openai-base', client)
  },
}

/** Every rule of OpenAI's strict mode that `schema` breaks. */
function strictViolations(schema: JsonSchema, path = '$'): Array<string> {
  const { type, properties = {}, required = [], items, anyOf = [] } = schema
  const found: Array<string> = []
  if (path === '$' && type !== 'object') found.push('$ is not an object')
  if (schema.oneOf || schema.allOf) found.push(`${path} has oneOf or allOf`)
  if ([type].flat().includes('object')) {
    if (schema.additionalProperties !== false) found.push(`${path} is open`)
    for (const key of Object.keys(properties)) {
      if (!required.includes(key)) found.push(`${path}.${key} is not required`)
    }
  }
  const children: Array<[string, JsonSchema]> = [
    ...Object.entries<JsonSchema>(properties),
    ...(items ? [['items', items] as [string, JsonSchema]] : []),
    ...anyOf.map((variant: JsonSchema, i: number) => [`anyOf${i}`, variant]),
  ]
  return [
    ...found,
    ...children.flatMap(([key, child]) =>
      strictViolations(child, `${path}.${key}`),
    ),
  ]
}

const note = z.object({
  text: z.string(),
  tag: z.string().optional(),
  author: z.string().nullable(),
})
// `tag` was left out, so its null goes. `author` really is null, so it stays.
const sentNote = { text: 'hi', tag: null, author: null }
const readNote = { text: 'hi', author: null }

const shape = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('circle'),
    radius: z.number().optional(),
    label: z.string().nullable(),
  }),
  z.object({ kind: z.literal('square'), side: z.number() }),
])
const sentShape = { kind: 'circle', radius: null, label: null }
const readShape = { kind: 'circle', label: null }

const values: Record<
  string,
  { schema: z.ZodType; sent: unknown; read: unknown }
> = {
  object: { schema: note, sent: sentNote, read: readNote },
  'array of objects': {
    schema: z.array(note),
    sent: [sentNote],
    read: [readNote],
  },
  'discriminated union': { schema: shape, sent: sentShape, read: readShape },
  'array of discriminated unions': {
    schema: z.array(shape),
    sent: [sentShape],
    read: [readShape],
  },
  record: {
    schema: z.record(z.string(), note),
    sent: [{ key: 'a', value: sentNote }],
    read: { a: readNote },
  },
  'nullable object in an object': {
    schema: z.object({ inner: note.nullable(), other: note.optional() }),
    sent: { inner: sentNote, other: null },
    read: { inner: readNote },
  },
}

const wrappers: Record<
  string,
  { wrap: (value: z.ZodType) => z.ZodType; acceptsNull: boolean }
> = {
  nullable: {
    wrap: (value) => z.object({ value: value.nullable() }),
    acceptsNull: true,
  },
  nullish: {
    wrap: (value) => z.object({ value: value.nullish() }),
    acceptsNull: true,
  },
  'nullable with a default': {
    wrap: (value) => z.object({ value: value.nullable().default(null) }),
    acceptsNull: true,
  },
  optional: {
    wrap: (value) => z.object({ value: value.optional() }),
    acceptsNull: false,
  },
  required: { wrap: (value) => z.object({ value }), acceptsNull: false },
}

async function ask(
  api: keyof typeof adapters,
  outputSchema: z.ZodType,
  answer: unknown,
) {
  let format: Format | undefined
  const result = await chat({
    threadId: 'thread-1',
    adapter: adapters[api](JSON.stringify(answer), (sent) => (format = sent)),
    messages: [{ role: 'user', content: 'Answer' }],
    outputSchema,
  })
  expect(format?.strict).toBe(true)
  expect(strictViolations(format?.schema ?? {})).toEqual([])
  return result
}

describe.each(['chat-completions', 'responses'] as const)(
  'nullable values in structured output on %s',
  (api) => {
    describe.each(Object.entries(values))('%s', (_value, value) => {
      it.each(Object.entries(wrappers))(
        '%s: drops only the nulls strict mode added',
        async (_wrapper, { wrap, acceptsNull }) => {
          const outputSchema = wrap(value.schema)
          expect(await ask(api, outputSchema, { value: value.sent })).toEqual({
            value: value.read,
          })
          if (!acceptsNull) return
          expect(await ask(api, outputSchema, { value: null })).toEqual({
            value: null,
          })
        },
      )

      it('nullable list item: drops only the nulls strict mode added', async () => {
        const outputSchema = z.object({
          value: z.array(value.schema.nullable()),
        })
        expect(
          await ask(api, outputSchema, { value: [value.sent, null] }),
        ).toEqual({ value: [value.read, null] })
      })
    })
  },
)
