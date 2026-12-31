import { test, expect } from './fixtures'

// The mock is `bedrockConverseErrorMount` in global-setup.ts.
test('Bedrock Converse reports the AWS error type, status and request id', async ({
  request,
}) => {
  const response = await request.post('/api/bedrock-converse-error')
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({
    message: 'The provided model identifier is invalid.',
    errorType: 'ValidationException',
    status: 400,
    requestId: 'req-e2e-bedrock-1',
  })
})
