import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { convertSchemaToJsonSchema } from '@tanstack/ai'
import { undoNullWidening } from '@tanstack/ai-utils'
import {
  isStrictModeCompatible,
  makeStructuredOutputCompatible,
  makeStructuredOutputCompatibleWithMap,
  stripUnsupportedFormats,
} from '../src/utils/schema-converter'

describe('makeStructuredOutputCompatible', () => {
  it('should add additionalProperties: false to object schemas', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
      required: ['name'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['name'])
    expect(result.additionalProperties).toBe(false)
  })

  it('should make all properties required', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'number' },
      },
      required: ['name'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['name'])
    expect(result.required).toEqual(['name', 'age'])
  })

  it('should make optional fields nullable', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        nickname: { type: 'string' },
      },
      required: ['name'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['name'])
    expect(result.properties.name.type).toBe('string')
    expect(result.properties.nickname.type).toEqual(['string', 'null'])
  })

  it('widens optional enum and const constraints to accept null', () => {
    const schema = {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['canary'] },
        status: { type: 'string', const: 'ready' },
      },
      required: [],
    }

    const { schema: result, nullWideningMap } =
      makeStructuredOutputCompatibleWithMap(schema, schema.required)

    expect(result.properties.mode).toEqual({
      type: ['string', 'null'],
      enum: ['canary', null],
    })
    expect(result.properties.status).toEqual({
      type: ['string', 'null'],
      enum: ['ready', null],
    })
    expect(nullWideningMap).toEqual({
      properties: {
        mode: { widened: true },
        status: { widened: true },
      },
    })
  })

  it('records only nullability introduced by strict conversion', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        nickname: { type: 'string' },
        note: { type: ['string', 'null'] },
      },
      required: ['name', 'note'],
    }

    const { nullWideningMap } = makeStructuredOutputCompatibleWithMap(
      schema,
      schema.required,
    )

    expect(nullWideningMap).toEqual({
      properties: { nickname: { widened: true } },
    })
  })

  it('records null widening through nested objects and array items', () => {
    const schema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          properties: {
            nickname: { type: 'string' },
            entries: {
              type: 'array',
              items: {
                type: 'object',
                properties: { label: { type: 'string' } },
                required: [],
              },
            },
          },
          required: ['entries'],
        },
      },
      required: ['profile'],
    }

    const { nullWideningMap } = makeStructuredOutputCompatibleWithMap(
      schema,
      schema.required,
    )

    expect(nullWideningMap).toEqual({
      properties: {
        profile: {
          properties: {
            nickname: { widened: true },
            entries: {
              items: {
                properties: { label: { widened: true } },
              },
            },
          },
        },
      },
    })
  })

  it('should handle anyOf (union types) by transforming each variant', () => {
    const schema = {
      type: 'object',
      properties: {
        u: {
          anyOf: [
            {
              type: 'object',
              properties: { a: { type: 'string' } },
              required: ['a'],
            },
            {
              type: 'object',
              properties: { b: { type: 'number' } },
              required: ['b'],
            },
          ],
        },
      },
      required: ['u'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['u'])

    // Each variant in anyOf should have additionalProperties: false
    expect(result.properties.u.anyOf[0].additionalProperties).toBe(false)
    expect(result.properties.u.anyOf[1].additionalProperties).toBe(false)

    // Verify complete structure
    expect(result.additionalProperties).toBe(false)
    expect(result.required).toEqual(['u'])
    expect(result.properties.u.anyOf).toHaveLength(2)
    expect(result.properties.u.anyOf[0].required).toEqual(['a'])
    expect(result.properties.u.anyOf[1].required).toEqual(['b'])
  })

  it('should handle nested objects inside anyOf', () => {
    const schema = {
      type: 'object',
      properties: {
        data: {
          anyOf: [
            {
              type: 'object',
              properties: {
                nested: {
                  type: 'object',
                  properties: { x: { type: 'string' } },
                  required: ['x'],
                },
              },
              required: ['nested'],
            },
          ],
        },
      },
      required: ['data'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['data'])

    // The nested object inside anyOf variant should also have additionalProperties: false
    expect(result.properties.data.anyOf[0].additionalProperties).toBe(false)
    expect(
      result.properties.data.anyOf[0].properties.nested.additionalProperties,
    ).toBe(false)
  })

  it('should handle arrays with items', () => {
    const schema = {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
        },
      },
      required: ['items'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['items'])
    expect(result.properties.items.items.additionalProperties).toBe(false)
  })

  it('should throw an error for oneOf schemas (not supported by OpenAI)', () => {
    const schema = {
      type: 'object',
      properties: {
        u: {
          oneOf: [
            {
              type: 'object',
              properties: { type: { const: 'a' }, value: { type: 'string' } },
              required: ['type', 'value'],
            },
            {
              type: 'object',
              properties: { type: { const: 'b' }, count: { type: 'number' } },
              required: ['type', 'count'],
            },
          ],
        },
      },
      required: ['u'],
    }

    expect(() => makeStructuredOutputCompatible(schema, ['u'])).toThrow(
      'oneOf is not supported in OpenAI structured output schemas',
    )
  })

  it('should use schema.required as default when originalRequired is not provided', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        nickname: { type: 'string' },
      },
      required: ['name'],
    }

    // Call without second argument — should use schema.required
    const result: any = makeStructuredOutputCompatible(schema)
    expect(result.properties.name.type).toBe('string')
    expect(result.properties.nickname.type).toEqual(['string', 'null'])
    expect(result.required).toEqual(['name', 'nickname'])
  })

  it('should make optional object properties nullable after recursion', () => {
    const schema = {
      type: 'object',
      properties: {
        required_obj: {
          type: 'object',
          properties: { x: { type: 'string' } },
          required: ['x'],
        },
        optional_obj: {
          type: 'object',
          properties: { y: { type: 'number' } },
          required: ['y'],
        },
      },
      required: ['required_obj'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['required_obj'])

    // required_obj should be recursed into but NOT made nullable
    expect(result.properties.required_obj.additionalProperties).toBe(false)
    expect(result.properties.required_obj.type).toBe('object')

    // optional_obj should be recursed into AND made nullable
    expect(result.properties.optional_obj.additionalProperties).toBe(false)
    expect(result.properties.optional_obj.type).toEqual(['object', 'null'])
  })

  it('should make optional array properties nullable after recursion', () => {
    const schema = {
      type: 'object',
      properties: {
        tags: {
          type: 'array',
          items: {
            type: 'object',
            properties: { label: { type: 'string' } },
            required: ['label'],
          },
        },
      },
      required: [],
    }

    const result: any = makeStructuredOutputCompatible(schema, [])

    // tags is optional, should be nullable AND have items recursed
    expect(result.properties.tags.type).toEqual(['array', 'null'])
    expect(result.properties.tags.items.additionalProperties).toBe(false)
  })

  it('should make optional anyOf properties nullable by adding null variant', () => {
    const schema = {
      type: 'object',
      properties: {
        value: {
          anyOf: [{ type: 'string' }, { type: 'number' }],
        },
      },
      required: [],
    }

    const result: any = makeStructuredOutputCompatible(schema, [])

    // optional anyOf should have a null variant added
    expect(result.properties.value.anyOf).toContainEqual({ type: 'null' })
    expect(result.properties.value.anyOf).toHaveLength(3)
  })

  it('should strip unsupported string formats (e.g. uri) anywhere in the tree', () => {
    const schema = {
      type: 'object',
      properties: {
        data: { type: 'string', format: 'uri' },
        nested: {
          type: 'object',
          properties: {
            link: { type: 'string', format: 'uri-reference' },
          },
          required: ['link'],
        },
        list: {
          type: 'array',
          items: { type: 'string', format: 'iri' },
        },
      },
      required: ['data', 'nested', 'list'],
    }

    const result: any = makeStructuredOutputCompatible(schema, [
      'data',
      'nested',
      'list',
    ])

    expect(result.properties.data.format).toBeUndefined()
    expect(result.properties.data.type).toBe('string')
    expect(result.properties.nested.properties.link.format).toBeUndefined()
    expect(result.properties.list.items.format).toBeUndefined()
  })

  it('should retain supported string formats', () => {
    const schema = {
      type: 'object',
      properties: {
        when: { type: 'string', format: 'date-time' },
        who: { type: 'string', format: 'email' },
        id: { type: 'string', format: 'uuid' },
      },
      required: ['when', 'who', 'id'],
    }

    const result: any = makeStructuredOutputCompatible(schema, [
      'when',
      'who',
      'id',
    ])

    expect(result.properties.when.format).toBe('date-time')
    expect(result.properties.who.format).toBe('email')
    expect(result.properties.id.format).toBe('uuid')
  })

  it('should preserve a property literally named "format"', () => {
    const schema = {
      type: 'object',
      properties: {
        // "format" here is a property NAME, not the format keyword — its value
        // is a schema object and must survive (only its inner unsupported
        // format keyword is stripped).
        format: { type: 'string', format: 'uri' },
      },
      required: ['format'],
    }

    const result: any = makeStructuredOutputCompatible(schema, ['format'])

    expect(result.properties.format).toBeDefined()
    expect(result.properties.format.type).toBe('string')
    expect(result.properties.format.format).toBeUndefined()
  })

  it('should not mutate the input schema when stripping formats', () => {
    const schema = {
      type: 'object',
      properties: {
        data: { type: 'string', format: 'uri' },
      },
      required: ['data'],
    }

    makeStructuredOutputCompatible(schema, ['data'])

    // Original definition is untouched — the strip pass returns a fresh tree.
    expect(schema.properties.data.format).toBe('uri')
  })

  it('should keep format keys inside data-value keywords while stripping schema formats', () => {
    const schema = {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          format: 'uri',
          default: { format: 'markdown' },
          examples: [{ format: 'markdown' }],
          const: { format: 'markdown' },
          enum: [{ format: 'markdown' }, 'plain'],
        },
        // A property *named* like a data keyword is still a schema.
        default: { type: 'string', format: 'uri' },
      },
      required: ['text', 'default'],
      // Draft-04 dependencies: the key is a property name, the value a schema.
      dependencies: {
        default: {
          type: 'string',
          format: 'uri',
          properties: { url: { type: 'string', format: 'uri' } },
          default: { format: 'markdown' },
        },
        other: { type: 'string', format: 'uri' },
      },
    }

    const result = stripUnsupportedFormats(schema)

    expect(result.properties.text.format).toBeUndefined()
    expect(result.properties.text.default).toEqual({ format: 'markdown' })
    expect(result.properties.text.examples).toEqual([{ format: 'markdown' }])
    expect(result.properties.text.const).toEqual({ format: 'markdown' })
    expect(result.properties.text.enum).toEqual([
      { format: 'markdown' },
      'plain',
    ])
    expect(result.properties.default).toEqual({ type: 'string' })
    expect(result.dependencies.default).toEqual({
      type: 'string',
      properties: { url: { type: 'string' } },
      default: { format: 'markdown' },
    })
    expect(result.dependencies.other).toEqual({ type: 'string' })
    expect(schema.properties.text.default).toEqual({ format: 'markdown' })
    expect(schema.properties.text.format).toBe('uri')
  })
})

