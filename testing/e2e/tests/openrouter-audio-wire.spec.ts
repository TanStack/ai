import { test, expect } from './fixtures'

test('OpenRouter chat endpoints serialize recorded WAV audio', async ({
  request,
}) => {
  const response = await request.post('/api/openrouter-audio-wire')
  expect(response.ok()).toBe(true)
  const { requests, results } = await response.json()
  expect(requests).toHaveLength(2)
  expect(results).toHaveLength(2)
  for (const events of results) {
    expect(events).toContain('RUN_FINISHED')
    expect(events).not.toContain('RUN_ERROR')
  }
  for (const body of requests) {
    const part = (body.messages ?? body.input)[0].content[0]
    expect(part.input_audio).toEqual({ data: 'AQIDBA==', format: 'wav' })
  }
})
