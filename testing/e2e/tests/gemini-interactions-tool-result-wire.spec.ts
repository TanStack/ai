import { expect, test } from './fixtures'

/**
 * A chat that continued from `previous_interaction_id` and then called a tool
 * sent the tool result to the old interaction, not to the one that asked.
 * `/api/gemini-interactions-tool-result-wire` returns the raw request bodies.
 */
test.describe('gemini interactions tool result', () => {
  test('goes to the interaction that made the call', async ({ request }) => {
    const response = await request.post(
      '/api/gemini-interactions-tool-result-wire',
    )
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      requestBodies: Array<{ previous_interaction_id?: string; input: unknown }>
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(
      result.requestBodies.map((body) => body.previous_interaction_id),
    ).toEqual(['int_start', 'int_call'])
    expect(result.requestBodies[1]?.input).toMatchObject([
      { type: 'function_result', call_id: 'call_1' },
    ])
  })
})
