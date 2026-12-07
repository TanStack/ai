import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { OpenAIBaseChatCompletionsTextAdapter } from '../adapters/chat-completions-text'
import { OpenAIBaseResponsesTextAdapter } from '../adapters/responses-text'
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
                  kind: { const: 'optional' },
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
