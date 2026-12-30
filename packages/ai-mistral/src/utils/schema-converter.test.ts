import { describe, expect, it } from 'vitest'
import { undoNullWidening } from '@tanstack/ai-utils'
import { makeMistralStructuredOutputCompatibleWithMap } from './schema-converter'

describe('makeMistralStructuredOutputCompatibleWithMap', () => {
  it('widens optional enum and const constraints to admit the omission marker', () => {
    const { schema, nullWideningMap } =
      makeMistralStructuredOutputCompatibleWithMap(
        {
          type: 'object',
          properties: {
            enumValue: { type: 'string', enum: ['canary'] },
            constValue: { type: 'string', const: 'fixed' },
          },
          required: [],
        },
        [],
      )

    expect(schema).toEqual({
      type: 'object',
      properties: {
        enumValue: {
          type: ['string', 'null'],
          enum: ['canary', null],
        },
        constValue: {
          type: ['string', 'null'],
          enum: ['fixed', null],
        },
      },
      required: ['enumValue', 'constValue'],
      additionalProperties: false,
    })
    expect(nullWideningMap).toEqual({
      properties: {
        enumValue: { widened: true },
        constValue: { widened: true },
      },
    })
  })

  it('does not mark original nullable fields as synthesized', () => {
    const { nullWideningMap } = makeMistralStructuredOutputCompatibleWithMap(
      {
        type: 'object',
        properties: {
          value: { type: ['string', 'null'] },
        },
        required: [],
      },
      [],
    )

    expect(nullWideningMap).toBeUndefined()
  })

  it('does not rewrap a node that already accepts null', () => {
    const note = { anyOf: [{ type: 'string' }, { type: 'null' }] }
    const { schema, nullWideningMap } =
      makeMistralStructuredOutputCompatibleWithMap(
        {
          type: 'object',
          properties: { note },
          required: [],
        },
        [],
      )

    expect(schema.properties).toEqual({ note })
    expect(nullWideningMap).toBeUndefined()
  })

  it('adds null to enum and const when type already includes null', () => {
    const { schema, nullWideningMap } =
      makeMistralStructuredOutputCompatibleWithMap(
        {
          type: 'object',
          properties: {
            enumValue: { type: ['string', 'null'], enum: ['canary'] },
            constValue: { type: ['string', 'null'], const: 'fixed' },
            note: { type: ['string', 'null'] },
          },
          required: ['enumValue', 'constValue', 'note'],
        },
        ['enumValue', 'constValue', 'note'],
      )

    expect(schema.properties).toEqual({
      enumValue: {
        type: ['string', 'null'],
        enum: ['canary', null],
      },
      constValue: {
        type: ['string', 'null'],
        enum: ['fixed', null],
      },
      note: { type: ['string', 'null'] },
    })
    expect(nullWideningMap).toBeUndefined()
  })

  it('recurses into objects whose type is a union that includes object', () => {
    const { schema, nullWideningMap } =
      makeMistralStructuredOutputCompatibleWithMap(
        {
          type: 'object',
          properties: {
            nested: {
              type: ['object', 'null'],
              properties: {
                mode: { type: ['string', 'null'], enum: ['canary'] },
              },
              required: ['mode'],
              additionalProperties: false,
            },
          },
          required: ['nested'],
        },
        ['nested'],
      )

    expect(schema.properties).toEqual({
      nested: {
        type: ['object', 'null'],
        properties: {
          mode: {
            type: ['string', 'null'],
            enum: ['canary', null],
          },
        },
        required: ['mode'],
        additionalProperties: false,
      },
    })
    expect(nullWideningMap).toBeUndefined()
  })

  it('preserves boolean schemas while widening optional properties', () => {
    const inputSchema = {
      type: 'object',
      properties: {},
      required: [],
    }
    Reflect.set(inputSchema.properties, 'acceptAnything', true)
    Reflect.set(inputSchema.properties, 'rejectAnything', false)

    const { schema, nullWideningMap } =
      makeMistralStructuredOutputCompatibleWithMap(inputSchema, [])

    expect(schema).toEqual({
      type: 'object',
      properties: {
        acceptAnything: true,
        rejectAnything: { anyOf: [false, { type: 'null' }] },
      },
      required: ['acceptAnything', 'rejectAnything'],
      additionalProperties: false,
    })
    expect(nullWideningMap).toEqual({
      properties: {
        rejectAnything: { widened: true },
      },
    })
  })

  it('keeps tuple items as an array and widens optional tuple slots', () => {
    const { schema, nullWideningMap, strict } =
      makeMistralStructuredOutputCompatibleWithMap(
        {
          type: 'object',
          properties: {
            pair: {
              type: 'array',
              items: [
                {
                  type: 'object',
                  properties: { label: { type: 'string' } },
                  required: [],
                },
                { type: 'string' },
              ],
            },
          },
          required: [],
        },
        [],
      )

    expect(strict).toBe(true)
    expect(Array.isArray(schema.properties.pair.items)).toBe(true)
    expect(schema.properties.pair).toEqual({
      type: ['array', 'null'],
      items: [
        {
          type: 'object',
          properties: { label: { type: ['string', 'null'] } },
          required: ['label'],
          additionalProperties: false,
        },
        { type: 'string' },
      ],
    })
    expect(nullWideningMap).toEqual({
      properties: {
        pair: {
          widened: true,
          items: [{ properties: { label: { widened: true } } }, {}],
        },
      },
    })
  })

  it('falls back from strict mode for branch-dependent compositions', () => {
    const input = {
      type: 'object',
      properties: {
        allOfValue: { allOf: [{ type: 'string' }] },
        oneOfValue: {
          oneOf: [{ type: 'string' }, { type: 'number' }],
        },
        notNullValue: { not: { type: 'null' } },
      },
      required: [],
    }
    const result = makeMistralStructuredOutputCompatibleWithMap(input, [])

    expect(result).toEqual({
      schema: input,
      nullWideningMap: undefined,
      strict: false,
    })
  })

  it('falls back when an anyOf branch needs branch-dependent widening', () => {
    const input = {
      anyOf: [
        {
          type: 'object',
          properties: { optional: { type: 'string' } },
          required: [],
        },
        {
          type: 'object',
          properties: { optional: { type: ['string', 'null'] } },
          required: ['optional'],
        },
      ],
    }

    expect(makeMistralStructuredOutputCompatibleWithMap(input, [])).toEqual({
      schema: input,
      nullWideningMap: undefined,
      strict: false,
    })
  })

  it.each([
    [
      'a list of records',
      {
        type: 'array',
        items: { type: 'object', additionalProperties: { type: 'string' } },
      },
    ],
    ['a list of untyped objects', { type: 'array', items: { type: 'object' } }],
    [
      'an object with fixed and extra keys',
      {
        type: 'object',
        properties: { field: { type: 'string' } },
        required: ['field'],
        additionalProperties: {},
      },
    ],
    [
      'a nullable record',
      {
        anyOf: [
          { type: 'object', additionalProperties: { type: 'string' } },
          { type: 'null' },
        ],
      },
    ],
  ])('falls back instead of closing %s', (_name, value) => {
    const input = {
      type: 'object',
      properties: { value },
      required: ['value'],
      additionalProperties: false,
    }

    expect(
      makeMistralStructuredOutputCompatibleWithMap(input, ['value']),
    ).toEqual({ schema: input, nullWideningMap: undefined, strict: false })
  })

  it('falls back instead of closing a record at the root', () => {
    const input = { type: 'object', additionalProperties: { type: 'number' } }

    expect(makeMistralStructuredOutputCompatibleWithMap(input)).toEqual({
      schema: input,
      nullWideningMap: undefined,
      strict: false,
    })
  })

  it('keeps strict mode for a record field, which it does not close', () => {
    const labels = { type: 'object', additionalProperties: { type: 'string' } }
    const { schema, strict } = makeMistralStructuredOutputCompatibleWithMap(
      { type: 'object', properties: { labels }, required: ['labels'] },
      ['labels'],
    )

    expect(strict).toBe(true)
    expect(schema.properties).toEqual({ labels })
  })
})

describe('own keys named __proto__ and constructor', () => {
  it('keeps them in the null-widening map', () => {
    const schema = JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"}},"required":["constructor"]}',
    )
    const { schema: strict, nullWideningMap } =
      makeMistralStructuredOutputCompatibleWithMap(schema, schema.required)

    expect(Object.hasOwn(strict.properties, '__proto__')).toBe(true)
    expect(Object.hasOwn(nullWideningMap?.properties ?? {}, '__proto__')).toBe(
      true,
    )
    expect(
      JSON.stringify(
        undoNullWidening(
          JSON.parse('{"__proto__":null,"constructor":"kept"}'),
          nullWideningMap,
        ),
      ),
    ).toBe('{"constructor":"kept"}')
  })
})
