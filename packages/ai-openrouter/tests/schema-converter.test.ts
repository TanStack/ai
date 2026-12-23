import { describe, expect, it } from 'vitest'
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
})
