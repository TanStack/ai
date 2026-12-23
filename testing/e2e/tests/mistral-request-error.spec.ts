import { test, expect } from './fixtures'

// The route is described at `src/routes/api.mistral-request-error.ts`.
test('Mistral keeps the HTTP status and error body of a failed request', async ({
  request,
}) => {
  const response = await request.post('/api/mistral-request-error')
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({
    message:
      'Mistral API error 429: {"object":"error","message":"Rate limit exceeded","type":"rate_limited","param":null,"code":"1300"}',
    status: 429,
    errorType: 'rate_limited',
    rawEvent: {
      object: 'error',
      message: 'Rate limit exceeded',
      type: 'rate_limited',
      param: null,
      code: '1300',
    },
  })
})
