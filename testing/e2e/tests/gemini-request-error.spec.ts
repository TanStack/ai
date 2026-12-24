import { test, expect } from './fixtures'

// The route is described at `src/routes/api.gemini-request-error.ts`.
test('Gemini keeps the HTTP status of a failed request', async ({
  request,
}) => {
  const response = await request.post('/api/gemini-request-error')
  expect(response.ok()).toBe(true)
  const { chat, interactions } = await response.json()
  for (const result of [chat, interactions]) {
    expect(result.status).toBe(429)
    expect(result.message).toContain('Resource has been exhausted')
  }
})
