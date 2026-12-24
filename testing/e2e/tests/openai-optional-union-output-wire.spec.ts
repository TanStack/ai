import { test, expect } from './fixtures'

/**
 * Strict structured output makes every field required, so an optional field
 * must accept null. An optional union or literal used to go out without a null
 * option: the model had to invent a value, or its null failed validation.
 */
test.describe('openai — optional union output schema wire shape', () => {
  test('an optional union or literal accepts null and the null is dropped', async ({
    request,
  }) => {
    const response = await request.post(
      '/api/openai-optional-union-output-wire',
    )
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      result: unknown
      requestBodies: Array<{
        text?: {
          format?: {
            strict?: boolean
            schema?: {
              required: Array<string>
              properties: Record<string, Record<string, unknown>>
            }
          }
        }
      }>
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.requestBodies).toHaveLength(1)
    const format = result.requestBodies[0]!.text?.format
    expect(format?.strict).toBe(true)
    expect(format?.schema?.required).toEqual([
      'title',
      'value',
      'confirmed',
      'shape',
    ])
    expect(format?.schema?.properties['value']).toEqual({
      anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }],
    })
    expect(format?.schema?.properties['confirmed']).toEqual({
      type: ['string', 'null'],
      enum: ['yes', null],
    })
    const shape = format?.schema?.properties['shape']
    expect(shape?.['anyOf']).toHaveLength(3)
    expect(shape?.['anyOf']).toContainEqual({ type: 'null' })

    expect(result.result).toEqual({
      title: 'Ship it',
      shape: { kind: 'circle' },
    })
  })
})
