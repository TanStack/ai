import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { makeStructuredOutputCompatible } from '../src/internal/schema-converter'
import {
  createToolInputNormalizer,
  undoWireNullWidening,
} from '../src/internal/responses-tool-converter'
import type { JSONSchema } from '@tanstack/ai'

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
              children: {
                type: 'array',
                items: { $ref: `#/${defsKey}/node` },
              },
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
      const inputNode = (schema as any)[defsKey].node
      expect(inputNode.additionalProperties).toBeUndefined()
      expect(inputNode.required).toEqual(['label', 'children'])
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

      const result: any = makeStructuredOutputCompatible(schema, ['root'])
      const nullable = { anyOf: [ref, { type: 'null' }] }

      expect(result[pool].node.required).toEqual(['label', 'next'])
      expect(result[pool].node.properties.next).toEqual(nullable)
      expect(result.properties.root).toEqual(ref)
      expect(result.properties.extra).toEqual(nullable)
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

  it('leaves an optional $ref to a nullable definition as a bare $ref', () => {
    const schema = {
      type: 'object',
      properties: { value: { $ref: '#/$defs/maybe' } },
      required: [],
      $defs: { maybe: { type: ['string', 'null'] } },
    }

    const result = makeStructuredOutputCompatible(schema, [])

    expect(result.properties.value).toEqual({ $ref: '#/$defs/maybe' })
  })
})

describe('Responses tool input inside definition pools', () => {
  it('strips nulls that strict mode added inside a definition', () => {
    const ref = { $ref: '#/$defs/node' }
    const normalize = createToolInputNormalizer([
      {
        name: 'walk',
        description: 'Walk a linked list',
        inputSchema: {
          type: 'object',
          properties: { root: ref },
          required: ['root'],
          $defs: {
            node: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                note: { type: 'string' },
                next: { allOf: [ref] },
              },
              required: ['label'],
            },
          },
        },
      },
    ])

    expect(
      normalize('walk', {
        root: {
          label: 'a',
          note: null,
          next: { label: 'b', note: null, next: null },
        },
      }),
    ).toEqual({
      root: { label: 'a', next: { label: 'b' } },
    })
  })

  it('strips nulls behind a root $ref', () => {
    const next = { allOf: [{ $ref: '#' }] }
    const normalize = createToolInputNormalizer([
      {
        name: 'walk',
        description: 'Walk a linked list',
        inputSchema: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            note: { type: 'string' },
            next,
            kids: { type: 'array', items: next },
          },
          required: ['label', 'kids'],
        },
      },
    ])

    expect(
      normalize('walk', {
        label: 'a',
        note: null,
        next: { label: 'b', note: null, next: null, kids: [] },
        kids: [{ label: 'c', note: null, next: null, kids: [] }],
      }),
    ).toEqual({
      label: 'a',
      next: { label: 'b', kids: [] },
      kids: [{ label: 'c', kids: [] }],
    })
  })

  it('strips nulls in an array definition that is keyed after its ref', () => {
    const normalize = createToolInputNormalizer([
      {
        name: 'walk',
        description: 'Walk',
        inputSchema: {
          type: 'object',
          properties: { wrap: { $ref: '#/$defs/wrap' } },
          required: ['wrap'],
          $defs: {
            wrap: {
              type: 'object',
              properties: { list: { $ref: '#/$defs/nodes' } },
              required: [],
            },
            nodes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  note: { type: 'string' },
                },
                required: ['label'],
              },
            },
          },
        },
      },
    ])

    expect(
      normalize('walk', { wrap: { list: [{ label: 'a', note: null }] } }),
    ).toEqual({ wrap: { list: [{ label: 'a' }] } })
  })
})

