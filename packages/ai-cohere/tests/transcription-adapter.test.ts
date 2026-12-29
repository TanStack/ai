import { generateTranscription } from '@tanstack/ai'
import { expect, it, vi } from 'vitest'
import { createCohereTranscription } from '../src'

it('uploads audio to Transcribe 2 Nano and returns word timings', async () => {
  const words = [{ word: 'Hello', start: 0, end: 0.4 }]
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    expect(request.url).toBe('https://cohere.test/v2/audio/transcriptions')
    expect(request.headers.get('authorization')).toBe('Bearer test-key')
    expect(request.headers.get('x-gateway')).toBe('test')
    const form = await request.formData()
    expect(form.get('model')).toBe('cohere-transcribe-2.0-nano')
    expect(form.get('language')).toBe('auto')
    expect(form.get('response_format')).toBe('verbose_json')
    expect(form.get('timestamp_granularities[]')).toBe('word')
    expect(form.get('transcript_mode')).toBe('clean')
    expect(form.get('temperature')).toBe('0')
    const file = form.get('file')
    expect(file).toBeInstanceOf(File)
    if (!(file instanceof File)) throw new Error('Missing upload')
    expect(file.name).toBe('audio.wav')
    expect(file.type).toBe('audio/wav')
    expect(await file.text()).toBe('Hello')
    return Response.json({
      text: 'Hello',
      language: 'en',
      duration: 0.4,
      words,
    })
  })

  const result = await generateTranscription({
    adapter: createCohereTranscription(
      'cohere-transcribe-2.0-nano',
      'test-key',
      {
        baseUrl: 'https://cohere.test/',
        headers: { 'X-Gateway': 'test', 'content-type': 'application/json' },
        defaultModelOptions: { transcriptMode: 'verbatim' },
      },
    ),
    threadId: 'cohere-transcription-test',
    audio: 'data:audio/wav;base64,SGVsbG8=',
    modelOptions: {
      timestampGranularities: ['word'],
      transcriptMode: 'clean',
      temperature: 0,
    },
    wrapFetch: () => send,
  })
  expect(send).toHaveBeenCalledOnce()
  expect(result).toMatchObject({
    model: 'cohere-transcribe-2.0-nano',
    text: 'Hello',
    language: 'en',
    duration: 0.4,
    words,
  })
})

it('preserves a named file and returns a text-only response', async () => {
  const result = await generateTranscription({
    adapter: createCohereTranscription('cohere-transcribe-2.0', 'test-key'),
    threadId: 'cohere-transcription-test',
    audio: new File(['Hello'], 'recording.flac', { type: 'audio/flac' }),
    language: 'fr',
    responseFormat: 'json',
    wrapFetch: () => async (input, init) => {
      const form = await new Request(input, init).formData()
      expect(form.get('language')).toBe('fr')
      expect(form.get('response_format')).toBe('json')
      expect(form.get('file')).toMatchObject({ name: 'recording.flac' })
      return Response.json({ text: 'Bonjour' })
    },
  })
  expect(result).toMatchObject({ text: 'Bonjour', language: 'fr' })
  expect(result.words).toBeUndefined()
})

it.each([
  [() => new Response('Invalid file', { status: 400 }), /400 Invalid file/],
  [() => Response.json({ text: null }), /unexpected shape/],
])('rejects invalid provider responses', async (response, message) => {
  await expect(
    generateTranscription({
      adapter: createCohereTranscription('cohere-transcribe-2.0', 'test-key'),
      threadId: 'cohere-transcription-test',
      audio: 'SGVsbG8=',
      wrapFetch: () => async () => response(),
    }),
  ).rejects.toThrow(message)
})
