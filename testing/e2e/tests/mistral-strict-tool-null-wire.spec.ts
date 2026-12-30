import { expect, test } from './fixtures'

test.describe('mistral strict tool optional fields', () => {
  test('undoes provider-added nullability before tool validation and execution', async ({
    request,
  }) => {
    const response = await request.post('/api/mistral-strict-tool-null-wire')
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      requestCount: number
      firstRequestBody: {
        tools: Array<{
          function: {
            name: string
            strict: boolean
            parameters: {
              required: Array<string>
              properties: Record<
                string,
                {
                  type?: string | Array<string>
                  enum?: Array<unknown>
                  items?: { additionalProperties?: unknown }
                }
              >
            }
          }
        }>
      }
      executedInput: Record<string, unknown>
      text: string
    }

    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    const tool = result.firstRequestBody.tools.find(
      (entry) => entry.function.name === 'ask_user',
    )
    expect(tool).toMatchObject({
      function: {
        name: 'ask_user',
        strict: true,
        parameters: {
          required: ['mode', 'question', 'options', 'nullableNote'],
          properties: {
            mode: {
              type: ['string', 'null'],
              enum: ['canary', null],
            },
            options: { type: ['array', 'null'] },
            nullableNote: { type: ['string', 'null'] },
          },
        },
      },
    })
    const saveRows = result.firstRequestBody.tools.find(
      (entry) => entry.function.name === 'save_rows',
    )
    expect(saveRows).toMatchObject({
      function: {
        strict: false,
        parameters: {
          properties: {
            rows: { items: { additionalProperties: { type: 'string' } } },
          },
        },
      },
    })
    expect(result.executedInput).toEqual({
      question: 'Which option?',
      nullableNote: null,
    })
    expect(result.requestCount).toBe(2)
    expect(result.text).toBe('Tool executed.')
  })
})