describe('tuple items and optional const inside definitions', () => {
  it('converts each entry of a tuple items array', () => {
    const schema = {
      type: 'object',
      properties: { pair: { $ref: '#/$defs/pair' } },
      required: ['pair'],
      $defs: {
        pair: {
          type: 'array',
          items: [
            {
              type: 'object',
              properties: { n: { type: 'string' } },
              required: [],
            },
            { type: 'number' },
          ],
          minItems: 2,
          maxItems: 2,
        },
      },
    }

    const result = makeStructuredOutputCompatible(schema, ['pair'])
    const items = result.$defs.pair.items

    expect(Array.isArray(items)).toBe(true)
    expect(items[0].additionalProperties).toBe(false)
    expect(items[0].properties.n).toEqual({ type: ['string', 'null'] })
    expect(items[1]).toEqual({ type: 'number' })
  })

  it('turns an optional const into an enum that includes null', () => {
    const schema = {
      type: 'object',
      properties: { tag: { $ref: '#/$defs/tag' } },
      required: ['tag'],
      $defs: {
        tag: {
          type: 'object',
          properties: { value: { type: 'string', const: 'x' } },
          required: [],
        },
      },
    }

    const result = makeStructuredOutputCompatible(schema, ['tag'])

    expect(result.$defs.tag.properties.value).toEqual({
      type: ['string', 'null'],
      enum: ['x', null],
    })
  })
})