describe('strict records', () => {
  it('sends a record as a key/value list and closes the item object', () => {
    const schema = {
      type: 'object',
      properties: {
        labels: {
          type: 'object',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['labels'],
    }

    const { schema: result, recordMap } = makeStructuredOutputCompatibleWithMap(
      schema,
      schema.required,
      { records: true },
    )

    expect(result.additionalProperties).toBe(false)
    expect(result.properties.labels).toEqual({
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
    expect(recordMap).toEqual({
      properties: { labels: { record: true } },
    })
  })

  it('records null widening inside a record value object', () => {
    const schema = {
      type: 'object',
      properties: {
        entries: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              note: { type: 'string' },
            },
            required: ['label'],
          },
        },
      },
      required: ['entries'],
    }

    const {
      schema: result,
      nullWideningMap,
      recordMap,
    } = makeStructuredOutputCompatibleWithMap(schema, schema.required, {
      records: true,
    })

    const value = result.properties.entries.items.properties.value
    expect(value.required).toEqual(['label', 'note'])
    expect(value.properties.note.type).toEqual(['string', 'null'])
    expect(value.additionalProperties).toBe(false)
    expect(nullWideningMap).toEqual({
      properties: {
        entries: {
          items: {
            properties: {
              value: { properties: { note: { widened: true } } },
            },
          },
        },
      },
    })
    expect(recordMap).toEqual({
      properties: { entries: { record: true } },
    })
  })

  it('nests key/value lists for a record of records', () => {
    const schema = {
      type: 'object',
      properties: {
        matrix: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            additionalProperties: { type: 'number' },
          },
        },
      },
      required: ['matrix'],
    }

    const { schema: result, recordMap } = makeStructuredOutputCompatibleWithMap(
      schema,
      schema.required,
      { records: true },
    )

    const outerValue = result.properties.matrix.items.properties.value
    expect(outerValue.type).toBe('array')
    expect(outerValue.items.properties.value.type).toBe('number')
    expect(recordMap).toEqual({
      properties: {
        matrix: { record: true, values: { record: true } },
      },
    })
  })

  it('converts a z.record(z.string(), z.object(...)) field', () => {
    const schema = z.object({
      customFields: z.record(
        z.string(),
        z.object({
          label: z.string(),
          note: z.string().optional(),
        }),
      ),
    })
    const jsonSchema = convertSchemaToJsonSchema(schema)!
    const { schema: result, recordMap } = makeStructuredOutputCompatibleWithMap(
      jsonSchema,
      jsonSchema.required || [],
      { records: true },
    )

    expect(result.additionalProperties).toBe(false)
    expect(result.properties.customFields.type).toBe('array')
    const value = result.properties.customFields.items.properties.value
    expect(value.properties.label).toEqual({ type: 'string' })
    expect(value.properties.note.type).toEqual(['string', 'null'])
    expect(value.required).toEqual(['label', 'note'])
    expect(value.additionalProperties).toBe(false)
    expect(recordMap).toEqual({
      properties: { customFields: { record: true } },
    })
  })

  it('leaves a record of unknown values non-strict', () => {
    expect(
      isStrictModeCompatible(
        {
          type: 'object',
          properties: {
            customFields: {
              type: 'object',
              additionalProperties: {},
            },
          },
          required: ['customFields'],
        },
        { records: true },
      ),
    ).toBe(false)
  })

  it.each([
    [
      'a record root',
      { type: 'object', additionalProperties: { type: 'string' } },
    ],
    [
      'a record with required keys',
      {
        type: 'object',
        additionalProperties: { type: 'string' },
        required: ['env'],
      },
    ],
    [
      'an object/array union',
      {
        type: ['object', 'array'],
        items: { type: 'string' },
        additionalProperties: { type: 'number' },
      },
    ],
  ])('keeps %s non-strict', (_label, schema) => {
    expect(isStrictModeCompatible(schema, { records: true })).toBe(false)
  })

  it('converts a record under a nullable object wrapper', () => {
    const schema = {
      type: ['object', 'null'],
      properties: {
        labels: { type: 'object', additionalProperties: { type: 'string' } },
      },
      required: ['labels'],
      additionalProperties: false,
    }

    const { schema: strict } = makeStructuredOutputCompatibleWithMap(
      schema,
      ['labels'],
      { records: true },
    )

    expect(strict.properties.labels.type).toBe('array')
  })

  it('converts a record in nullable array items', () => {
    const schema = {
      type: ['array', 'null'],
      items: { type: 'object', additionalProperties: { type: 'string' } },
    }

    const { schema: strict } = makeStructuredOutputCompatibleWithMap(
      schema,
      undefined,
      { records: true },
    )

    expect(strict.items.type).toBe('array')
  })

  it('leaves a record root unconverted', () => {
    const schema = { type: 'object', additionalProperties: { type: 'string' } }

    const { schema: strict, recordMap } = makeStructuredOutputCompatibleWithMap(
      schema,
      undefined,
      {
        records: true,
      },
    )

    expect(strict).toEqual(schema)
    expect(recordMap).toBeUndefined()
  })
})

