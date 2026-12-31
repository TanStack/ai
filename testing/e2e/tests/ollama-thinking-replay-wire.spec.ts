import { test, expect } from './fixtures'

/** See `api.ollama-thinking-replay-wire.ts` for the scripted stream. */
test.describe('ollama — thinking sent back on the wire', () => {
  test('the step after a tool call carries the thinking of the step before', async ({
    request,
  }) => {
    const response = await request.post('/api/ollama-thinking-replay-wire')
    expect(response.ok()).toBe(true)
    const { bodies } = (await response.json()) as {
      bodies: Array<{ messages: Array<Record<string, unknown>> }>
    }

    expect(bodies).toHaveLength(2)
    expect(bodies[1]!.messages[1]).toMatchObject({
      role: 'assistant',
      thinking:
        'The user wants the weather. I will call get_weather for Paris.',
    })
  })
})
