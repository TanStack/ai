import { test, expect } from './fixtures'

/**
 * Strict structured output adds null to every optional field. Inside a
 * `.nullable()` object that null used to reach validation and fail it, and a
 * `.nullable()` discriminated union threw before the request was sent.
 */
test.describe('openai — nullable output schema wire shape', () => {
  test('a nullable object or union is strict and loses only the added nulls', async ({
    request,
  }) => {
    const response = await request.post('/api/nullable-output-wire')
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      result: unknown
      requestBodies: Array<{
        text?: {
          format?: {
            strict?: boolean
            schema?: { properties: Record<string, unknown> }
          }
        }
      }>
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.requestBodies).toHaveLength(1)
    const format = result.requestBodies[0]!.text?.format
    expect(format?.strict).toBe(true)
    expect(JSON.stringify(format?.schema)).not.toContain('oneOf')
    expect(format?.schema?.properties['owner']).toMatchObject({
      anyOf: [
        {
          type: 'object',
          properties: {
            team: { type: ['string', 'null'] },
            email: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          },
          required: ['name', 'team', 'email'],
          additionalProperties: false,
        },
        { type: 'null' },
      ],
    })
    expect(format?.schema?.properties['shape']).toMatchObject({
      anyOf: [
        {
          anyOf: [
            {
              properties: { radius: { type: ['number', 'null'] } },
              required: ['kind', 'radius'],
              additionalProperties: false,
            },
            {
              properties: { side: { type: 'number' } },
              required: ['kind', 'side'],
              additionalProperties: false,
            },
          ],
        },
        { type: 'null' },
      ],
    })

    expect(result.result).toEqual({
      owner: { name: 'Ada', email: null },
      shape: { kind: 'circle' },
      reviewer: null,
    })
  })
})
