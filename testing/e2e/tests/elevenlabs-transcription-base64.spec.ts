import { generateTranscription } from '@tanstack/ai'
import { createElevenLabsTranscription } from '@tanstack/ai-elevenlabs'
import { test, expect } from './fixtures'

test('ElevenLabs uploads a plain base64 string as a file', async () => {
  let form = new FormData()
  const adapter = createElevenLabsTranscription('scribe_v1', 'test-key', {
    fetch: async (input, init) => {
      form = await new Request(input, init).formData()
      return Response.json({ text: 'Good morning', words: [] })
    },
  })

  const result = await generateTranscription({
    adapter,
    threadId: 'transcription',
    audio: 'QUJD',
  })

  expect(result.text).toBe('Good morning')
  expect(form.get('cloud_storage_url')).toBeNull()
  expect(await (form.get('file') as File).text()).toBe('ABC')
})
