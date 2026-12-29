import { undoNullWidening } from '@tanstack/ai-utils'
import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  convertSchemaForStructuredOutput,
  convertSchemaToJsonSchema,
  isStandardJSONSchema,
  isStandardSchema,
  parseWithStandardSchema,
  validateWithStandardSchema,
} from '../src/activities/chat/tools/schema-converter'
import type { JSONSchema } from '../src/types'

describe('convertSchemaToJsonSchema', () => {
  it('should return undefined for undefined schema', () => {
    const result = convertSchemaToJsonSchema(undefined)
    expect(result).toBeUndefined()
  })

  it('should convert a simple string schema', () => {
    const schema = z.string()
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('string')
  })

  it('converts the output view when io is output', () => {
    const schema = z.object({
      n: z.string().transform(Number).pipe(z.number()),
    })

    expect(convertSchemaToJsonSchema(schema)?.properties?.n).toEqual({
      type: 'string',
    })
    expect(
      convertSchemaToJsonSchema(schema, { io: 'output' })?.properties?.n,
    ).toEqual({ type: 'number' })
  })

  it('should convert a simple number schema', () => {
    const schema = z.number()
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('number')
  })

  it('should convert a simple boolean schema', () => {
    const schema = z.boolean()
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('boolean')
  })

  it('should convert an object schema with properties', () => {
    const schema = z.object({
      name: z.string(),
      age: z.number(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('object')
    expect(result?.properties).toBeDefined()
    expect(result?.properties?.['name']?.type).toBe('string')
    expect(result?.properties?.['age']?.type).toBe('number')
    expect(result?.required).toContain('name')
    expect(result?.required).toContain('age')
  })

  it('should handle optional fields', () => {
    const schema = z.object({
      name: z.string(),
      age: z.number().optional(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('object')
    expect(result?.required).toContain('name')
    expect(result?.required).not.toContain('age')
  })

  it('should handle enum types', () => {
    const schema = z.object({
      unit: z.enum(['celsius', 'fahrenheit']),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['unit']?.enum).toEqual([
      'celsius',
      'fahrenheit',
    ])
    expect(result?.required).toContain('unit')
  })

  it('should handle optional enum types', () => {
    const schema = z.object({
      unit: z.enum(['celsius', 'fahrenheit']).optional(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['unit']?.enum).toEqual([
      'celsius',
      'fahrenheit',
    ])
    expect(result?.required).not.toContain('unit')
  })

  it('lists null in the enum of an optional enum made nullable for structured output', () => {
    const schema = z.object({
      unit: z.enum(['celsius', 'fahrenheit']).optional(),
    })
    const result = convertSchemaToJsonSchema(schema, {
      forStructuredOutput: true,
    })

    // Anthropic refuses `type: ['string', 'null']` when the enum leaves out null.
    expect(result?.properties?.['unit']).toMatchObject({
      type: ['string', 'null'],
      enum: ['celsius', 'fahrenheit', null],
    })
    expect(result?.required).toContain('unit')
  })

  it('gives an optional union a null branch for structured output', () => {
    const schema = z.object({
      value: z.union([z.string(), z.number()]).optional(),
      nullish: z.union([z.string(), z.number()]).nullish(),
      nullableBranch: z.union([z.string(), z.number().nullable()]).optional(),
      constrained: z.union([z.string().min(1), z.number()]).optional(),
      constrainedNullish: z.union([z.string().min(1), z.number()]).nullish(),
      constrainedNullableBranch: z
        .union([z.string().min(1), z.number().nullable()])
        .optional(),
    })
    const result = convertSchemaToJsonSchema(schema, {
      forStructuredOutput: true,
    })

    // Zod 4.6.7+ emits bare primitive unions as type arrays.
    expect(result?.properties?.['value']).toEqual({
      type: ['string', 'number', 'null'],
    })
    // Unions that already allow null get no second null entry.
    expect(result?.properties?.['nullish']).toEqual({
      type: ['string', 'number', 'null'],
    })
    expect(result?.properties?.['nullableBranch']).toEqual({
      type: ['string', 'number', 'null'],
    })
    // Constrained unions still emit anyOf and get a single null branch.
    expect(result?.properties?.['constrained']).toEqual({
      anyOf: [
        { type: 'string', minLength: 1 },
        { type: 'number' },
        { type: 'null' },
      ],
    })
    expect(
      result?.properties?.['constrainedNullish']?.anyOf?.filter(
        (variant) => variant.type === 'null',
      ),
    ).toHaveLength(1)
    expect(
      result?.properties?.['constrainedNullableBranch']?.anyOf,
    ).toHaveLength(2)
    expect(result?.required).toEqual([
      'value',
      'nullish',
      'nullableBranch',
      'constrained',
      'constrainedNullish',
      'constrainedNullableBranch',
    ])
  })

  it('keeps a real null that an optional field already accepts', () => {
    const result = convertSchemaToJsonSchema(
      {
        type: 'object',
        properties: {
          anything: { anyOf: [{ type: 'string' }, {}] },
          choice: { $ref: '#/$defs/Choice' },
        },
        $defs: { Choice: { enum: ['a', null] } },
      },
      { forStructuredOutput: true },
    )

    // `{}` and the referenced enum accept null, so no null is added.
    expect(result?.properties?.['anything']).toEqual({
      anyOf: [{ type: 'string' }, {}],
    })
    expect(result?.properties?.['choice']).toEqual({
      $ref: '#/$defs/Choice',
    })
  })

  it('reads a definition as nullable through a later definition', () => {
    const result = convertSchemaToJsonSchema(
      {
        type: 'object',
        properties: {
          a: { anyOf: [{ $ref: '#/$defs/A' }, { type: 'boolean' }] },
        },
        $defs: {
          A: { anyOf: [{ $ref: '#/$defs/B' }, { type: 'number' }] },
          B: { type: ['string', 'null'] },
        },
      },
      { forStructuredOutput: true },
    )

    expect(result?.properties?.['a']?.anyOf).toHaveLength(2)
  })

  it('lists null once in the type of a nullable field with an enum', () => {
    const result = convertSchemaToJsonSchema(
      {
        type: 'object',
        properties: { tag: { type: ['string', 'null'], enum: ['x'] } },
      },
      { forStructuredOutput: true },
    )

    expect(result?.properties?.['tag']).toEqual({
      type: ['string', 'null'],
      enum: ['x', null],
    })
  })

  it('adds null to an optional enum or const without a type', () => {
    const result = convertSchemaToJsonSchema(
      {
        type: 'object',
        properties: { size: { enum: ['s', 1] }, mode: { const: 'on' } },
      },
      { forStructuredOutput: true },
    )

    expect(result?.properties?.['size']).toEqual({ enum: ['s', 1, null] })
    expect(result?.properties?.['mode']).toEqual({ enum: ['on', null] })
  })

  it('adds null to the type of an optional field that also has anyOf', () => {
    const result = convertSchemaToJsonSchema(
      {
        type: 'object',
        properties: {
          code: {
            type: 'string',
            anyOf: [{ minLength: 3 }, { pattern: '^x' }],
          },
        },
      },
      { forStructuredOutput: true },
    )

    expect(result?.properties?.['code']).toEqual({
      type: ['string', 'null'],
      anyOf: [{ minLength: 3 }, { pattern: '^x' }],
    })
  })

  it('lets an optional literal be null for structured output', () => {
    const schema = z.object({ confirmed: z.literal('yes').optional() })
    const result = convertSchemaToJsonSchema(schema, {
      forStructuredOutput: true,
    })

    // A `const` alone would let strict decoding send only "yes".
    expect(result?.properties?.['confirmed']).toEqual({
      type: ['string', 'null'],
      enum: ['yes', null],
    })
  })

  describe('an optional union the adapter rebuilds per variant', () => {
    const circle = z.object({
      kind: z.literal('circle'),
      radius: z.number().optional(),
    })
    const square = z.object({ kind: z.literal('square'), side: z.number() })
    const closed = z.union([
      z.strictObject({ kind: z.literal('circle') }),
      z.strictObject({ kind: z.literal('square') }),
    ])

    // A null branch would hide the discriminator from the adapter. It adds the
    // null itself to a field that is not required.
    it.each([
      ['z.discriminatedUnion', z.discriminatedUnion('kind', [circle, square])],
      ['z.union', z.union([circle, square])],
    ])('is sent untouched and not required: %s', (_, shape) => {
      const { jsonSchema, nullWideningMap } = convertSchemaForStructuredOutput(
        z.object({ id: z.string(), shape: shape.optional() }),
      )

      expect(jsonSchema?.required).toEqual(['id'])
      expect(jsonSchema?.properties?.['shape']).toEqual(
        convertSchemaToJsonSchema(shape),
      )
      expect(nullWideningMap).toEqual({
        properties: { shape: { widened: true } },
      })
    })

    it('gets a null branch when its variants are strict already', () => {
      const result = convertSchemaToJsonSchema(
        z.object({ shape: closed.optional() }),
        { forStructuredOutput: true },
      )

      expect(result?.required).toEqual(['shape'])
      expect(result?.properties?.['shape']?.anyOf).toHaveLength(3)
      expect(result?.properties?.['shape']?.anyOf?.[2]).toEqual({
        type: 'null',
      })
    })
  })

  describe('the nulls inside a definition', () => {
    const person: JSONSchema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        contact: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        next: { $ref: '#/$defs/Person' },
      },
      required: ['name'],
    }
    const convert = (field: JSONSchema) =>
      convertSchemaForStructuredOutput({
        type: 'object',
        properties: { field },
        required: ['field'],
        $defs: { Person: person },
      })
    const ref: JSONSchema = { $ref: '#/$defs/Person' }
    const nullable: JSONSchema = { anyOf: [ref, { type: 'null' }] }
    const sent = {
      name: 'a',
      contact: null,
      next: { name: 'b', contact: null, next: null },
    }
    const expected = { name: 'a', next: { name: 'b' } }

    it.each<[string, JSONSchema, unknown, unknown]>([
      ['a $ref', ref, sent, expected],
      ['a nullable $ref', nullable, sent, expected],
      [
        'an array of nullable $refs',
        { type: 'array', items: nullable },
        [sent, null],
        [expected, null],
      ],
    ])('are dropped through %s', (_, field, value, result) => {
      const { nullWideningMap } = convert(field)
      expect(undoNullWidening({ field: value }, nullWideningMap)).toEqual({
        field: result,
      })
    })

    it('are dropped at every level of a recursive root', () => {
      const { nullWideningMap } = convertSchemaForStructuredOutput({
        ...person,
        properties: { ...person.properties, next: { $ref: '#' } },
      })
      expect(undoNullWidening(sent, nullWideningMap)).toEqual(expected)
    })

    // zod lists such a definition before the one it points to.
    describe('are dropped through a definition that points to another', () => {
      const owner = z
        .object({
          name: z.string(),
          nick: z.string().optional(),
          contact: z.union([z.string(), z.number()]).optional(),
        })
        .meta({ id: 'AliasOwner' })

      it.each([
        ['a renamed schema', owner.meta({ id: 'AliasRenamed' })],
        ['a nullable schema', owner.nullable().meta({ id: 'AliasNullable' })],
        ['a lazy schema', z.lazy(() => owner).meta({ id: 'AliasLazy' })],
        [
          'two names in a row',
          owner
            .meta({ id: 'AliasInner' })
            .nullable()
            .meta({ id: 'AliasOuter' }),
        ],
      ])('%s', (_, alias) => {
        const schema = z.object({
          one: alias,
          maybe: alias.optional(),
          list: z.array(alias),
        })
        const { jsonSchema, nullWideningMap } =
          convertSchemaForStructuredOutput(schema)
        const value = { name: 'a', nick: null, contact: null }
        const undone = undoNullWidening(
          { one: value, maybe: value, list: [value] },
          nullWideningMap,
        )

        const clean = { name: 'a' }
        expect(undone).toEqual({
          one: clean,
          maybe: clean,
          list: [clean],
        })
        expect(schema.safeParse(undone).success).toBe(true)
        expect(
          jsonSchema?.definitions?.['AliasOwner']?.properties?.['contact']
            ?.type,
        ).toEqual(['string', 'number', 'null'])
      })

      it('in a named tuple', () => {
        const schema = z.object({
          pair: z.tuple([owner, z.string(), owner]).meta({ id: 'AliasPair' }),
        })
        const { nullWideningMap } = convertSchemaForStructuredOutput(schema)
        const value = { name: 'a', nick: null, contact: null }
        const undone = undoNullWidening(
          { pair: [value, 'x', value] },
          nullWideningMap,
        )

        expect(undone).toEqual({ pair: [{ name: 'a' }, 'x', { name: 'a' }] })
        expect(schema.safeParse(undone).success).toBe(true)
      })

      it('does not loop when definitions only point to each other', () => {
        const { jsonSchema } = convertSchemaForStructuredOutput({
          type: 'object',
          properties: { a: { $ref: '#/$defs/A' } },
          $defs: { A: { $ref: '#/$defs/B' }, B: { $ref: '#/$defs/A' } },
        })
        expect(jsonSchema?.properties?.['a']?.anyOf).toHaveLength(2)
      })
    })

    // The undo can't tell which shape a value took, so a null would stay.
    it.each<[string, JSONSchema]>([
      ['a union', { anyOf: [ref, { type: 'object' }] }],
      ['a record', { type: 'object', additionalProperties: ref }],
      ['an escaped name', { $ref: '#/$defs/Per~1son' }],
      [
        'properties next to a nullable $ref',
        { ...nullable, properties: { details: ref } },
      ],
    ])('are not offered to a union reached through %s', (_, field) => {
      const { jsonSchema } = convert(field)
      const converted = jsonSchema?.$defs?.['Person']
      expect(converted?.properties?.['contact']).toEqual(
        person.properties?.['contact'],
      )
      expect(converted?.required).toEqual(['name', 'contact', 'next'])
    })
  })

  it('does not change the schema it converts', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: {
        box: { type: 'object', properties: { size: { type: 'number' } } },
        ref: { $ref: '#/$defs/Box' },
      },
      $defs: {
        Box: { type: 'object', properties: { size: { type: 'number' } } },
      },
    }
    const before = structuredClone(schema)
    convertSchemaToJsonSchema(schema, { forStructuredOutput: true })
    expect(schema).toEqual(before)
  })

  it('checks unions that point to each other in a short time', () => {
    const names = Array.from({ length: 30 }, (_, index) => `U${index}`)
    const all = { anyOf: names.map((name) => ({ $ref: `#/$defs/${name}` })) }
    const result = convertSchemaToJsonSchema(
      {
        type: 'object',
        properties: { value: { $ref: '#/$defs/U0' } },
        $defs: Object.fromEntries(names.map((name) => [name, all])),
      },
      { forStructuredOutput: true },
    )
    expect(result?.properties?.['value']?.anyOf).toHaveLength(2)
  })

  it.each<[string, JSONSchema, JSONSchema]>([
    [
      'type, enum and anyOf together',
      { type: 'string', enum: ['a', 'b'], anyOf: [{ enum: ['a'] }] },
      {
        type: ['string', 'null'],
        enum: ['a', 'b', null],
        anyOf: [{ enum: ['a'] }, { type: 'null' }],
      },
    ],
    [
      'enum and anyOf without a type',
      { enum: ['a', 'b'], anyOf: [{ type: 'string' }] },
      {
        enum: ['a', 'b', null],
        anyOf: [{ type: 'string' }, { type: 'null' }],
      },
    ],
    [
      'const next to a wider enum',
      { const: 'a', enum: ['a', 'b'] },
      { enum: ['a', null] },
    ],
    [
      'allOf (a zod intersection)',
      { allOf: [{ type: 'object' }, { required: ['a'], type: 'object' }] },
      {
        anyOf: [
          { allOf: [{ type: 'object' }, { required: ['a'], type: 'object' }] },
          { type: 'null' },
        ],
      },
    ],
    [
      'not (z.never())',
      { not: {} },
      { anyOf: [{ not: {} }, { type: 'null' }] },
    ],
    [
      'a definition that excludes null with not',
      { $ref: '#/$defs/NotNull' },
      { anyOf: [{ $ref: '#/$defs/NotNull' }, { type: 'null' }] },
    ],
    [
      'a definition where null matches two oneOf branches',
      { $ref: '#/$defs/TwoNulls' },
      { anyOf: [{ $ref: '#/$defs/TwoNulls' }, { type: 'null' }] },
    ],
    [
      'a definition that excludes null with if/then',
      { $ref: '#/$defs/IfThen' },
      { anyOf: [{ $ref: '#/$defs/IfThen' }, { type: 'null' }] },
    ],
    [
      'a definition that excludes null with if/else',
      { $ref: '#/$defs/IfElse' },
      { anyOf: [{ $ref: '#/$defs/IfElse' }, { type: 'null' }] },
    ],
    [
      'a condition that null passes',
      { type: 'string', if: { minLength: 3 }, then: { pattern: '^x' } },
      {
        type: ['string', 'null'],
        if: { minLength: 3 },
        then: { pattern: '^x' },
      },
    ],
    [
      'a definition that points back to itself',
      { $ref: '#/$defs/Loop' },
      { anyOf: [{ $ref: '#/$defs/Loop' }, { type: 'null' }] },
    ],
  ])('lets an optional field be null: %s', (_, field, expected) => {
    const result = convertSchemaToJsonSchema(
      {
        type: 'object',
        properties: { field },
        $defs: {
          NotNull: { not: { type: 'null' } },
          TwoNulls: { oneOf: [{ enum: ['a', null] }, { enum: ['b', null] }] },
          IfThen: { if: { type: 'null' }, then: { not: {} } },
          IfElse: { if: { type: 'string' }, else: { type: 'number' } },
          Loop: { anyOf: [{ $ref: '#/$defs/Loop' }, { type: 'string' }] },
        },
      },
      { forStructuredOutput: true },
    )

    expect(result?.properties?.['field']).toEqual(expected)
  })

  it.each<[string, Record<string, unknown>, boolean]>([
    [
      'false if',
      { if: false, then: { type: 'string' }, else: { type: 'null' } },
      true,
    ],
    ['false then', { if: { type: 'null' }, then: false }, false],
    ['false else', { if: { type: 'string' }, else: false }, false],
    ['true then', { if: true, then: true, else: false }, true],
  ])('preserves only genuine nulls with a %s schema', (_, field, nullable) => {
    const { jsonSchema, nullWideningMap } = convertSchemaForStructuredOutput({
      type: 'object',
      properties: { field },
    })

    expect(jsonSchema?.properties?.['field']).toEqual(
      nullable ? field : { anyOf: [field, { type: 'null' }] },
    )
    expect(undoNullWidening({ field: null }, nullWideningMap)).toStrictEqual(
      nullable ? { field: null } : {},
    )
  })

  it('should handle descriptions', () => {
    const schema = z.object({
      location: z.string().describe('City name'),
      unit: z
        .enum(['celsius', 'fahrenheit'])
        .optional()
        .describe('Temperature unit'),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['location']?.description).toBe('City name')
    expect(result?.properties?.['unit']?.description).toBe('Temperature unit')
  })

  it('should handle nested objects', () => {
    const schema = z.object({
      address: z.object({
        street: z.string(),
        city: z.string(),
      }),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('object')
    expect(result?.properties?.['address']?.type).toBe('object')
    expect(result?.properties?.['address']?.properties?.['street']?.type).toBe(
      'string',
    )
    expect(result?.properties?.['address']?.properties?.['city']?.type).toBe(
      'string',
    )
  })

  it('should handle empty object schema', () => {
    const schema = z.object({})
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('object')
    expect(result?.properties).toBeDefined()
    expect(Array.isArray(result?.required)).toBe(true)
    expect(result?.required).toHaveLength(0)
  })

  it('should ensure type: "object" is set for object schemas', () => {
    const schema = z.object({
      name: z.string(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result?.type).toBe('object')
  })

  it('should ensure properties exists for object types', () => {
    const schema = z.object({
      name: z.string(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result?.properties).toBeDefined()
    expect(typeof result?.properties).toBe('object')
  })

  it('should ensure required array exists for object types', () => {
    const schema = z.object({
      name: z.string(),
      age: z.number().optional(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(Array.isArray(result?.required)).toBe(true)
    expect(result?.required).toContain('name')
    expect(result?.required).not.toContain('age')
  })

  it('should remove $schema property', () => {
    const schema = z.object({
      name: z.string(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect('$schema' in (result || {})).toBe(false)
  })

  it('should handle arrays', () => {
    const schema = z.object({
      items: z.array(z.string()),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['items']?.type).toBe('array')
    const itemsSchema = result?.properties?.['items']?.['items']
    expect(!Array.isArray(itemsSchema) && itemsSchema?.type).toBe('string')
  })

  it('should handle array of objects', () => {
    const schema = z.object({
      users: z.array(
        z.object({
          name: z.string(),
          age: z.number(),
        }),
      ),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['users']?.type).toBe('array')
    const usersItems = result?.properties?.['users']?.['items']
    if (!Array.isArray(usersItems)) {
      expect(usersItems?.type).toBe('object')
      expect(usersItems?.properties?.['name']?.type).toBe('string')
      expect(usersItems?.properties?.['age']?.type).toBe('number')
    }
  })

  it('should handle union types', () => {
    const schema = z.object({
      value: z.union([z.string(), z.number()]),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['value']).toBeDefined()
    // Union types may be represented differently by zod-to-json-schema
    expect(result?.properties?.['value']).toBeDefined()
  })

  it('should handle default values', () => {
    const schema = z.object({
      count: z.number().default(0),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    // Default values may be included in the schema
    expect(result?.properties?.['count']).toBeDefined()
  })

  it('should handle complex nested schema', () => {
    const schema = z.object({
      user: z.object({
        name: z.string().describe('User name'),
        age: z.number().optional(),
        preferences: z.object({
          theme: z.enum(['light', 'dark']).default('light'),
          notifications: z.boolean().default(true),
        }),
      }),
      tags: z.array(z.string()),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.type).toBe('object')
    expect(result?.properties?.['user']?.type).toBe('object')
    expect(result?.properties?.['user']?.properties?.['name']?.type).toBe(
      'string',
    )
    expect(
      result?.properties?.['user']?.properties?.['name']?.description,
    ).toBe('User name')
    expect(
      result?.properties?.['user']?.properties?.['preferences']?.type,
    ).toBe('object')
    expect(result?.properties?.['tags']?.type).toBe('array')
  })

  it('should handle nullable fields', () => {
    const schema = z.object({
      value: z.string().nullable(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['value']).toBeDefined()
  })

  it('should handle date schema', () => {
    // Note: Date schemas may not be directly supported in JSON Schema
    // This test verifies the function doesn't crash
    const schema = z.object({
      createdAt: z.string().datetime(), // Use datetime string instead
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['createdAt']).toBeDefined()
  })

  it('should handle string with constraints', () => {
    const schema = z.object({
      email: z.string().email(),
      minLength: z.string().min(5),
      maxLength: z.string().max(10),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['email']?.type).toBe('string')
    expect(result?.properties?.['minLength']?.type).toBe('string')
    expect(result?.properties?.['maxLength']?.type).toBe('string')
  })

  it('should handle number with constraints', () => {
    const schema = z.object({
      min: z.number().min(0),
      max: z.number().max(100),
      int: z.number().int(),
    })
    const result = convertSchemaToJsonSchema(schema)

    expect(result).toBeDefined()
    expect(result?.properties?.['min']?.type).toBe('number')
    expect(result?.properties?.['max']?.type).toBe('number')
    // z.number().int() returns type "integer" in JSON Schema
    expect(result?.properties?.['int']?.type).toBe('integer')
  })

  describe('JSONSchema passthrough', () => {
    it('should pass through a simple JSONSchema object unchanged', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'number' },
        },
        required: ['name'],
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema) // Same reference
      expect(result).toEqual(jsonSchema)
    })

    it('should pass through JSONSchema with nested objects', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          user: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              email: { type: 'string', format: 'email' },
            },
            required: ['name', 'email'],
          },
        },
        required: ['user'],
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
    })

    it('should pass through JSONSchema with arrays', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          tags: {
            type: 'array',
            items: { type: 'string' },
          },
          users: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'number' },
                name: { type: 'string' },
              },
            },
          },
        },
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
    })

    it('should pass through JSONSchema with enum', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['pending', 'active', 'completed'],
          },
          priority: {
            type: 'number',
            enum: [1, 2, 3],
          },
        },
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
    })

    it('should pass through JSONSchema with descriptions', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        description: 'A weather request',
        properties: {
          location: {
            type: 'string',
            description: 'The city or location to get weather for',
          },
          unit: {
            type: 'string',
            enum: ['celsius', 'fahrenheit'],
            description: 'Temperature unit',
          },
        },
        required: ['location'],
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
      expect(result?.description).toBe('A weather request')
      expect(result?.properties?.['location']?.description).toBe(
        'The city or location to get weather for',
      )
    })

    it('should pass through JSONSchema with $ref and $defs', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        $defs: {
          Address: {
            type: 'object',
            properties: {
              street: { type: 'string' },
              city: { type: 'string' },
            },
          },
        },
        properties: {
          homeAddress: { $ref: '#/$defs/Address' },
          workAddress: { $ref: '#/$defs/Address' },
        },
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
    })

    it('should pass through JSONSchema with allOf/anyOf/oneOf', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          value: {
            oneOf: [{ type: 'string' }, { type: 'number' }],
          },
          config: {
            allOf: [
              { type: 'object', properties: { name: { type: 'string' } } },
              { type: 'object', properties: { value: { type: 'number' } } },
            ],
          },
        },
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
    })

    it('should pass through JSONSchema with validation constraints', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          age: {
            type: 'number',
            minimum: 0,
            maximum: 150,
          },
          email: {
            type: 'string',
            format: 'email',
            minLength: 5,
            maxLength: 100,
          },
          tags: {
            type: 'array',
            minItems: 1,
            maxItems: 10,
            uniqueItems: true,
          },
        },
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
      expect(result?.properties?.['age']?.minimum).toBe(0)
      expect(result?.properties?.['age']?.maximum).toBe(150)
      expect(result?.properties?.['email']?.format).toBe('email')
      expect(result?.properties?.['tags']?.uniqueItems).toBe(true)
    })

    it('should pass through empty JSONSchema object', () => {
      const jsonSchema: JSONSchema = {}
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
    })

    it('should pass through JSONSchema with only type', () => {
      const jsonSchema: JSONSchema = { type: 'string' }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
    })

    it('should pass through JSONSchema with additionalProperties', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          name: { type: 'string' },
        },
        additionalProperties: false,
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
      expect(result?.additionalProperties).toBe(false)
    })

    it('should pass through JSONSchema with pattern', () => {
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: {
          phone: {
            type: 'string',
            pattern: '^\\+?[1-9]\\d{1,14}$',
          },
        },
      }
      const result = convertSchemaToJsonSchema(jsonSchema)

      expect(result).toBe(jsonSchema)
      expect(result?.properties?.['phone']?.pattern).toBe(
        '^\\+?[1-9]\\d{1,14}$',
      )
    })

    it('should distinguish between Zod schemas and plain objects', () => {
      // Zod schema should be converted
      const zodSchema = z.object({ name: z.string() })
      const zodResult = convertSchemaToJsonSchema(zodSchema)

      // JSONSchema should pass through
      const jsonSchema: JSONSchema = {
        type: 'object',
        properties: { name: { type: 'string' } },
      }
      const jsonResult = convertSchemaToJsonSchema(jsonSchema)

      // Both should produce similar output structure
      expect(zodResult?.type).toBe('object')
      expect(jsonResult?.type).toBe('object')
      expect(zodResult?.properties?.['name']?.type).toBe('string')
      expect(jsonResult?.properties?.['name']?.type).toBe('string')

      // But JSONSchema should be the same reference
      expect(jsonResult).toBe(jsonSchema)
      // Zod result should be a new object
      expect(zodResult).not.toBe(zodSchema)
    })
  })

  // Regression guard for #276: ArkType `type()` returns a *callable function*
  // (with `~standard` attached as a property), not a plain object. The
  // detection guards previously required `typeof schema === 'object'`, so
  // ArkType schemas matched neither branch and fell through the JSONSchema
  // pass-through, returning the raw validator function instead of a converted
  // JSON Schema object.
  describe('ArkType (callable Standard JSON Schema)', () => {
    it('returns a JSON Schema object, not the validator function', () => {
      const schema = type({ foo: 'boolean' })
      const result = convertSchemaToJsonSchema(schema)

      expect(typeof result).toBe('object')
      expect(result?.type).toBe('object')
      expect(result?.properties?.['foo']?.type).toBe('boolean')
      expect(result?.required).toContain('foo')
    })

    it('drops the $schema key', () => {
      const schema = type({ foo: 'boolean' })
      const result = convertSchemaToJsonSchema(schema)

      expect('$schema' in (result || {})).toBe(false)
    })

    it('handles optional fields', () => {
      const schema = type({
        name: 'string',
        'age?': 'number',
      })
      const result = convertSchemaToJsonSchema(schema)

      expect(result?.type).toBe('object')
      expect(result?.required).toContain('name')
      expect(result?.required).not.toContain('age')
    })

    it('applies structured-output transformation', () => {
      const schema = type({
        name: 'string',
        'age?': 'number',
      })
      const result = convertSchemaToJsonSchema(schema, {
        forStructuredOutput: true,
      })

      expect(result?.additionalProperties).toBe(false)
      // All properties required for structured output
      expect(result?.required).toContain('name')
      expect(result?.required).toContain('age')
    })
  })

  describe('Standard Schema validator without jsonSchema converter', () => {
    // Regression guard for #562: widening `SchemaInput` to also accept
    // `StandardSchemaV1<any, any>` means a validator-only schema (no
    // `~standard.jsonSchema`) now type-checks. Without the runtime guard
    // this would fall through and ship `{ '~standard': … }` to the LLM —
    // throw a clear, actionable error instead.
    it('should throw an actionable error pointing at the missing converter', () => {
      const validatorOnlySchema = {
        '~standard': {
          version: 1 as const,
          vendor: 'fake',
          validate: (value: unknown) => ({ value }),
          types: undefined,
        },
      }

      expect(() => convertSchemaToJsonSchema(validatorOnlySchema)).toThrow(
        /does not expose a JSON Schema converter/i,
      )
    })
  })
})

describe('isStandardJSONSchema', () => {
  it('should return true for Zod v4 schemas (which implement StandardJSONSchemaV1)', () => {
    const schema = z.object({ name: z.string() })
    expect(isStandardJSONSchema(schema)).toBe(true)
  })

  it('should return true for ArkType schemas (callable Standard JSON Schema)', () => {
    const schema = type({ foo: 'boolean' })
    expect(isStandardJSONSchema(schema)).toBe(true)
  })

  it('should return false for plain objects', () => {
    const plainObject = { type: 'object', properties: {} }
    expect(isStandardJSONSchema(plainObject)).toBe(false)
  })

  it('should return false for plain (non-schema) functions', () => {
    expect(isStandardJSONSchema(() => {})).toBe(false)
  })

  it('should return false for null', () => {
    expect(isStandardJSONSchema(null)).toBe(false)
  })

  it('should return false for undefined', () => {
    expect(isStandardJSONSchema(undefined)).toBe(false)
  })

  it('should return false for primitive values', () => {
    expect(isStandardJSONSchema('string')).toBe(false)
    expect(isStandardJSONSchema(123)).toBe(false)
    expect(isStandardJSONSchema(true)).toBe(false)
  })
})

describe('isStandardSchema', () => {
  it('should return true for Zod v4 schemas (which implement StandardSchemaV1)', () => {
    const schema = z.object({ name: z.string() })
    expect(isStandardSchema(schema)).toBe(true)
  })

  it('should return true for ArkType schemas (callable validators)', () => {
    const schema = type({ foo: 'boolean' })
    expect(isStandardSchema(schema)).toBe(true)
  })

  it('should return false for plain objects', () => {
    const plainObject = { type: 'object', properties: {} }
    expect(isStandardSchema(plainObject)).toBe(false)
  })

  it('should return false for plain (non-schema) functions', () => {
    expect(isStandardSchema(() => {})).toBe(false)
  })

  it('should return false for null', () => {
    expect(isStandardSchema(null)).toBe(false)
  })

  it('should return false for undefined', () => {
    expect(isStandardSchema(undefined)).toBe(false)
  })
})

describe('parseWithStandardSchema', () => {
  it('should parse valid data with Zod schema', () => {
    const schema = z.object({
      name: z.string(),
      age: z.number(),
    })

    const result = parseWithStandardSchema<{ name: string; age: number }>(
      schema,
      { name: 'John', age: 30 },
    )

    expect(result).toEqual({ name: 'John', age: 30 })
  })

  it('should throw for invalid data with Zod schema', () => {
    const schema = z.object({
      name: z.string(),
      age: z.number(),
    })

    expect(() =>
      parseWithStandardSchema(schema, { name: 'John', age: 'not a number' }),
    ).toThrow()
  })

  // #276: ArkType validators are callable functions; the `isStandardSchema`
  // guard used by tool input/output validation must recognize them so data is
  // actually validated instead of silently passed through.
  it('should parse and throw with ArkType schema', () => {
    const schema = type({ name: 'string', age: 'number' })

    expect(
      parseWithStandardSchema<{ name: string; age: number }>(schema, {
        name: 'John',
        age: 30,
      }),
    ).toEqual({ name: 'John', age: 30 })

    expect(() =>
      parseWithStandardSchema(schema, { name: 'John', age: 'not a number' }),
    ).toThrow()
  })

  it('should pass through data unchanged for non-StandardSchema inputs', () => {
    const plainObject = { type: 'object' }
    const data = { name: 'John', age: 30 }

    const result = parseWithStandardSchema(plainObject, data)
    expect(result).toEqual(data)
  })
})

describe('validateWithStandardSchema', () => {
  it('should return success for valid data with Zod schema', async () => {
    const schema = z.object({
      name: z.string(),
      age: z.number(),
    })

    const result = await validateWithStandardSchema<{
      name: string
      age: number
    }>(schema, { name: 'John', age: 30 })

    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data).toEqual({ name: 'John', age: 30 })
    }
  })

  it('should return failure with issues for invalid data with Zod schema', async () => {
    const schema = z.object({
      name: z.string(),
      age: z.number(),
    })

    const result = await validateWithStandardSchema(schema, {
      name: 'John',
      age: 'not a number',
    })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.issues).toBeDefined()
      expect(result.issues.length).toBeGreaterThan(0)
    }
  })

  // #276: ArkType validators are callable functions — verify they are
  // recognized and produce issues on failure rather than passing through.
  it('should validate ArkType schema (success and failure)', async () => {
    const schema = type({ name: 'string', age: 'number' })

    const ok = await validateWithStandardSchema(schema, {
      name: 'John',
      age: 30,
    })
    expect(ok.success).toBe(true)

    const bad = await validateWithStandardSchema(schema, {
      name: 'John',
      age: 'not a number',
    })
    expect(bad.success).toBe(false)
    if (!bad.success) {
      expect(bad.issues.length).toBeGreaterThan(0)
    }
  })

  it('should return success for non-StandardSchema inputs (pass through)', async () => {
    const plainObject = { type: 'object' }
    const data = { name: 'John', age: 30 }

    const result = await validateWithStandardSchema(plainObject, data)

    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data).toEqual(data)
    }
  })
})
