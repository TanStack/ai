import { test, expect } from './fixtures'

// The mock is `bedrockConverseStructuredOverflowMount` in global-setup.ts.
test('Bedrock Converse structuredOutput reports model_context_window_exceeded as context_overflow', async ({
  request,
}) => {
  const response = await request.post(
    '/api/bedrock-converse-structured-overflow?mode=nonstream',
  )
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toMatchObject({
    rejected: true,
    code: 'context_overflow',
  })
  // chat({ stream: false }) still calls structuredOutputStream when that
  // method exists. This must be the non-streaming method, or removing its
  // overflow guard would leave this test green.
  expect(result.message).toMatch(/\.structuredOutput:/)
  expect(result.message).toMatch(/model_context_window_exceeded/)
})

test('Bedrock Converse structuredOutputStream reports model_context_window_exceeded as context_overflow RUN_ERROR', async ({
  request,
}) => {
  const response = await request.post(
    '/api/bedrock-converse-structured-overflow?mode=stream',
  )
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toMatchObject({
    errorCode: 'context_overflow',
    usage: {
      promptTokens: 1000,
      completionTokens: 50,
      totalTokens: 1050,
    },
  })
  expect(result.errorMessage).toMatch(/model_context_window_exceeded/)
  expect(result.events).toContain('RUN_ERROR')
  expect(result.events).not.toContain('RUN_FINISHED')
})
