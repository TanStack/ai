import { expect, test } from './fixtures'

test.describe('openai strict tool optional fields', () => {
  test('keeps strict records and discriminated unions and undoes provider-added nullability', async ({
    request,
  }) => {
    const response = await request.post('/api/openai-strict-tool-null-wire')
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      requestCount: number
      firstRequestBody: {
        tools: Array<{
          name: string
          strict: boolean
          parameters: {
            required: Array<string>
            properties: Record<
              string,
              {
                type?: string | Array<string>
                anyOf?: Array<unknown>
                enum?: Array<unknown>
                items?: {
                  type?: string
                  properties?: Record<string, { type?: string }>
                  required?: Array<string>
                  additionalProperties?: boolean
                }
              }
            >
          }
        }>
      }
      executedInput: Record<string, unknown>
      text: string
    }

    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    const tool = result.firstRequestBody.tools.find(
      ({ name }) => name === 'ask_user',
    )
    expect(tool).toMatchObject({
      strict: true,
      parameters: {
        required: [
          'mode',
          'question',
          'options',
          'nullableNote',
          'labels',
          'filter',
        ],
        properties: {
          mode: {
            type: ['string', 'null'],
            enum: ['canary', null],
          },
          options: { type: ['array', 'null'] },
          nullableNote: { type: ['string', 'null'] },
          labels: {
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
          },
          filter: {
            anyOf: [
              { properties: { type: { const: 'TEXT' } } },
              { properties: { type: { const: 'DATE' } } },
            ],
          },
        },
      },
    })
    expect(JSON.stringify(tool)).not.toContain('oneOf')
    expect(result.executedInput).toEqual({
      question: 'Which option?',
      nullableNote: null,
      labels: { env: 'prod' },
      filter: { type: 'TEXT', value: 'tokyo' },
    })
    expect(result.requestCount).toBe(2)
    expect(result.text).toBe('Tool executed.')
  })

  test('a compatible provider can omit optional filters and send a record as an object', async ({
    request,
  }) => {
    const response = await request.post('/api/openai-strict-tool-null-wire', {
      data: { strictTools: false },
    })
    expect(response.ok()).toBe(true)
    expect(await response.json()).toMatchObject({
      ok: true,
      firstRequestBody: {
        tools: [
          {
            strict: false,
            parameters: {
              required: ['question', 'nullableNote', 'labels', 'filter'],
              properties: {
                mode: { type: 'string' },
                labels: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                },
              },
            },
          },
        ],
      },
      executedInput: {
        question: 'Which option?',
        nullableNote: null,
        labels: { env: 'prod' },
        filter: { type: 'TEXT', value: 'tokyo' },
      },
      text: 'Tool executed.',
    })
  })

  test('undoes a strict null on an approved resume when repair is off', async ({
    request,
  }) => {
    const response = await request.post('/api/openai-strict-tool-null-wire', {
      data: { resume: true },
    })
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      toolError?: string
      executedInput: Record<string, unknown>
    }
    if (!result.ok) {
      throw new Error(result.toolError ?? result.error ?? 'Route failed')
    }
    expect(result.executedInput).toEqual({
      destination: 'Tokyo',
      note: null,
    })
  })
})
