import { test, expect } from './fixtures'

// The route is described at `src/routes/api.mistral-incomplete-stream.ts`.
test('Mistral reports a stream that ends without a finish_reason', async ({
  request,
}) => {
  const response = await request.post('/api/mistral-incomplete-stream')
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toMatchObject({
    text: 'partial',
    finishCount: 0,
    errorCount: 1,
    errorCode: 'incomplete-stream',
  })
  expect(result.events).not.toContain('RUN_FINISHED')
  expect(result.events.at(-1)).toBe('RUN_ERROR')
})