describe('discriminated unions', () => {
  const shape: JSONSchema = {
    oneOf: [
      {
        type: 'object',
        properties: {
          kind: { type: 'string', const: 'circle' },
          radius: { type: 'number' },
          label: { type: ['string', 'null'] },
        },
        required: ['kind', 'label'],
      },
      {
        type: 'object',
        properties: {
          kind: { type: 'string', const: 'square' },
          side: { type: 'number' },
        },
        required: ['kind', 'side'],
      },
    ],
  }
  const schema: JSONSchema & { required: Array<string> } = {
    type: 'object',
    properties: {
      shape,
      shapes: { type: 'array', items: shape },
      maybe: { anyOf: [shape, { type: 'null' }] },
    },
    required: ['shape', 'shapes', 'maybe'],
  }

  it('sends a discriminated oneOf as anyOf of strict objects', () => {
    const result: any = makeStructuredOutputCompatible(schema, schema.required)

    for (const union of [
      result.properties.shape,
      result.properties.shapes.items,
      result.properties.maybe.anyOf[0],
    ]) {
      expect(union.oneOf).toBeUndefined()
      expect(union.anyOf[0]).toMatchObject({
        additionalProperties: false,
        required: ['kind', 'radius', 'label'],
        properties: { radius: { type: ['number', 'null'] } },
      })
      expect(union.anyOf[1].required).toEqual(['kind', 'side'])
    }
  })

  it('reaches a union inside a nullable array or object', () => {
    const result: any = makeStructuredOutputCompatible({
      type: 'object',
      properties: {
        list: { type: ['array', 'null'], items: shape },
        box: {
          type: ['object', 'null'],
          properties: { shape },
          required: ['shape'],
        },
      },
      required: ['list', 'box'],
    })

    expect(result.properties.list.items.anyOf).toHaveLength(2)
    expect(result.properties.box.properties.shape.anyOf).toHaveLength(2)
  })

  it('converts a union whose tag allows several literals', () => {
    const payment: JSONSchema = {
      oneOf: [
        {
          type: 'object',
          properties: {
            brand: { type: 'string', enum: ['visa', 'amex'] },
            note: { type: 'string' },
          },
          required: ['brand'],
        },
        {
          type: 'object',
          properties: { brand: { type: 'string', const: 'cash' } },
          required: ['brand'],
        },
      ],
    }
    const input: JSONSchema = {
      type: 'object',
      properties: { payments: { type: ['array', 'null'], items: payment } },
      required: ['payments'],
    }
    const wire: any = makeStructuredOutputCompatible(input)
    expect(wire.properties.payments.items.anyOf).toHaveLength(2)
    expect(
      undoWireNullWidening(
        {
          payments: [
            { brand: 'visa', note: null },
            { brand: 'amex', note: null },
            { brand: 'cash' },
          ],
        },
        input,
        makeStructuredOutputCompatible,
      ),
    ).toEqual({
      payments: [{ brand: 'visa' }, { brand: 'amex' }, { brand: 'cash' }],
    })
  })

  // `@tanstack/ai` makes an optional list or object nullable before it gets
  // here. A union in it that can't be converted always went out as it is.
  it.each<[string, JSONSchema]>([
    [
      'with $ref variants',
      { oneOf: [{ $ref: '#/$defs/Card' }, { $ref: '#/$defs/Bank' }] },
    ],
    [
      'without a discriminator',
      { oneOf: [{ type: 'string' }, { type: 'number' }] },
    ],
  ])('keeps a oneOf %s inside a nullable list or object', (_, union) => {
    const result: any = makeStructuredOutputCompatible({
      type: 'object',
      properties: {
        list: { type: ['array', 'null'], items: union },
        box: {
          type: ['object', 'null'],
          properties: { union },
          required: ['union'],
        },
      },
      required: ['list', 'box'],
    })

    expect(result.properties.list.items).toEqual(union)
    expect(result.properties.box.properties.union).toEqual(union)
  })

  describe('an optional enum inside a union', () => {
    const reading: JSONSchema = {
      type: 'object',
      properties: {
        value: { type: 'number' },
        unit: { type: 'string', enum: ['C', 'F'] },
      },
      required: ['value'],
    }
    const inputWith = (field: JSONSchema): JSONSchema => ({
      type: 'object',
      properties: { field },
      required: ['field'],
      $defs: { Reading: reading },
    })

    it('can be null next to scalars, and the null is dropped', () => {
      const input = inputWith({ anyOf: [{ type: 'string' }, reading] })
      const wire: any = makeStructuredOutputCompatible(input)
      expect(wire.properties.field.anyOf[1].properties.unit.enum).toEqual([
        'C',
        'F',
        null,
      ])
      expect(
        undoWireNullWidening(
          { field: { value: 1, unit: null } },
          input,
          makeStructuredOutputCompatible,
        ),
      ).toEqual({ field: { value: 1 } })
    })

    // The undo can't tell which object the model meant, so a null would stay.
    it('gets no null when another object is in the union', () => {
      const other: JSONSchema = {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      }
      const wire: any = makeStructuredOutputCompatible(
        inputWith({ anyOf: [other, reading] }),
      )
      expect(wire.properties.field.anyOf[1].properties.unit).toEqual(
        reading.properties?.['unit'],
      )
      expect(wire.$defs.Reading.properties.unit).toEqual(
        reading.properties?.['unit'],
      )
    })
  })

  it('still rejects a oneOf that no null matches because two branches do', () => {
    const withNulls = (count: number) =>
      makeStructuredOutputCompatible({
        type: 'object',
        properties: {
          v: {
            oneOf: [
              ...(shape.oneOf ?? []),
              ...Array.from({ length: count }, () => ({ type: 'null' })),
            ],
          },
        },
        required: ['v'],
      })

    expect(withNulls(1).properties.v.anyOf).toContainEqual({ type: 'null' })
    expect(() => withNulls(2)).toThrow('oneOf is not supported')
  })

  it('still rejects a oneOf without a discriminator', () => {
    expect(() =>
      makeStructuredOutputCompatible({
        type: 'object',
        properties: { v: { oneOf: [{ type: 'string' }, { type: 'number' }] } },
        required: ['v'],
      }),
    ).toThrow('oneOf is not supported')
  })

  const sent = {
    shape: { kind: 'circle', radius: null, label: null },
    shapes: [
      { kind: 'circle', radius: null, label: 'a' },
      { kind: 'square', side: 2 },
    ],
    maybe: { kind: 'circle', radius: 1, label: null },
  }
  const expected = {
    shape: { kind: 'circle', label: null },
    shapes: [
      { kind: 'circle', label: 'a' },
      { kind: 'square', side: 2 },
    ],
    maybe: { kind: 'circle', radius: 1, label: null },
  }

  it('strips the nulls added inside each variant of a tool input', () => {
    const normalize = createToolInputNormalizer([
      { name: 'draw', description: 'Draw', inputSchema: schema },
    ])
    expect(normalize('draw', sent)).toEqual(expected)
  })

  it('strips the nulls added inside each variant of structured output', () => {
    expect(
      undoWireNullWidening(sent, schema, makeStructuredOutputCompatible),
    ).toEqual(expected)
  })

  it('strips the nulls inside a union kept in a definition', () => {
    const withDefs: JSONSchema = {
      type: 'object',
      properties: { shape: { $ref: '#/$defs/Shape' } },
      required: ['shape'],
      $defs: { Shape: shape },
    }
    expect(
      undoWireNullWidening(
        { shape: { kind: 'circle', radius: null, label: null } },
        withDefs,
        makeStructuredOutputCompatible,
      ),
    ).toEqual({ shape: { kind: 'circle', label: null } })
  })

  it('lets an optional union be null, inline or behind a $ref', () => {
    const withOptional: JSONSchema = {
      type: 'object',
      properties: {
        inline: shape,
        named: { $ref: '#/$defs/Shape' },
        // A union can come with its own null branch.
        widened: { oneOf: [...(shape.oneOf ?? []), { type: 'null' }] },
      },
      required: ['widened'],
      $defs: { Shape: shape },
    }
    const wire: any = makeStructuredOutputCompatible(withOptional, ['widened'])
    expect(wire.properties.inline.anyOf).toHaveLength(3)
    expect(wire.properties.inline.anyOf[2]).toEqual({ type: 'null' })
    expect(wire.properties.named).toEqual({
      anyOf: [{ $ref: '#/$defs/Shape' }, { type: 'null' }],
    })
    expect(wire.properties.widened.anyOf).toHaveLength(3)

    const normalize = createToolInputNormalizer([
      { name: 'draw', description: 'Draw', inputSchema: withOptional },
    ])
    const circle = { kind: 'circle', radius: null, label: null }
    expect(
      normalize('draw', { inline: null, named: null, widened: null }),
    ).toEqual({ widened: null })
    expect(
      normalize('draw', { inline: circle, named: circle, widened: circle }),
    ).toEqual({
      inline: { kind: 'circle', label: null },
      named: { kind: 'circle', label: null },
      widened: { kind: 'circle', label: null },
    })
  })

  it.each([
    ['const', { const: { kind: 'preset', note: null } }],
    ['enum', { enum: [{ kind: 'preset', note: null }, 'none'] }],
  ])(
    'keeps the null inside an object %s next to an object branch',
    (_, literal) => {
      const custom = {
        type: 'object',
        properties: { kind: { type: 'string' }, note: { type: 'string' } },
        required: ['kind'],
      }
      const normalize = createToolInputNormalizer([
        {
          name: 'draw',
          description: 'Draw',
          inputSchema: {
            type: 'object',
            properties: { style: { anyOf: [custom, literal] } },
            required: ['style'],
          },
        },
      ])
      const preset = { style: { kind: 'preset', note: null } }
      expect(normalize('draw', preset)).toEqual(preset)
    },
  )

  it('strips the nulls of a union that a definition uses before it is listed', () => {
    const nested: JSONSchema = {
      type: 'object',
      properties: { box: { $ref: '#/$defs/Box' } },
      required: ['box'],
      $defs: {
        Box: {
          type: 'object',
          properties: {
            shape: { anyOf: [{ $ref: '#/$defs/Shape' }, { type: 'null' }] },
          },
          required: ['shape'],
        },
        Shape: shape,
      },
    }
    expect(
      undoWireNullWidening(
        { box: { shape: { kind: 'circle', radius: null, label: null } } },
        nested,
        makeStructuredOutputCompatible,
      ),
    ).toEqual({ box: { shape: { kind: 'circle', label: null } } })
  })

  it('strips the nulls of a union at the root', () => {
    expect(
      undoWireNullWidening(
        { kind: 'circle', radius: null, label: null },
        { anyOf: shape.oneOf },
        makeStructuredOutputCompatible,
      ),
    ).toEqual({ kind: 'circle', label: null })
  })

  it('still rejects a oneOf without a discriminator next to a list type', () => {
    expect(() =>
      makeStructuredOutputCompatible({
        type: 'object',
        properties: {
          list: {
            type: ['array', 'null'],
            items: { type: 'string' },
            oneOf: [{ minItems: 1 }, { maxItems: 3 }],
          },
        },
        required: ['list'],
      }),
    ).toThrow('oneOf is not supported')
  })

  it('adds null to an optional enum and keeps a null a $ref already allows', () => {
    const input: JSONSchema = {
      type: 'object',
      properties: {
        size: { type: 'string', enum: ['s', 'm'] },
        choice: { anyOf: [{ $ref: '#/$defs/Choice' }, { type: 'number' }] },
      },
      $defs: { Choice: { type: ['string', 'null'] } },
    }
    const wire: any = makeStructuredOutputCompatible(input)
    expect(wire.properties.size).toEqual({
      type: ['string', 'null'],
      enum: ['s', 'm', null],
    })
    expect(wire.properties.choice).toEqual(input.properties?.['choice'])

    const normalize = createToolInputNormalizer([
      { name: 'order', description: 'Order', inputSchema: input },
    ])
    expect(normalize('order', { size: null, choice: null })).toEqual({
      choice: null,
    })
  })

  it.each<[string, JSONSchema]>([
    ['an alias', { $ref: '#/$defs/Shape' }],
    [
      'a nullable alias',
      { anyOf: [{ $ref: '#/$defs/Shape' }, { type: 'null' }] },
    ],
    ['an alias of an alias', { $ref: '#/$defs/Second' }],
  ])('strips the nulls of a union behind %s, in any order', (_, alias) => {
    const second: JSONSchema = { $ref: '#/$defs/Shape' }
    for (const $defs of [
      { Alias: alias, Second: second, Shape: shape },
      { Shape: shape, Second: second, Alias: alias },
    ]) {
      const input: JSONSchema = {
        type: 'object',
        properties: { shape: { $ref: '#/$defs/Alias' } },
        required: ['shape'],
        $defs,
      }
      expect(
        undoWireNullWidening(
          { shape: { kind: 'circle', radius: null, label: null } },
          input,
          makeStructuredOutputCompatible,
        ),
      ).toEqual({ shape: { kind: 'circle', label: null } })
    }
  })

  describe('an optional enum inside a definition', () => {
    const pet = z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('dog'),
        size: z.enum(['s', 'm']).optional(),
      }),
      z.object({ kind: z.literal('cat') }),
    ])
    const inputWith = (field: JSONSchema): JSONSchema => ({
      type: 'object',
      properties: { field },
      required: ['field'],
      $defs: { Pet: z.toJSONSchema(pet) as JSONSchema },
    })
    const petRef: JSONSchema = { $ref: '#/$defs/Pet' }
    const sizeIn = (wire: any) => wire.$defs.Pet.anyOf[0].properties.size.enum

    it.each<[string, JSONSchema, (value: unknown) => unknown]>([
      ['a field', petRef, (value) => value],
      ['a list', { type: 'array', items: petRef }, (value) => [value]],
      [
        'a nullable field',
        { anyOf: [petRef, { type: 'null' }] },
        (value) => value,
      ],
    ])('can be null when used by %s, and it is dropped', (_, field, wrap) => {
      const input = inputWith(field)
      expect(sizeIn(makeStructuredOutputCompatible(input))).toEqual([
        's',
        'm',
        null,
      ])
      expect(
        undoWireNullWidening(
          { field: wrap({ kind: 'dog', size: null }) },
          input,
          makeStructuredOutputCompatible,
        ),
      ).toEqual({ field: wrap({ kind: 'dog' }) })
    })

    // One use that the undo can't follow is enough: the definition is shared.
    it.each<[string, JSONSchema]>([
      ['a tuple', { type: 'array', items: [petRef] }],
      [
        'a union of several $refs',
        { anyOf: [petRef, { $ref: '#/$defs/Other' }] },
      ],
      ['a record', { type: 'object', additionalProperties: petRef }],
      [
        'a definition that a tuple uses',
        { type: 'array', items: [{ $ref: '#/$defs/Owner' }] },
      ],
      [
        'a path the undo does not know',
        { $ref: '#/$defs/Owner/properties/pet' },
      ],
    ])('gets no null when also used by %s', (_, other) => {
      const input = inputWith(petRef)
      const wire = makeStructuredOutputCompatible({
        ...input,
        properties: { ...input.properties, other },
        $defs: {
          ...input.$defs,
          Owner: {
            type: 'object',
            properties: { pet: petRef },
            required: ['pet'],
          },
          Other: { type: 'object', properties: {} },
        },
      })
      expect(sizeIn(wire)).toEqual(['s', 'm'])
    })

    it('gets no null at a root that a tuple refers back to', () => {
      const wire: any = makeStructuredOutputCompatible({
        type: 'object',
        properties: {
          size: { type: 'string', enum: ['s', 'm'] },
          pair: { type: 'array', items: [{ $ref: '#' }] },
        },
      })
      expect(wire.properties.size.enum).toEqual(['s', 'm'])
    })
  })
})
