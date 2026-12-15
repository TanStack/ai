import { test, expect } from './fixtures'

/**
 * Anthropic answers a structured-output request with a 400 when its schema
 * has `oneOf` ("Schema type 'oneOf' is not supported") or an object without
 * `additionalProperties: false`. Zod writes `z.discriminatedUnion` as `oneOf`,
 * and the core conversion closes objects under `properties` and `items` only,
 * not the branches of a union. It also answers with a 400 when an optional
 * enum, made nullable for structured output, does not list null ("Enum value
 * 'low' does not match declared type ['string','null']"). This pins the
 * schema the request carries.
 */
test.describe('anthropic — union output schema wire shape', () => {
  test('a discriminated union goes out as anyOf of closed objects', async ({
    request,
  }) => {
    const response = await request.post(
      '/api/anthropic-union-output-schema-wire',
    )
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      result: unknown
      requestBodies: Array<{
        output_config?: {
          format?: {
            type?: string
            schema?: {
              properties: {
                operations: { items: Record<string, unknown> }
                priority: Record<string, unknown>
              }
            }
          }
        }
      }>
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.requestBodies).toHaveLength(1)
    const format = result.requestBodies[0]!.output_config?.format
    expect(format?.type).toBe('json_schema')

    const union = format!.schema!.properties.operations.items
    expect(union).not.toHaveProperty('oneOf')
    const branches = union.anyOf as Array<Record<string, unknown>>
    expect(branches).toHaveLength(2)
    for (const branch of branches) {
      expect(branch).toMatchObject({
        type: 'object',
        additionalProperties: false,
      })
    }

    // The optional enum is nullable, and its enum lists null too.
    expect(format!.schema!.properties.priority).toMatchObject({
      type: ['string', 'null'],
      enum: ['low', 'high', null],
    })

    // The answer is still parsed and validated against the caller's schema:
    // the null for the optional enum is dropped.
    expect(result.result).toEqual({
      operations: [
        { op: 'add', text: 'buy milk' },
        { op: 'remove', id: 2 },
      ],
    })
  })
})
