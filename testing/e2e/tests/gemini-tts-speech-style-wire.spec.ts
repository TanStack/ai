import { generateSpeech } from '@tanstack/ai'
import { createGeminiSpeech } from '@tanstack/ai-gemini'
import { test, expect } from './fixtures'
import type { GeminiTTSConfig } from '@tanstack/ai-gemini'

// @google/genai 2.23.0 and later have `httpOptions.fetch`. The repo installs
// 2.10.0, whose `HttpOptions` type does not have it yet.
type HttpOptionsWithFetch = NonNullable<GeminiTTSConfig['httpOptions']> & {
  fetch: typeof fetch
}

/** A gemini-3.8-flash-tts adapter whose `fetch` records each request body. */
function recordingAdapter(aimockPort: number, testId: string) {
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
  const adapter = createGeminiSpeech('gemini-3.8-flash-tts', 'e2e-dummy', {
    httpOptions,
  })
  return { adapter, bodies }
}

test.describe('gemini -- tts speech style', () => {
  test('sends speechMetadata.style on the text part', async ({
    testId,
    aimockPort,
  }) => {
    const { adapter, bodies } = recordingAdapter(aimockPort, testId)

    const result = await generateSpeech({
      threadId: testId,
      adapter,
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

  test('rejects a dialogue on gemini-3.8-flash-tts before any request', async ({
    testId,
    aimockPort,
  }) => {
    const { adapter, bodies } = recordingAdapter(aimockPort, testId)

    await expect(
      generateSpeech({
        threadId: testId,
        adapter,
        turns: [
          { text: 'hello', voice: 'Puck' },
          { text: 'hi', voice: 'Kore' },
        ],
      }),
    ).rejects.toThrow('gemini cannot generate dialogue')
    expect(adapter.capabilities).toEqual({})
    expect(bodies).toHaveLength(0)
  })
})
