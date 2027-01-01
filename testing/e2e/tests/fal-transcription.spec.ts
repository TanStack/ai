import { generateTranscription } from '@tanstack/ai'
import { falTranscription } from '@tanstack/ai-fal'
import { test, expect } from './fixtures'

test('fal Turbo returns the transcript from the completed job', async () => {
  const replies = [
    { request_id: 'speech' },
    { status: 'COMPLETED' },
    { output: 'Good morning', partial: false },
  ]
  const adapter = falTranscription('fal-ai/speech-to-text/turbo', {
    apiKey: 'test-key',
    fetch: async () => Response.json(replies.shift()),
  })

  const result = await generateTranscription({
    adapter,
    threadId: 'transcription',
    audio: 'https://example.invalid/sample.wav',
  })

  expect(result.text).toBe('Good morning')
})
