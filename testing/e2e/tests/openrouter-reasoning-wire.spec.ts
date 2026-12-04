import { test, expect } from './fixtures'

type JournalEntry = {
  headers?: Record<string, string>
  body: {
    model?: string
    reasoning?: Record<string, unknown>
  } | null
}

test.describe('openrouter — reasoning wire format', () => {
  for (const scenario of ['disabled', 'empty', 'terra'] as const) {
    test(`${scenario} reasoning is normalized on the wire (#1006)`, async ({
      request,
      aimockPort,
      testId,
    }) => {
      const response = await request.post(
        `/api/openrouter-reasoning-wire?testId=${encodeURIComponent(testId)}&scenario=${scenario}`,
      )
      expect(response.ok()).toBe(true)
      expect(((await response.json()) as { ok: boolean }).ok).toBe(true)

      const journalResponse = await request.get(
        `http://127.0.0.1:${aimockPort}/v1/_requests`,
      )
      const entries = (await journalResponse.json()) as Array<JournalEntry>
      const captured = entries.find(
        (entry) => entry.headers?.['x-test-id'] === testId,
      )
      expect(captured).toBeDefined()
      expect(captured?.body).toEqual(expect.any(Object))

      if (scenario === 'disabled') {
        expect(captured?.body?.reasoning).toEqual({ effort: 'none' })
      } else if (scenario === 'terra') {
        expect(captured?.body?.model).toBe('openai/gpt-6.1-terra')
        expect(captured?.body?.reasoning).toEqual({ effort: 'low' })
      } else {
        expect(captured?.body).not.toHaveProperty('reasoning')
      }
    })
  }
})
