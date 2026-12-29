import { test, expect } from './fixtures'

/**
 * Ollama sends text its parsers held back (it looked like a tool call or a
 * think tag) on the final `done: true` chunk. That text must reach the
 * application, and the text message must end before the run finishes.
 */
test.describe('ollama — text on the done chunk', () => {
  for (const scenario of ['only-done', 'split'] as const) {
    test(`keeps the text (${scenario})`, async ({ request }) => {
      const res = await request.post('/api/ollama-done-chunk-content', {
        data: { scenario },
      })
      expect(res.ok()).toBe(true)

      const { ok, runError, finishReason, text, types, error } =
        (await res.json()) as {
          ok: boolean
          error?: string
          runError?: { code?: string }
          finishReason?: string
          text?: string
          types?: Array<string>
        }

      expect(error ?? null).toBeNull()
      expect(ok).toBe(true)
      expect(runError).toBeUndefined()
      expect(text).toBe('Sure, {not a call}')
      expect(finishReason).toBe('stop')

      const order = types ?? []
      expect(order.indexOf('TEXT_MESSAGE_START')).toBeGreaterThan(-1)
      expect(order.lastIndexOf('TEXT_MESSAGE_CONTENT')).toBeLessThan(
        order.indexOf('TEXT_MESSAGE_END'),
      )
      expect(order.indexOf('TEXT_MESSAGE_END')).toBeLessThan(
        order.indexOf('RUN_FINISHED'),
      )
    })
  }

  test('sends the thinking of a chunk before its text', async ({ request }) => {
    const res = await request.post('/api/ollama-done-chunk-content', {
      data: { scenario: 'thinking' },
    })
    expect(res.ok()).toBe(true)

    const { ok, text, types } = (await res.json()) as {
      ok: boolean
      text?: string
      types?: Array<string>
    }
    expect(ok).toBe(true)
    expect(text).toBe('Sure, {not a call}')

    const order = types ?? []
    expect(order.indexOf('REASONING_MESSAGE_CONTENT')).toBeGreaterThan(-1)
    expect(order.indexOf('REASONING_END')).toBeGreaterThan(-1)
    expect(order.indexOf('REASONING_END')).toBeLessThan(
      order.indexOf('TEXT_MESSAGE_START'),
    )
  })
})