describe('definition pools', () => {
  it.each(['$defs', 'definitions'])(
    'applies strict conversion to schemas inside %s',
    (defsKey) => {
      const schema = {
        type: 'object',
        properties: { root: { $ref: `#/${defsKey}/node` } },
        required: ['root'],
        [defsKey]: {
          node: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              note: { type: 'string' },
              children: { type: 'array', items: { $ref: `#/${defsKey}/node` } },
            },
            required: ['label', 'children'],
          },
        },
      }

      const result: any = makeStructuredOutputCompatible(schema, ['root'])
      const node = result[defsKey].node

      expect(node.additionalProperties).toBe(false)
      expect(node.required).toEqual(['label', 'note', 'children'])
      expect(node.properties.note).toEqual({ type: ['string', 'null'] })
      expect(node.properties.children.items).toEqual({
        $ref: `#/${defsKey}/node`,
      })
    },
  )

  it.each(['$defs', 'definitions'])(
    'gives an optional $ref a null alternative so recursion can end (%s)',
    (pool) => {
      const ref = { $ref: `#/${pool}/node` }
      const schema = {
        type: 'object',
        properties: { root: ref, extra: ref },
        required: ['root'],
        [pool]: {
          node: {
            type: 'object',
            properties: { label: { type: 'string' }, next: ref },
            required: ['label'],
          },
        },
      }

      const { schema: result, nullWideningMap } =
        makeStructuredOutputCompatibleWithMap(schema, ['root'])

      const nullable = { anyOf: [ref, { type: 'null' }] }
      expect(result[pool].node.required).toEqual(['label', 'next'])
      expect(result[pool].node.properties.next).toEqual(nullable)
      expect(result.properties.root).toEqual(ref)
      expect(result.properties.extra).toEqual(nullable)
      expect(nullWideningMap?.properties?.extra).toEqual({ widened: true })
    },
  )

  it('unwraps the zod 4 allOf form of an optional $ref', () => {
    const ref = { $ref: '#/definitions/node' }
    const schema = {
      type: 'object',
      properties: { root: ref },
      required: ['root'],
      definitions: {
        node: {
          type: 'object',
          properties: { label: { type: 'string' }, next: { allOf: [ref] } },
          required: ['label'],
        },
      },
    }

    const result: any = makeStructuredOutputCompatible(schema, ['root'])

    expect(result.definitions.node.properties.next).toEqual({
      anyOf: [ref, { type: 'null' }],
    })
  })

  it('does not mark an optional $ref to a nullable definition as widened', () => {
    const schema = {
      type: 'object',
      properties: { value: { $ref: '#/$defs/maybe' } },
      required: [],
      $defs: { maybe: { type: ['string', 'null'] } },
    }

    const { nullWideningMap } = makeStructuredOutputCompatibleWithMap(
      schema,
      [],
    )

    expect(nullWideningMap?.properties?.value?.widened).toBeFalsy()
  })

  it('does not mutate the input definitions', () => {
    const schema = {
      type: 'object',
      properties: { a: { $ref: '#/$defs/a' } },
      required: ['a'],
      $defs: {
        a: { type: 'object', properties: { x: { type: 'string' } } },
      },
    }

    makeStructuredOutputCompatible(schema, ['a'])

    expect((schema.$defs.a as any).additionalProperties).toBeUndefined()
    expect((schema.$defs.a as any).required).toBeUndefined()
  })
})

