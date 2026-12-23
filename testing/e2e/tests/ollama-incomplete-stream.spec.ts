import { test, expect } from './fixtures'

// The route is described at `src/routes/api.ollama-incomplete-stream.ts`.
test('Ollama reports a stream that ends without done', async ({ request }) => {
  const response = await request.post('/api/ollama-incomplete-stream')
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toMatchObject({
    text: 'partial',
    finishCount: 0,
    errorCount: 1,
    errorCode: 'incomplete-stream',
  })
  expect(result.startedRunId).toBe('ollama-incomplete-stream-run')
  expect(result.errorRunId).toBe(result.startedRunId)
  expect(result.events).not.toContain('RUN_FINISHED')
  expect(result.events.slice(-2)).toEqual(['TEXT_MESSAGE_END', 'RUN_ERROR'])
})
