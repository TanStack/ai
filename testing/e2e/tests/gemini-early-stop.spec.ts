import { test, expect } from './fixtures'

/**
 * A consumer that stops reading a Gemini chat early must close the HTTP
 * request. Otherwise Gemini keeps generating, and billing, a reply that
 * nobody reads.
 */
test.describe('gemini — consumer stops early', () => {
  for (const signal of ['0', '1']) {
    test(`the request to Gemini is closed (abort controller: ${signal})`, async ({
      request,
    }) => {
      const res = await request.post(`/api/gemini-early-stop?signal=${signal}`)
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
  }
})
