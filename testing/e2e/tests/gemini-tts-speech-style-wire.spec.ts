import { generateSpeech } from '@tanstack/ai'
import { createGeminiSpeech } from '@tanstack/ai-gemini'
import { test, expect } from './fixtures'
import type { GeminiTTSConfig } from '@tanstack/ai-gemini'

// @google/genai 2.23.0 and later have `httpOptions.fetch`. The repo installs
// 2.10.0, whose `HttpOptions` type does not have it yet.
type HttpOptionsWithFetch = NonNullable<GeminiTTSConfig['httpOptions']> & {
  fetch: typeof fetch
}

/**
 * `modelOptions.speechMetadata` goes out on the Gemini TTS text part. The
 * custom `fetch` records the request body, then sends the request on to the
 * aimock Gemini TTS mount.
 */
test('gemini -- tts sends speechMetadata.style on the text part', async ({
  testId,
  aimockPort,
}) => {
  const bodies: Array<unknown> = []
  const httpOptions: HttpOptionsWithFetch = {
    baseUrl: `http://127.0.0.1:${aimockPort}`,
    headers: { 'X-Test-Id': testId },
    fetch: async (input, init) => {
      const request = new Request(input, init)
      bodies.push(JSON.parse(await request.clone().text()))
      return fetch(request)
    },
  }

  const result = await generateSpeech({
    threadId: testId,
    adapter: createGeminiSpeech('gemini-3.1-flash-tts-preview', 'e2e-dummy', {
      httpOptions,
    }),
    text: 'Did you hear that?',
    modelOptions: { speechMetadata: { style: 'whispered, nervous' } },
  })

  expect(result.format).toBe('wav')
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: 'Did you hear that?',
            speechMetadata: { style: 'whispered, nervous' },
          },
        ],
      },
    ],
  })
})
