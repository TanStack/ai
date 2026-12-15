import { test, expect } from './fixtures'

// The mock is `bedrockConverseIncompleteStreamMount` in global-setup.ts.
test('Bedrock Converse reports a stream that ends without messageStop', async ({
  request,
}) => {
  const response = await request.post(
    '/api/bedrock-converse-incomplete-stream?scenario=cut',
  )
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toMatchObject({
    text: 'partial',
    finishCount: 0,
    errorCount: 1,
    errorCode: 'incomplete-stream',
  })
  expect(result.events.at(-1)).toBe('RUN_ERROR')
  expect(result.events).not.toContain('RUN_FINISHED')
  expect(result.events).not.toContain('TOOL_CALL_END')
})

test('Bedrock Converse still finishes a complete stream', async ({
  request,
}) => {
  const response = await request.post(
    '/api/bedrock-converse-incomplete-stream?scenario=complete',
  )
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toMatchObject({
    text: 'partial',
    finishCount: 1,
    errorCount: 0,
  })
  expect(result.events).toContain('TOOL_CALL_END')
  expect(result.events.at(-1)).toBe('RUN_FINISHED')
})
