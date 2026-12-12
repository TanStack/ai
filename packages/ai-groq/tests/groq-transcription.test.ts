import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createGroqTranscription } from '../src/adapters/transcription'

const testLogger = resolveDebugOption(false)

describe('Groq transcription usage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reports the verbose_json duration as billed seconds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ text: 'hello world', language: 'en', duration: 7.5 }),
      ),
    )
    const adapter = createGroqTranscription('whisper-large-v3', 'test-api-key')

    const result = await adapter.transcribe({
      model: 'whisper-large-v3',
      audio: new ArrayBuffer(8),
      logger: testLogger,
    })

    expect(result.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      billed: { quantity: 7.5, unit: 'seconds' },
    })
  })

  describe('the file name of an upload', () => {
    const bytes = Uint8Array.from([1, 2, 3])

    it.each([
      [
        'a Blob of type audio/mp4',
        new Blob([bytes], { type: 'audio/mp4' }),
        'audio.mp4',
        'audio/mp4',
      ],
      [
        'a Blob of type audio/webm;codecs=opus',
        new Blob([bytes], { type: 'audio/webm;codecs=opus' }),
        'audio.webm',
        'audio/webm;codecs=opus',
      ],
      [
        'a Blob of type audio/wav',
        new Blob([bytes], { type: 'audio/wav' }),
        'audio.wav',
        'audio/wav',
      ],
      ['a Blob with no type', new Blob([bytes]), 'audio.mp3', 'audio/mpeg'],
      [
        'an audio/mpeg data URL',
        'data:audio/mpeg;base64,AQID',
        'audio.mp3',
        'audio/mpeg',
      ],
      [
        'an audio/x-m4a data URL',
        'data:audio/x-m4a;base64,AQID',
        'audio.m4a',
        'audio/x-m4a',
      ],
    ])(
      'names the upload of %s after its type',
      async (_, audio, name, type) => {
        const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
          Response.json({ text: 'hello', language: 'en', duration: 1 }),
        )
        vi.stubGlobal('fetch', fetchMock)
        const adapter = createGroqTranscription(
          'whisper-large-v3',
          'test-api-key',
        )

        await adapter.transcribe({
          model: 'whisper-large-v3',
          audio,
          logger: testLogger,
        })

        const form = fetchMock.mock.calls[0]![1]!.body as FormData
        const file = form.get('file') as File
        expect(file.name).toBe(name)
        expect(file.type).toBe(type)
      },
    )
  })
})
