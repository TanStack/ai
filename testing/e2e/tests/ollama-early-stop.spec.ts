import { test, expect } from './fixtures'

/**
 * A consumer that stops reading an Ollama chat early must close the HTTP
 * request, so Ollama can tell that nobody reads the rest of the reply.
 */
test.describe('ollama — consumer stops early', () => {
  test('the request to Ollama is closed', async ({ request }) => {
    const res = await request.post('/api/ollama-early-stop')
    expect(res.ok()).toBe(true)

    const { ok, requestClosed, error } = (await res.json()) as {
      ok: boolean
      error?: string
      requestClosed?: boolean
    }

    expect(error ?? null).toBeNull()
    expect(ok).toBe(true)
    expect(requestClosed).toBe(true)
  })
})
