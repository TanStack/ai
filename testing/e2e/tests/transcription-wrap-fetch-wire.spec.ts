import { test, expect } from './fixtures'

/**
 * Transcription adapters that support `wrapFetch` and reach a native aimock
 * route, which the journal records. Grok, BytePlus, and OpenRouter go
 * through custom mounts that the journal does not record. Their unit wire
 * tests cover them.
 */
const providers = ['openai', 'openai-compatible', 'groq', 'lovable']

for (const provider of providers) {
  test(`${provider} -- a generateTranscription() wrapFetch header reaches the provider`, async ({
    request,
    aimockPort,
    testId,
  }) => {
    const response = await request.post('/api/transcription-wrap-fetch-wire', {
      data: { testId, provider },
    })
    expect(response.ok()).toBe(true)

    const journal = await request.get(
      `http://127.0.0.1:${aimockPort}/v1/_requests`,
    )
    const entries = (await journal.json()) as Array<{
      headers?: Record<string, string>
    }>
    const calls = entries.filter(
      (entry) => entry.headers?.['x-test-id'] === testId,
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]?.headers?.['x-wrap-fetch']).toBe('e2e-trace')
  })
}
