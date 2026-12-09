import { describe, expect, it } from 'vitest'
import { lazySearchInputSchema } from '@tanstack/ai'
import { convertFunctionToolToAdapterFormat } from './function-tool'
import type { Tool } from '@tanstack/ai'

describe('function-tool adapter converter', () => {
  it('falls back from strict mode when an anyOf variant needs null widening', () => {
    const out = convertFunctionToolToAdapterFormat(anyOfOptionalVariantTool)

    expect(out.strict).toBe(false)
  })

  it('falls back from strict mode for boolean schema nodes', () => {
    const out = convertFunctionToolToAdapterFormat(booleanSchemaTool)

    expect(out.strict).toBe(false)
    expect(out.parameters).toEqual(booleanSchemaTool.inputSchema)
  })

  it('keeps lazySearchInputSchema satisfiable under OpenAI strict conversion', () => {
    const out = convertFunctionToolToAdapterFormat({
      name: '__lazy__tool__discovery__',
      description: 'Find tools',
      inputSchema: lazySearchInputSchema,
    })

    expect(out.strict).toBe(true)
    const params = out.parameters as {
      anyOf?: unknown
      additionalProperties?: boolean
      required?: Array<string>
      properties?: Record<string, { type?: unknown }>
    }
    expect(params.anyOf).toBeUndefined()
    expect(params.additionalProperties).toBe(false)
    expect(params.required?.slice().sort()).toEqual(['query', 'toolNames'])
    // Optional fields become nullable, so a query-only or names-only call matches.
    expect(params.properties?.query?.type).toEqual(['string', 'null'])
    expect(params.properties?.toolNames?.type).toEqual(['array', 'null'])
  })
})

const booleanSchemaInput = {
  type: 'object',
  properties: {},
  required: [],
}
Reflect.set(booleanSchemaInput.properties, 'acceptAnything', true)

const booleanSchemaTool = {
  name: 'accept_anything',
  description: 'Accept any value',
  inputSchema: booleanSchemaInput,
} satisfies Tool

const anyOfOptionalVariantTool: Tool = {
  name: 'store_variant',
  description: 'Store a union variant',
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
