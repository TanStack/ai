import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { convertSchemaToJsonSchema } from '@tanstack/ai'
import { OpenAIBaseChatCompletionsTextAdapter } from '../adapters/chat-completions-text'
import { OpenAIBaseResponsesTextAdapter } from '../adapters/responses-text'
import { convertFunctionToolToChatCompletionsFormat } from '../adapters/chat-completions-tool-converter'
import { convertFunctionToolToResponsesFormat } from '../adapters/responses-tool-converter'
import { createToolInputNormalizer } from './tool-input-normalizer'
import type { Tool } from '@tanstack/ai'

class Completions extends OpenAIBaseChatCompletionsTextAdapter<string> {}
class Responses extends OpenAIBaseResponsesTextAdapter<string> {}

describe('createToolInputNormalizer', () => {
  it('removes a null synthesized for an optional enum', () => {
    const tool: Tool = {
      name: 'optional_enum',
      description: 'Uses an optional literal value',
      inputSchema: {
        type: 'object',
        properties: {
          value: { type: 'string', enum: ['canary'] },
        },
        required: [],
      },
    }
    const normalize = createToolInputNormalizer([tool])

    expect(normalize(tool.name, { value: null })).toEqual({})
  })

  it('turns a strict key/value list back into a record', () => {
    const tool: Tool = {
      name: 'store_labels',
      description: 'Store labels',
      inputSchema: {
        type: 'object',
        properties: {
          labels: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
        },
        required: ['labels'],
      },
    }
    const normalize = createToolInputNormalizer([tool])

    expect(
      normalize(tool.name, {
        labels: [
          { key: 'env', value: 'prod' },
          { key: '__proto__', value: 'kept' },
        ],
      }),
    ).toEqual({ labels: { env: 'prod', ['__proto__']: 'kept' } })
  })

  it('leaves a list with a repeated key for validation to reject', () => {
    const tool: Tool = {
      name: 'tag',
      description: 'tag',
      inputSchema: z.object({ labels: z.record(z.string(), z.string()) }),
    }
    const input = {
      labels: [
        { key: 'env', value: 'prod' },
        { key: 'env', value: 'dev' },
      ],
    }
    expect(createToolInputNormalizer([tool])('tag', input)).toEqual(input)
  })

  it('round-trips nested records and record value objects', () => {
    const tool: Tool = {
      name: 'store_custom_fields',
      description: 'Store custom fields',
      inputSchema: z.object({
        customFields: z.record(
          z.string(),
          z.object({
            label: z.string(),
            note: z.string().optional(),
            counts: z.record(z.string(), z.number()),
          }),
        ),
      }),
    }
    const normalize = createToolInputNormalizer([tool])

    expect(
      normalize(tool.name, {
        customFields: [
          {
            key: 'first',
            value: {
              label: 'First',
              note: null,
              counts: [
                { key: 'a', value: 1 },
                { key: 'b', value: 2 },
              ],
            },
          },
        ],
      }),
    ).toEqual({
      customFields: {
        first: { label: 'First', counts: { a: 1, b: 2 } },
      },
    })
  })

  it('leaves malformed key/value lists for validation to reject', () => {
    const tool: Tool = {
      name: 'store_labels',
      description: 'Store labels',
      inputSchema: {
        type: 'object',
        properties: {
          labels: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
        },
        required: ['labels'],
      },
    }
    const normalize = createToolInputNormalizer([tool])
    const input = { labels: [{ value: 'missing key' }] }

    expect(normalize(tool.name, input)).toEqual(input)
  })

  it('leaves non-strict tool inputs unchanged', () => {
    const tool: Tool = {
      name: 'non_strict',
      description: 'Uses a schema outside the strict subset',
      inputSchema: {
        type: 'object',
        properties: { optional: { type: 'string' } },
        oneOf: [{ required: ['optional'] }, { required: [] }],
      },
    }
    const normalize = createToolInputNormalizer([tool])
    const input = { optional: null }

    expect(normalize(tool.name, input)).toBe(input)
  })

  it('does not guess when public tool names are ambiguous', () => {
    const tools: Array<Tool> = [
      {
        name: 'duplicate',
        description: 'First tool',
        inputSchema: {
          type: 'object',
          properties: { firstOptional: { type: 'string' } },
        },
      },
      {
        name: 'duplicate',
        description: 'Second tool',
        inputSchema: {
          type: 'object',
          properties: { secondOptional: { type: 'string' } },
        },
      },
    ]
    const normalize = createToolInputNormalizer(tools)
    const input = { firstOptional: null, secondOptional: null }

    expect(normalize('duplicate', input)).toBe(input)
  })

  it('leaves anyOf inputs unchanged when variant widening is ambiguous', () => {
    const tool: Tool = {
      name: 'union',
      description: 'Uses variant-specific nullability',
      inputSchema: {
        type: 'object',
        properties: {
          value: {
            anyOf: [
              {
                type: 'object',
                properties: {
                  kind: { type: 'string' },
                  note: { type: 'string' },
                },
                required: ['kind'],
              },
              {
                type: 'object',
                properties: {
                  kind: { const: 'nullable' },
                  note: { type: ['string', 'null'] },
                },
                required: ['kind', 'note'],
              },
            ],
          },
        },
        required: ['value'],
      },
    }
    const normalize = createToolInputNormalizer([tool])
    const input = { value: { kind: 'nullable', note: null } }

    expect(normalize(tool.name, input)).toBe(input)
  })

  it.each([
    ['const', { anyOf: [{ type: 'string' }, { const: null }] }],
    ['enum', { anyOf: [{ type: 'string' }, { enum: [null] }] }],
  ])('preserves genuine null accepted by an anyOf %s branch', (_, value) => {
    const tool: Tool = {
      name: 'nullable_union',
      description: 'Uses an optional union that genuinely accepts null',
      inputSchema: {
        type: 'object',
        properties: { value },
        required: [],
      },
    }
    const normalize = createToolInputNormalizer([tool])
    const input = { value: null }

    expect(normalize(tool.name, input)).toBe(input)
  })

  it('builds the inverse map from the supplied converter', () => {
    const tool: Tool = {
      name: 'ask',
      description: 'Ask',
      inputSchema: {
        type: 'object',
        properties: {
          note: { type: 'string' },
        },
        required: ['note'],
      },
    }

    const defaultNormalize = createToolInputNormalizer([tool])
    expect(defaultNormalize(tool.name, { note: null })).toEqual({ note: null })

    const normalize = createToolInputNormalizer([tool], () => ({
      schema: {
        type: 'object',
        properties: { note: { type: ['string', 'null'] } },
        required: ['note'],
      },
      nullWideningMap: { properties: { note: { widened: true } } },
    }))
    expect(normalize(tool.name, { note: null })).toEqual({})
  })
})

