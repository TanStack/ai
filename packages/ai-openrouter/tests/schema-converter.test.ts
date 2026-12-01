import { describe, expect, it } from 'vitest'
import { makeStructuredOutputCompatible } from '../src/internal/schema-converter'
import { createToolInputNormalizer } from '../src/internal/responses-tool-converter'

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
})
