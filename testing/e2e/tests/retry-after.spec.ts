import { test, expect } from './fixtures'

/**
 * aimock answers `[retry-after]` with a 429 and `Retry-After: 7`. The adapter
 * reads the header, and the `RUN_ERROR` that `chat()` yields carries the wait
 * as `metadata.tanstack.retryAfterMs`.
 */
for (const api of [
  'anthropic',
  'openai-responses',
  'openai-chat-completions',
] as const) {
  test.describe(`${api} — 429 with retry-after`, () => {
    test('RUN_ERROR carries retryAfterMs', async ({ request }) => {
      const res = await request.post(`/api/retry-after?api=${api}`)
      expect(res.ok()).toBe(true)

      const { ok, runError, error } = (await res.json()) as {
        ok: boolean
        error?: string
        runError?: { message?: string; retryAfterMs?: number }
      }

      expect(error ?? null).toBeNull()
      expect(ok).toBe(true)
      expect(runError?.retryAfterMs).toBe(7000)
    })

    if (api === 'openai-responses' || api === 'openai-chat-completions') {
      test('structuredOutputStream RUN_ERROR carries retryAfterMs and status', async ({
        request,
      }) => {
        const res = await request.post(
          `/api/retry-after?api=${api}&mode=structured`,
        )
        expect(res.ok()).toBe(true)

        const { ok, runError, error } = (await res.json()) as {
          ok: boolean
          error?: string
          runError?: {
            message?: string
            status?: number
            retryAfterMs?: number
          }
        }

        expect(error ?? null).toBeNull()
        expect(ok).toBe(true)
        expect(runError?.retryAfterMs).toBe(7000)
        expect(runError?.status).toBe(429)
      })
    }
  })
}

/**
 * `chat({ retry })`: aimock answers `[chat-retry]` with a 429 and
 * `Retry-After: 1` first, then with text. `chat()` waits and calls the model
 * again, so the stream has the text and no `RUN_ERROR`.
 */
test('chat({ retry }) calls the model again after a 429', async ({
  request,
  testId,
}) => {
  const res = await request.post(
    `/api/retry-after?mode=retry&testId=${encodeURIComponent(testId)}`,
  )
  expect(res.ok()).toBe(true)

  const { types, text } = (await res.json()) as {
    types: Array<string>
    text: string
  }

  expect(types).not.toContain('RUN_ERROR')
  expect(types.filter((t) => t === 'RUN_STARTED')).toHaveLength(1)
  expect(types).toContain('RUN_FINISHED')
  expect(text).toBe('hello after the wait')
})
