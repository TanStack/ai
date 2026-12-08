import { describe, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import {
  LovableTranscriptionAdapter,
  createLovableTranscription,
} from '../src/adapters/transcription'
import type { LovableTranscriptionModel } from '../src/model-meta'

const testLogger = resolveDebugOption(false)

class TestLovableTranscriptionAdapter<
  TModel extends LovableTranscriptionModel,
> extends LovableTranscriptionAdapter<TModel> {
  spyOnTranscriptionsCreate() {
    return vi.spyOn(this.client.audio.transcriptions, 'create')
  }
}

describe('Lovable transcription adapter', () => {
  it('creates an adapter with the provided API key', () => {
    const adapter = createLovableTranscription(
      'openai/gpt-4o-mini-transcribe',
      'test-api-key',
    )
    expect(adapter).toBeInstanceOf(LovableTranscriptionAdapter)
    expect(adapter.name).toBe('lovable')
    expect(adapter.model).toBe('openai/gpt-4o-mini-transcribe')
  })

  it('sends the file with json response format by default', async () => {
    const adapter = new TestLovableTranscriptionAdapter(
      { apiKey: 'test-api-key' },
      'openai/gpt-4o-mini-transcribe',
    )
    const mockCreate = adapter
      .spyOnTranscriptionsCreate()
      .mockResolvedValueOnce({
        text: 'hello world',
      })

    const audio = new File([new Uint8Array([1, 2, 3])], 'clip.mp3', {
      type: 'audio/mpeg',
    })
    const abortSignal = new AbortController().signal
    const result = await adapter.transcribe({
      model: 'openai/gpt-4o-mini-transcribe',
      audio,
      language: 'en',
      logger: testLogger,
      abortSignal,
    })

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'openai/gpt-4o-mini-transcribe',
        file: audio,
        language: 'en',
        response_format: 'json',
      }),
      { signal: abortSignal },
    )
    expect(result.text).toBe('hello world')
  })

  it('rejects verbose_json', async () => {
    const adapter = new TestLovableTranscriptionAdapter(
      { apiKey: 'test-api-key' },
      'openai/gpt-4o-transcribe',
    )
    const mockCreate = adapter.spyOnTranscriptionsCreate()

    await expect(
      adapter.transcribe({
        model: 'openai/gpt-4o-transcribe',
        audio: new File([], 'clip.mp3', { type: 'audio/mpeg' }),
        responseFormat: 'verbose_json',
        logger: testLogger,
      }),
    ).rejects.toThrow(/only supports json and text/)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('throws when top-level and modelOptions response formats conflict', async () => {
    const adapter = new TestLovableTranscriptionAdapter(
      { apiKey: 'test-api-key' },
      'openai/gpt-4o-mini-transcribe',
    )

    await expect(
      adapter.transcribe({
        model: 'openai/gpt-4o-mini-transcribe',
        audio: new File([], 'clip.mp3', { type: 'audio/mpeg' }),
        responseFormat: 'json',
        modelOptions: { response_format: 'text' },
        logger: testLogger,
      }),
    ).rejects.toThrow(/Conflicting response formats/)
  })

  it('maps duration usage to billed seconds', async () => {
    const adapter = new TestLovableTranscriptionAdapter(
      { apiKey: 'test-api-key' },
      'openai/gpt-4o-mini-transcribe',
    )
    adapter.spyOnTranscriptionsCreate().mockResolvedValueOnce({
      text: 'hello world',
      usage: { type: 'duration', seconds: 7 },
    })

    const result = await adapter.transcribe({
      model: 'openai/gpt-4o-mini-transcribe',
      audio: new File([new Uint8Array([1, 2, 3])], 'clip.mp3', {
        type: 'audio/mpeg',
      }),
      logger: testLogger,
    })

    expect(result.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      billed: { quantity: 7, unit: 'seconds' },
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
        const adapter = new TestLovableTranscriptionAdapter(
          { apiKey: 'test-api-key' },
          'openai/gpt-4o-mini-transcribe',
        )
        const create = adapter
          .spyOnTranscriptionsCreate()
          .mockResolvedValueOnce({ text: 'hello' })

        await adapter.transcribe({
          model: 'openai/gpt-4o-mini-transcribe',
          audio,
          logger: testLogger,
        })

        const file = create.mock.calls[0]![0].file as File
        expect(file.name).toBe(name)
        expect(file.type).toBe(type)
      },
    )
  })
})
