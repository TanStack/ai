import { test, expect } from './fixtures'

/**
 * A streamed OpenRouter Responses refusal opens with an empty refusal part,
 * then sends its words as deltas and in `response.refusal.done`. The run must
 * end with the words of the refusal, not "Refused without explanation".
 *
 * aimock has no Responses refusal events, so `/api/openrouter-responses-incomplete`
 * serves the SSE fixture via its in-process `HTTPClient` fetcher when `source`
 * is `'refusal'`.
 */
test.describe('openrouter responses: streamed refusal', () => {
  test('ends with RUN_ERROR that carries the words of the refusal', async ({
    request,
  }) => {
    const res = await request.post('/api/openrouter-responses-incomplete', {
      data: { source: 'refusal' },
    })
    expect(res.ok()).toBe(true)

    const { ok, error, terminal, hooks } = (await res.json()) as {
      ok: boolean
      error?: string
      terminal?: Record<string, unknown>
      hooks: Array<string>
    }

    expect(error ?? null).toBeNull()
    expect(ok).toBe(true)
    expect(terminal).toEqual({
      type: 'RUN_ERROR',
      code: 'refusal',
      message: "I'm sorry, I can't help with that.",
      usage: {
        promptTokens: 12,
        completionTokens: 9,
        totalTokens: 21,
        completionTokensDetails: { reasoningTokens: 0 },
      },
    })
    expect(hooks).toEqual(['onError'])
  })
})
