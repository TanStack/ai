import { test, expect } from './fixtures'

// The route is described at `src/routes/api.ollama-request-error.ts`.
test('Ollama keeps the HTTP status of a failed request', async ({
  request,
}) => {
  const response = await request.post('/api/ollama-request-error')
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({
    message: "model 'nope' not found",
    status: 404,
  })
})
