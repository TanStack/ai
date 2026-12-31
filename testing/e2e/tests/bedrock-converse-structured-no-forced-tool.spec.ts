import { test, expect } from './fixtures'

// The mock is `bedrockConverseStructuredNoForcedToolMount` in global-setup.ts.
test('Bedrock Converse structured output works on a Claude model that rejects a forced tool', async ({
  request,
}) => {
  const response = await request.post(
    '/api/bedrock-converse-structured-no-forced-tool',
  )
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({
    streamed: { answer: 'Paris' },
    error: '',
    result: { answer: 'Paris' },
  })
})
