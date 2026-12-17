import { test, expect } from './fixtures'

test('Gemini counts built-in tool-use prompt tokens as input', async ({
  request,
}) => {
  const response = await request.post('/api/gemini-tool-use-usage')
  expect(response.ok()).toBe(true)
  const { usage } = await response.json()
  expect(usage).toMatchObject({
    promptTokens: 120,
    completionTokens: 50,
    totalTokens: 170,
  })
})