describe('isStrictModeCompatible', () => {
  it('returns true for a plain object schema in the strict subset', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      }),
    ).toBe(true)
  })

  it('returns true for nested objects, arrays, and anyOf (all strict-supported)', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                v: { anyOf: [{ type: 'string' }, { type: 'number' }] },
              },
            },
          },
        },
      }),
    ).toBe(true)
  })

  it('returns false when an anyOf variant needs optional-field widening', () => {
    expect(
      isStrictModeCompatible({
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
      }),
    ).toBe(false)
  })

  it.each(['oneOf', 'allOf', 'not'])(
    'returns false when a combinator keyword (%s) appears anywhere',
    (keyword) => {
      expect(
        isStrictModeCompatible({
          type: 'object',
          properties: {
            value: { [keyword]: [{ type: 'string' }] },
          },
        }),
      ).toBe(false)
    },
  )

  it('returns false for schemas using $ref / $defs (references escape strict normalization)', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: { user: { $ref: '#/$defs/user' } },
        $defs: {
          user: { type: 'object', properties: { id: { type: 'string' } } },
        },
      }),
    ).toBe(false)
  })

  it('detects unsupported keywords nested deep in the tree', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: {
          a: {
            type: 'object',
            properties: {
              b: { type: 'array', items: { oneOf: [{ type: 'string' }] } },
            },
          },
        },
      }),
    ).toBe(false)
  })

  it('handles non-object input without throwing', () => {
    expect(isStrictModeCompatible(undefined)).toBe(true)
    expect(isStrictModeCompatible(null)).toBe(true)
    expect(isStrictModeCompatible('x')).toBe(true)
  })

  it('returns false when a property is typeless (e.g. z.any() -> {})', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: { payload: {} },
        required: ['payload'],
      }),
    ).toBe(false)
  })

  it('returns false for a typeless node with only metadata (no type keyword)', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: { payload: { description: 'anything' } },
      }),
    ).toBe(false)
  })

  it('returns false for a typeless array items schema', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: { list: { type: 'array', items: {} } },
      }),
    ).toBe(false)
  })

  it('returns false for a typeless anyOf variant', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: { v: { anyOf: [{ type: 'string' }, {}] } },
      }),
    ).toBe(false)
  })

  it('detects a typeless property nested deep in the tree', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: {
          a: {
            type: 'object',
            properties: {
              b: {
                type: 'array',
                items: { type: 'object', properties: { c: {} } },
              },
            },
          },
        },
      }),
    ).toBe(false)
  })

  it('treats enum / const properties as typed (strict-compatible)', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: {
          color: { enum: ['red', 'blue'] },
          tag: { const: 'x' },
        },
      }),
    ).toBe(true)
  })

  it('does not flag an empty properties map as typeless', () => {
    expect(
      isStrictModeCompatible({ type: 'object', properties: {}, required: [] }),
    ).toBe(true)
  })

  it.each([true, {}])(
    'returns false for an untyped free-form map with additionalProperties: %j',
    (additionalProperties) => {
      expect(
        isStrictModeCompatible({
          type: 'object',
          additionalProperties,
        }),
      ).toBe(false)
    },
  )

  it('returns true for a record with a typed value when records are enabled', () => {
    expect(
      isStrictModeCompatible(
        {
          type: 'object',
          properties: {
            labels: {
              type: 'object',
              additionalProperties: { type: 'string' },
            },
          },
          required: ['labels'],
        },
        { records: true },
      ),
    ).toBe(true)
  })

  it('keeps a record non-strict when records are not enabled', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: {
          labels: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
        },
        required: ['labels'],
      }),
    ).toBe(false)
  })

  it('does not convert a record when records are not enabled', () => {
    const schema = {
      type: 'object',
      properties: {
        labels: { type: 'object', additionalProperties: { type: 'string' } },
      },
      required: ['labels'],
    }

    const { schema: out, recordMap } = makeStructuredOutputCompatibleWithMap(
      schema,
      ['labels'],
    )

    expect(out.properties.labels).toEqual({
      type: 'object',
      additionalProperties: { type: 'string' },
    })
    expect(recordMap).toBeUndefined()
  })

  it('returns false for a nested hybrid object with dynamic keys', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        properties: {
          labels: {
            type: 'object',
            properties: { fixed: { type: 'string' } },
            additionalProperties: { type: 'string' },
          },
        },
      }),
    ).toBe(false)
  })

  it('allows an explicitly closed empty object', () => {
    expect(
      isStrictModeCompatible({
        type: 'object',
        additionalProperties: false,
      }),
    ).toBe(true)
  })
})

describe('own keys named __proto__ and constructor', () => {
  it('keeps them in the strict schema and the null-widening map', () => {
    const schema = JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string","format":"color"},"constructor":{"type":"string"}},"required":["constructor"]}',
    )
    const { schema: strict, nullWideningMap } =
      makeStructuredOutputCompatibleWithMap(schema, schema.required)

    expect(Object.hasOwn(strict.properties, '__proto__')).toBe(true)
    expect(strict.properties['__proto__']).toEqual({ type: ['string', 'null'] })
    expect(strict.properties.constructor).toEqual({ type: 'string' })
    expect(strict.required).toEqual(['__proto__', 'constructor'])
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
