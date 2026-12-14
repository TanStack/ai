import { expect, test } from './fixtures'

/**
 * An object-form `systemPrompts` entry (`{ content }`) went to the Gemini
 * Interactions API as the text `[object Object]`.
 * `/api/gemini-interactions-system-prompts-wire` returns the raw request body.
 */
test.describe('gemini interactions system prompts', () => {
  test('sends the content of object-form entries', async ({ request }) => {
    const response = await request.post(
      '/api/gemini-interactions-system-prompts-wire',
    )
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      requestBody: { system_instruction?: unknown }
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.requestBody.system_instruction).toBe(
      'Be concise.\nAnswer in French.',
    )
  })
})
