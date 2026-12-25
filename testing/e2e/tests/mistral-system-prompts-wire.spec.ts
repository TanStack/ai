import { expect, test } from './fixtures'

/**
 * An object-form `systemPrompts` entry (`{ content }`) went to Mistral as
 * the text `[object Object]`. `/api/mistral-system-prompts-wire` returns the
 * raw Mistral request body.
 */
test.describe('mistral system prompts', () => {
  test('sends the content of object-form entries', async ({ request }) => {
    const response = await request.post('/api/mistral-system-prompts-wire')
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      requestBody: { messages: Array<{ role: string; content: unknown }> }
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.requestBody.messages[0]).toEqual({
      role: 'system',
      content: 'Be concise.\nAnswer in French.',
    })
  })
})