describe('adapter normalizeToolInput', () => {
  const tool: Tool = {
    name: 'bookFlight',
    description: 'Book a flight',
    inputSchema: {
      type: 'object',
      properties: {
        destination: { type: 'string' },
        date: { type: 'string' },
        note: { type: ['string', 'null'] },
      },
      required: ['destination'],
      additionalProperties: false,
    },
  }

  it('removes a strict null and keeps a nullable null', () => {
    const input = { destination: 'Tokyo', date: null, note: null }
    for (const adapter of [
      new Completions('gpt-test', 'openai', {} as never),
      new Responses('gpt-test', 'openai', {} as never),
    ]) {
      expect(adapter.normalizeToolInput(tool.name, input, [tool])).toEqual({
        destination: 'Tokyo',
        note: null,
      })
    }
  })

  it('undoes a strict null when the tool schema is still zod', () => {
    const zodTool: Tool = {
      name: 'bookFlight',
      description: 'Book a flight',
      inputSchema: z.object({
        destination: z.string(),
        date: z.string().optional(),
        note: z.string().nullable(),
      }),
    }
    const input = { destination: 'Tokyo', date: null, note: null }
    for (const adapter of [
      new Completions('gpt-test', 'openai', {} as never),
      new Responses('gpt-test', 'openai', {} as never),
    ]) {
      expect(
        adapter.normalizeToolInput(zodTool.name, input, [zodTool]),
      ).toEqual({
        destination: 'Tokyo',
        note: null,
      })
    }
  })
})

