import { expect, test } from './fixtures'

test.describe('mistral structured output with reasoning', () => {
  test('parses the text chunk and skips the thinking chunk', async ({
    request,
  }) => {
    const response = await request.post(
      '/api/mistral-reasoning-structured-output',
    )
    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({
      ok: true,
      data: { city: 'Paris' },
      reasoningEffort: 'high',
    })
  })
})
