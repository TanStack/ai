import { test, expect } from './fixtures'

/**
 * GPT-5.x can send a commentary message before the final answer message.
 * In structured output, only the final answer is the JSON result. Normal
 * chat keeps the commentary text.
 */
test.describe('OpenAI Responses commentary message', () => {
  test('structured output uses only the final answer, normal chat keeps both', async ({
    request,
  }) => {
    const response = await request.post(
      '/api/responses-commentary-structured-output',
    )
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      structured?: unknown
      text?: string
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.structured).toEqual({ operations: 'done' })
    expect(result.text).toBe('{"operations":"[]"}{"operations":"done"}')
  })
})
