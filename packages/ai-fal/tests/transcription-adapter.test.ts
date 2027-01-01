import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateTranscription } from '@tanstack/ai'

import { falTranscription } from '../src/adapters/transcription'
import { recordBillableUnitsFromResponse } from '../src/utils/billing'

function seedBillableUnits(requestId: string, units: string) {
  recordBillableUnitsFromResponse(
    new Response(null, {
      headers: {
        'x-fal-request-id': requestId,
        'x-fal-billable-units': units,
      },
    }),
  )
}

// Declare mocks at module level
let mockSubscribe: any
let mockConfig: any

// Mock the fal.ai client
vi.mock('../src/client', () => {
  return {
    createFalClient: (...args: Array<unknown>) => {
      mockConfig(...args)
      return {
        subscribe: (...args: Array<unknown>) => mockSubscribe(...args),
      }
    },
  }
})

const createAdapter = () =>
  falTranscription('fal-ai/whisper', { apiKey: 'test-key' })

describe('Fal Transcription Adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSubscribe = vi.fn()
    mockConfig = vi.fn()
  })

  it.each([
    [{ text: 0, output: 'Hello' }, 'Hello'],
    [{ text: '', output: 'Hello' }, ''],
    [{ output: {} }, ''],
  ])('selects a string transcript from %o', async (data, expected) => {
    mockSubscribe.mockResolvedValueOnce({ data, requestId: 'speech' })

    const result = await generateTranscription({
      adapter: createAdapter(),
      threadId: 'thread-1',
      audio: 'https://example.com/audio.mp3',
    })

    expect(result.text).toBe(expected)
  })

  it('transcribes audio URL with correct API call', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        text: 'Hello, this is a test transcription.',
        chunks: [
          {
            text: 'Hello, this is a test transcription.',
            timestamp: [0.0, 2.5],
          },
        ],
      },
      requestId: 'req-transcription-123',
    })

    const adapter = createAdapter()

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: 'https://example.com/audio.mp3',
    })

    expect(mockSubscribe).toHaveBeenCalledTimes(1)

    const [model, options] = mockSubscribe.mock.calls[0]!
    expect(model).toBe('fal-ai/whisper')
    expect(options.input).toMatchObject({
      audio_url: 'https://example.com/audio.mp3',
    })

    expect(result.text).toBe('Hello, this is a test transcription.')
    expect(result.model).toBe('fal-ai/whisper')
    expect(result.segments).toHaveLength(1)
    expect(result.segments![0]).toMatchObject({
      id: 0,
      start: 0.0,
      end: 2.5,
      text: 'Hello, this is a test transcription.',
    })
  })

  it('converts data URL strings to Blob so fal auto-uploads them', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: { text: 'Hi.' },
      requestId: 'req-data-url-1',
    })

    const adapter = createAdapter()

    // small well-formed base64 "audio" payload — contents don't matter, we
    // only care that the adapter routes it through Blob rather than passing
    // the data URL string straight to fal (which would 422).
    const audioDataUrl = `data:audio/webm;base64,${btoa('fake-audio')}`

    await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: audioDataUrl,
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input.audio_url).toBeInstanceOf(Blob)
    expect((options.input.audio_url as Blob).type).toBe('audio/webm')
  })

  it('passes http URL strings through unchanged', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: { text: 'Hi.' },
      requestId: 'req-http-1',
    })

    const adapter = createAdapter()

    await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: 'https://example.com/audio.mp3',
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input.audio_url).toBe('https://example.com/audio.mp3')
  })

  it('handles ArrayBuffer input by converting to Blob', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        text: 'Transcribed text.',
      },
      requestId: 'req-123',
    })

    const adapter = createAdapter()
    const audioBuffer = new ArrayBuffer(16)

    await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: audioBuffer,
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input.audio_url).toBeInstanceOf(Blob)
  })

  it('maps chunks to segments with timestamps', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        text: 'First sentence. Second sentence.',
        chunks: [
          { text: 'First sentence.', timestamp: [0.0, 1.5] },
          {
            text: 'Second sentence.',
            timestamp: [1.5, 3.0],
            speaker: 'speaker_1',
          },
        ],
      },
      requestId: 'req-123',
    })

    const adapter = createAdapter()

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: 'https://example.com/audio.mp3',
    })

    expect(result.segments).toHaveLength(2)
    expect(result.segments![0]).toMatchObject({
      id: 0,
      start: 0.0,
      end: 1.5,
      text: 'First sentence.',
    })
    expect(result.segments![1]).toMatchObject({
      id: 1,
      start: 1.5,
      end: 3.0,
      text: 'Second sentence.',
      speaker: 'speaker_1',
    })
  })

  it('passes language and model options', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        text: 'Bonjour.',
        language: 'fr',
      },
      requestId: 'req-123',
    })

    const adapter = createAdapter()

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: 'https://example.com/audio.mp3',
      language: 'fr',
      modelOptions: {
        task: 'transcribe',
      } as any,
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input).toMatchObject({
      language: 'fr',
      task: 'transcribe',
    })

    expect(result.language).toBe('fr')
  })

  it('extracts language from inferred_languages', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        text: 'Hello.',
        inferred_languages: ['en', 'fr'],
      },
      requestId: 'req-123',
    })

    const adapter = createAdapter()

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: 'https://example.com/audio.mp3',
    })

    expect(result.language).toBe('en')
  })

  it('configures client with API key', () => {
    falTranscription('fal-ai/whisper', { apiKey: 'my-api-key' })

    expect(mockConfig).toHaveBeenCalledWith({
      credentials: 'my-api-key',
      fetch: expect.any(Function),
    })
  })

  it('configures client with proxy URL and credentials when both provided', () => {
    falTranscription('fal-ai/whisper', {
      apiKey: 'my-api-key',
      proxyUrl: '/api/fal/proxy',
    })

    expect(mockConfig).toHaveBeenCalledWith({
      credentials: 'my-api-key',
      fetch: expect.any(Function),
      proxyUrl: '/api/fal/proxy',
    })
  })

  it('skips chunks with null timestamps', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        text: 'One. Two. Three.',
        chunks: [
          { text: 'One.', timestamp: [0.0, 1.0] },
          { text: 'Two.', timestamp: null },
          { text: 'Three.', timestamp: [2.0, 3.0] },
        ],
      },
      requestId: 'req-null-ts-1',
    })

    const adapter = createAdapter()

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: 'https://example.com/audio.mp3',
    })

    expect(result.segments).toHaveLength(2)
    expect(result.segments![0]).toMatchObject({
      text: 'One.',
      start: 0.0,
      end: 1.0,
    })
    expect(result.segments![1]).toMatchObject({
      text: 'Three.',
      start: 2.0,
      end: 3.0,
    })
  })

  it('skips chunks with malformed timestamp arrays', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        text: 'Only.',
        chunks: [
          { text: 'Only.', timestamp: [1.0, 2.0] },
          { text: 'Bad1', timestamp: [1.0] },
          { text: 'Bad2', timestamp: [null, 2.0] },
        ],
      },
      requestId: 'req-bad-ts-1',
    })

    const adapter = createAdapter()

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter,
      audio: 'https://example.com/audio.mp3',
    })

    expect(result.segments).toHaveLength(1)
    expect(result.segments![0]!.text).toBe('Only.')
  })

  it('surfaces fal billable units as usage', async () => {
    seedBillableUnits('req-billed-transcription', '1.5')
    mockSubscribe.mockResolvedValueOnce({
      data: { text: 'Billed transcription.' },
      requestId: 'req-billed-transcription',
    })

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter: createAdapter(),
      audio: 'https://example.com/audio.mp3',
    })

    expect(result.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      billed: { quantity: 1.5, unit: 'units' },
    })
  })

  it('omits usage when fal does not report billable units', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: { text: 'Unbilled transcription.' },
      requestId: 'req-unbilled-transcription',
    })

    const result = await generateTranscription({
      threadId: 'thread-1',
      adapter: createAdapter(),
      audio: 'https://example.com/audio.mp3',
    })

    expect(result.usage).toBeUndefined()
  })
})
