import { test, expect } from './fixtures'

/**
 * An OpenRouter Responses stream that hits `max_output_tokens` ends with
 * `response.incomplete`. It must end the run like a `length` cutoff:
 * `RUN_FINISHED` with usage, `onFinish` with `finishReason: 'length'`, no
 * `RUN_ERROR`, and the text shown once, also when it is only on the terminal
 * event. Same check as `responses-incomplete.spec.ts` for OpenAI.
 */
test.describe('openrouter responses — max_output_tokens stop', () => {
  for (const source of ['deltas', 'terminal-only'] as const) {
    test(`ends with RUN_FINISHED length and keeps the text (${source})`, async ({
      request,
    }) => {
      const res = await request.post('/api/openrouter-responses-incomplete', {
        data: { source },
      })
      expect(res.ok()).toBe(true)

      const { ok, error, terminal, hooks, text } = (await res.json()) as {
        ok: boolean
        error?: string
        terminal?: { type: string; usage?: Record<string, unknown> }
        hooks: Array<string>
        text: string
      }

      expect(error ?? null).toBeNull()
      expect(ok).toBe(true)
      expect(terminal?.type).toBe('RUN_FINISHED')
      expect(terminal?.usage).toMatchObject({
        promptTokens: 19,
        completionTokens: 16,
        totalTokens: 35,
      })
      expect(hooks).toEqual(['onFinish:length'])
      expect(text).toBe('1, 2, 3, 4, 5, 6, 7, 8')
    })
  }
})
