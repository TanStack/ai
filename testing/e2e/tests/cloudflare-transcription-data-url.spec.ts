import { generateTranscription } from '@tanstack/ai'
import { createCloudflareTranscription } from '@tanstack/ai-cloudflare'
import { test, expect } from './fixtures'

test('Cloudflare Nova reads a data URL that has a codecs parameter', async () => {
  let contentType: string | null = null
  let body = ''
  const adapter = createCloudflareTranscription('@cf/deepgram/nova-3', {
    accountId: 'test-account',
    apiKey: 'test-key',
    fetch: async (input, init) => {
      const request = new Request(input, init)
      contentType = request.headers.get('content-type')
      body = await request.text()
      return Response.json({
        success: true,
        result: {
          results: {
            channels: [{ alternatives: [{ transcript: 'Good morning' }] }],
          },
        },
      })
    },
  })

  const result = await generateTranscription({
    adapter,
    threadId: 'transcription',
    audio: 'data:audio/webm;codecs=opus;base64,QUJD',
  })

  expect(result.text).toBe('Good morning')
  expect(contentType).toBe('audio/webm')
  expect(body).toBe('ABC')
})