describe('discriminated unions', () => {
  const filterTool: Tool = {
    name: 'search',
    description: 'Search with one filter',
    inputSchema: z.object({
      filter: z
        .discriminatedUnion('type', [
          z.object({
            type: z.literal('TEXT'),
            operator: z.enum(['CONTAINS', 'EQUAL']).optional(),
            value: z.string().optional(),
          }),
          z.object({
            type: z.literal('DATE'),
            value: z
              .tuple([z.string().nullable(), z.string().nullable()])
              .nullable(),
          }),
        ])
        .optional(),
    }),
  }

  it('sends a discriminated union as a strict anyOf', () => {
    const jsonTool = {
      ...filterTool,
      inputSchema: convertSchemaToJsonSchema(filterTool.inputSchema),
    }
    for (const out of [
      convertFunctionToolToChatCompletionsFormat(jsonTool),
      convertFunctionToolToResponsesFormat(jsonTool),
    ]) {
      const parameters =
        'function' in out ? out.function.parameters : out.parameters
      const strict = 'function' in out ? out.function.strict : out.strict
      expect(strict).toBe(true)
      expect(JSON.stringify(parameters)).not.toContain('oneOf')
      expect(parameters).toMatchObject({
        properties: { filter: { anyOf: expect.any(Array) } },
      })
    }
  })

  it('drops synthetic nulls by variant and keeps genuine ones', () => {
    const normalize = createToolInputNormalizer([filterTool])
    expect(
      normalize(filterTool.name, {
        filter: { type: 'TEXT', operator: null, value: null },
      }),
    ).toEqual({ filter: { type: 'TEXT' } })
    expect(
      normalize(filterTool.name, { filter: { type: 'DATE', value: null } }),
    ).toEqual({ filter: { type: 'DATE', value: null } })
    expect(normalize(filterTool.name, { filter: null })).toEqual({})
  })

  it('restores a record inside a variant, picked by the discriminator', () => {
    const nodesTool: Tool = {
      name: 'page',
      description: 'Lay out a page',
      inputSchema: z.object({
        nodes: z.array(
          z.discriminatedUnion('type', [
            z.object({ type: z.literal('text'), markdown: z.string() }),
            z.object({
              type: z.literal('table'),
              filters: z
                .record(
                  z.string(),
                  z.object({ value: z.string(), label: z.string().optional() }),
                )
                .optional(),
            }),
          ]),
        ),
      }),
    }
    const jsonTool = {
      ...nodesTool,
      inputSchema: convertSchemaToJsonSchema(nodesTool.inputSchema),
    }
    expect(convertFunctionToolToResponsesFormat(jsonTool).strict).toBe(true)

    const normalize = createToolInputNormalizer([nodesTool])
    expect(
      normalize(nodesTool.name, {
        nodes: [
          { type: 'text', markdown: 'Hi' },
          {
            type: 'table',
            filters: [{ key: 'stage', value: { value: 'won', label: null } }],
          },
          { type: 'table', filters: null },
        ],
      }),
    ).toEqual({
      nodes: [
        { type: 'text', markdown: 'Hi' },
        { type: 'table', filters: { stage: { value: 'won' } } },
        { type: 'table' },
      ],
    })
  })

  it('keeps a nullable object, record or tagged union strict', () => {
    const point = z.object({ x: z.number(), label: z.string().optional() })
    const text = z.object({
      type: z.literal('text'),
      note: z.string().optional(),
    })
    const image = z.object({ type: z.literal('image'), url: z.string() })
    const nullableTool: Tool = {
      name: 'draw',
      description: 'Draw',
      inputSchema: z.object({
        point: point.nullable(),
        named: z.union([z.string(), point]),
        points: z.record(z.string(), point).nullable(),
        node: z.union([text, image, z.null()]),
      }),
    }
    const jsonTool = {
      ...nullableTool,
      inputSchema: convertSchemaToJsonSchema(nullableTool.inputSchema),
    }
    expect(convertFunctionToolToResponsesFormat(jsonTool).strict).toBe(true)

    const normalize = createToolInputNormalizer([nullableTool])
    expect(
      normalize(nullableTool.name, {
        point: { x: 1, label: null },
        named: { x: 2, label: null },
        points: [{ key: 'a', value: { x: 3, label: null } }],
        node: { type: 'text', note: null },
      }),
    ).toEqual({
      point: { x: 1 },
      named: { x: 2 },
      points: { a: { x: 3 } },
      node: { type: 'text' },
    })
    const scalars = { point: null, named: 'home', points: null, node: null }
    expect(normalize(nullableTool.name, scalars)).toEqual(scalars)
  })

  it.each([
    ['required', { required: ['x'] }],
    ['type', { type: ['object', 'null'], additionalProperties: false }],
    ['minProperties', { minProperties: 1 }],
    ['maxProperties', { maxProperties: 5 }],
  ])(
    'keeps a nullable object or tagged union with its own %s non-strict',
    (_, siblings) => {
      const record = {
        type: 'object',
        additionalProperties: { type: 'string' },
      }
      const point = { type: 'object', properties: { x: { type: 'string' } } }
      const tagged = ['a', 'b'].map((kind) => ({
        type: 'object',
        properties: { kind: { const: kind }, x: { type: 'string' } },
        required: ['kind'],
      }))
      for (const containers of [[record], [point], tagged]) {
        const tool: Tool = {
          name: 'draw',
          description: 'Draw',
          inputSchema: {
            type: 'object',
            properties: {
              value: { ...siblings, anyOf: [...containers, { type: 'null' }] },
            },
          },
        }
        const sent = convertFunctionToolToResponsesFormat(tool)
        expect(sent.strict).toBe(false)
        expect(sent.parameters).toEqual(tool.inputSchema)
        const input = { value: { kind: 'a', x: null } }
        expect(createToolInputNormalizer([tool])('draw', input)).toEqual(input)
      }
    },
  )

  it('keeps a oneOf without a discriminator non-strict', () => {
    const oneOfTool: Tool = {
      name: 'pick',
      description: 'Pick a shape',
      inputSchema: {
        type: 'object',
        properties: {
          value: {
            oneOf: [
              {
                type: 'object',
                properties: { a: { type: 'string' } },
                required: ['a'],
              },
              {
                type: 'object',
                properties: { b: { type: 'string' } },
                required: ['b'],
              },
            ],
          },
        },
        required: ['value'],
      },
    }
    expect(convertFunctionToolToResponsesFormat(oneOfTool).strict).toBe(false)
  })

  const variant = (tag: string, type: string | Array<string> = 'object') => ({
    type,
    properties: { type: { const: tag } },
    required: ['type'],
  })

  it('keeps a discriminated union at the root non-strict', () => {
    const rootTool: Tool = {
      name: 'root_union',
      description: 'Union root',
      inputSchema: { oneOf: [variant('A'), variant('B')] },
    }
    expect(convertFunctionToolToResponsesFormat(rootTool).strict).toBe(false)
  })

  it('keeps an anyOf root non-strict in both adapters', () => {
    const rootTool: Tool = {
      name: 'root_any_of',
      description: 'anyOf root',
      inputSchema: { anyOf: [variant('A'), variant('B')] },
    }
    expect(convertFunctionToolToResponsesFormat(rootTool).strict).toBe(false)
    expect(
      convertFunctionToolToChatCompletionsFormat(rootTool).function.strict,
    ).toBe(false)
  })

  it('leaves literal values untouched', () => {
    const literal = { oneOf: [variant('A'), variant('B')] }
    const literalTool: Tool = {
      name: 'literal_default',
      description: 'Literal default',
      inputSchema: {
        type: 'object',
        properties: { value: { type: 'string', default: literal } },
        required: ['value'],
      },
    }
    const out = convertFunctionToolToResponsesFormat(literalTool)
    expect(out.parameters).toMatchObject({
      properties: { value: { default: literal } },
    })
  })

  it('converts a union under a property named like a literal keyword', () => {
    const namedTool: Tool = {
      name: 'keyword_named_property',
      description: 'Property named default',
      inputSchema: {
        type: 'object',
        properties: { default: { oneOf: [variant('A'), variant('B')] } },
        required: ['default'],
      },
    }
    const responses = convertFunctionToolToResponsesFormat(namedTool)
    expect(responses.strict).toBe(true)
    expect(responses.parameters).toMatchObject({
      properties: { default: { anyOf: expect.any(Array) } },
    })
    expect(
      convertFunctionToolToChatCompletionsFormat(namedTool).function.strict,
    ).toBe(true)
  })

  it('keeps a oneOf with a nullable variant non-strict', () => {
    const nullableTool: Tool = {
      name: 'nullable_variant',
      description: 'Nullable variant',
      inputSchema: {
        type: 'object',
        properties: {
          value: { oneOf: [variant('A', ['object', 'null']), variant('B')] },
        },
        required: ['value'],
      },
    }
    expect(convertFunctionToolToResponsesFormat(nullableTool).strict).toBe(
      false,
    )
  })
})
