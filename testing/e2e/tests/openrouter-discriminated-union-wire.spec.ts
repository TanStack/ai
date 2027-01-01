import { expect, test } from './fixtures'

type RouteResult = {
  ok: boolean
  error?: string
  requestBodies: Array<Record<string, any>>
  result?: unknown
  executedInput?: unknown
  text?: string
}

async function run(
  request: { post: (url: string) => Promise<any> },
  query: string,
): Promise<RouteResult> {
  const response = await request.post(
    `/api/openrouter-discriminated-union-wire?${query}`,
  )
  expect(response.ok()).toBe(true)
  const result = (await response.json()) as RouteResult
  if (!result.ok) throw new Error(`Route failed: ${result.error}`)
  return result
}

/** The union goes out as strict anyOf variants, not `oneOf`. */
function expectStrictUnion(schema: Record<string, any>) {
  const union = schema.properties.shape
  expect(union).not.toHaveProperty('oneOf')
  expect(union.anyOf).toHaveLength(2)
  expect(union.anyOf[0]).toMatchObject({
    additionalProperties: false,
    required: ['kind', 'radius'],
    properties: { radius: { type: ['number', 'null'] } },
  })
}

/**
 * Zod writes `z.discriminatedUnion` as `oneOf`. The OpenRouter converter
 * threw on it before sending. The null the model sends for an omitted
 * optional variant field must also be dropped before validation.
 */
test.describe('openrouter — discriminated union wire shape', () => {
  test('chat completions sends structured output as anyOf', async ({
    request,
  }) => {
    const result = await run(request, 'api=chat')
    expectStrictUnion(
      result.requestBodies[0]!.response_format.json_schema.schema,
    )
    expect(result.result).toEqual({ shape: { kind: 'circle' } })
  })

  test('responses sends structured output as anyOf', async ({ request }) => {
    const result = await run(request, 'api=responses')
    expectStrictUnion(result.requestBodies[0]!.text.format.schema)
    expect(result.result).toEqual({ shape: { kind: 'circle' } })
  })

  test('responses sends a union tool input as anyOf', async ({ request }) => {
    const result = await run(request, 'api=responses&mode=tool')
    expect(result.requestBodies[0]!.tools[0]).toMatchObject({ strict: true })
    const parameters = result.requestBodies[0]!.tools[0].parameters
    expectStrictUnion(parameters)
    // An optional union can be left out: the model sends null for it.
    expect(parameters.properties.backdrop.anyOf).toHaveLength(3)
    expect(parameters.properties.backdrop.anyOf[2]).toEqual({ type: 'null' })
    expect(result.executedInput).toEqual({ shape: { kind: 'circle' } })
    expect(result.text).toBe('Drawn.')
  })
})
