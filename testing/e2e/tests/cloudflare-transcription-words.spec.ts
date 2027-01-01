import { generateTranscription } from '@tanstack/ai'
import { createCloudflareTranscription } from '@tanstack/ai-cloudflare'
import { test, expect } from './fixtures'

test('Cloudflare Whisper Turbo returns the word timings from its segments', async () => {
  const adapter = createCloudflareTranscription(
    '@cf/openai/whisper-large-v3-turbo',
    {
      accountId: 'test-account',
      apiKey: 'test-key',
      fetch: async () =>
        Response.json({
          success: true,
          result: {
            text: 'Good morning',
            segments: [
              {
                start: 0,
                end: 0.9,
                text: ' Good morning',
                words: [
                  { word: ' Good', start: 0, end: 0.4 },
                  { word: ' morning', start: 0.4, end: 0.9 },
                ],
              },
            ],
          },
        }),
    },
  )

  const result = await generateTranscription({
    adapter,
    threadId: 'transcription',
    audio: 'QUJD',
  })

  expect(result.words).toEqual([
    { word: 'Good', start: 0, end: 0.4 },
    { word: 'morning', start: 0.4, end: 0.9 },
  ])
})
