import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { undoNullWidening } from '@tanstack/ai-utils'
import { convertSchemaForStructuredOutput } from '../src/activities/chat/tools/schema-converter'

type Node = { label: string; note?: string; tag: string | null; next?: Node }

const Node: z.ZodType<Node> = z.object({
  label: z.string(),
  note: z.string().optional(),
  tag: z.string().nullable(),
  get next() {
    return Node.optional()
  },
})

const schema = z.object({ root: Node })

describe('structured-output definition pools', () => {
  it('makes a recursive definition strict and able to end with null', () => {
    const { jsonSchema } = convertSchemaForStructuredOutput(schema)
    const def = Object.values(jsonSchema?.definitions ?? {})[0]

    expect(def?.required).toEqual(['label', 'note', 'tag', 'next'])
    expect(def?.additionalProperties).toBe(false)
    expect(def?.properties?.note).toEqual({ type: ['string', 'null'] })
    expect(def?.properties?.next).toEqual({
      anyOf: [{ $ref: expect.any(String) }, { type: 'null' }],
    })
  })

  it('omits widened nulls inside definitions and keeps real nulls', () => {
    const { nullWideningMap } = convertSchemaForStructuredOutput(schema)
    const reply = {
      root: {
        label: 'a',
        note: null,
        tag: null,
        next: { label: 'b', note: 'x', tag: 't', next: null },
      },
    }

    const undone = undoNullWidening(reply, nullWideningMap)

    expect(undone).toEqual({
      root: {
        label: 'a',
        tag: null,
        next: { label: 'b', note: 'x', tag: 't' },
      },
    })
    expect('note' in undone.root).toBe(false)
    expect('next' in undone.root.next).toBe(false)
    expect(schema.safeParse(undone).success).toBe(true)
  })

  it('keeps the null of an optional $ref to a nullable definition', () => {
    const { jsonSchema, nullWideningMap } = convertSchemaForStructuredOutput({
      type: 'object',
      properties: { value: { $ref: '#/$defs/maybe' } },
      required: [],
      $defs: { maybe: { type: ['string', 'null'] } },
    })

    expect(jsonSchema?.properties?.value).toEqual({ $ref: '#/$defs/maybe' })
    expect(undoNullWidening({ value: null }, nullWideningMap)).toEqual({
      value: null,
    })
  })
})
