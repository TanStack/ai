import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateTranscription } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createGroqTranscription } from '../src/adapters/transcription'
import type { FetchWrapper } from '@tanstack/ai'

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
    const adapter = createGroqTranscription(
      'whisper-large-v3',
      'test-api-key',
    )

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

describe('Groq transcription config.fetch and HTTP error status', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses config.fetch instead of globalThis.fetch when configured', async () => {
    const globalFetch = vi.fn<typeof fetch>(async () => {
      throw new Error('globalThis.fetch should not be called')
    })
    vi.stubGlobal('fetch', globalFetch)

    const customFetch = vi.fn<typeof fetch>(async () =>
      Response.json({ text: 'hello from config.fetch' }),
    )
    const adapter = createGroqTranscription(
      'whisper-large-v3-turbo',
      'test-api-key',
      { fetch: customFetch },
    )

    const result = await generateTranscription({
      adapter,
      audio: 'https://example.com/clip.mp3',
      responseFormat: 'json',
      threadId: 'thread-config-fetch',
    })

    expect(result.text).toBe('hello from config.fetch')
    expect(customFetch).toHaveBeenCalledTimes(1)
    expect(globalFetch).not.toHaveBeenCalled()
  })

  it('composes per-call wrapFetch around config.fetch', async () => {
    const globalFetch = vi.fn<typeof fetch>(async () => {
      throw new Error('globalThis.fetch should not be called')
    })
    vi.stubGlobal('fetch', globalFetch)

    const sentHeaders: Array<Headers> = []
    const customFetch = vi.fn<typeof fetch>(async (input, init) => {
      sentHeaders.push(new Request(input, init).headers)
      return Response.json({ text: 'hello from wrapped config.fetch' })
    })
    const addTraceHeader: FetchWrapper = (next) => (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set('x-trace-id', 'trace-config-1')
      return next(input, { ...init, headers })
    }

    const adapter = createGroqTranscription(
      'whisper-large-v3-turbo',
      'test-api-key',
      { fetch: customFetch },
    )

    const result = await generateTranscription({
      adapter,
      audio: 'https://example.com/clip.mp3',
      responseFormat: 'json',
      threadId: 'thread-config-wrap-fetch',
      wrapFetch: addTraceHeader,
    })

    expect(result.text).toBe('hello from wrapped config.fetch')
    expect(customFetch).toHaveBeenCalledTimes(1)
    expect(sentHeaders[0]?.get('x-trace-id')).toBe('trace-config-1')
    expect(globalFetch).not.toHaveBeenCalled()
  })

  it('attaches HTTP status on a non-2xx JSON error response', async () => {
    const adapter = createGroqTranscription(
      'whisper-large-v3-turbo',
      'test-api-key',
    )

    let caught: unknown
    try {
      await generateTranscription({
        adapter,
        audio: 'https://example.com/clip.mp3',
        responseFormat: 'json',
        threadId: 'thread-error-429',
        wrapFetch: () => async () =>
          Response.json(
            { error: { message: 'Rate limit exceeded' } },
            { status: 429, statusText: 'Too Many Requests' },
          ),
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('Rate limit exceeded')
    expect((caught as { status?: number }).status).toBe(429)
  })

  it('attaches HTTP status on a non-2xx plain-text error response', async () => {
    const adapter = createGroqTranscription(
      'whisper-large-v3-turbo',
      'test-api-key',
    )

    let caught: unknown
    try {
      await generateTranscription({
        adapter,
        audio: 'https://example.com/clip.mp3',
        responseFormat: 'json',
        threadId: 'thread-error-502',
        wrapFetch: () => async () =>
          new Response('Bad Gateway', {
            status: 502,
            headers: { 'content-type': 'text/plain' },
          }),
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('Groq API error 502')
    expect((caught as { status?: number }).status).toBe(502)
  })

  it('propagates HTTP status as RUN_ERROR code when streaming', async () => {
    const adapter = createGroqTranscription(
      'whisper-large-v3-turbo',
      'test-api-key',
    )

    let runError: { message?: string; code?: string } | undefined
    for await (const chunk of generateTranscription({
      adapter,
      audio: 'https://example.com/clip.mp3',
      responseFormat: 'json',
      threadId: 'thread-stream-error-429',
      stream: true,
      wrapFetch: () => async () =>
        Response.json(
          { error: { message: 'Rate limit exceeded' } },
          { status: 429 },
        ),
    })) {
      if (chunk.type === 'RUN_ERROR') {
        runError = { message: chunk.message, code: chunk.code }
      }
    }

    expect(runError).toEqual({
      message: 'Rate limit exceeded',
      code: '429',
    })
  })
})

describe('Groq transcription model option validation', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -0.1,
    1.1,
  ])(
    'rejects temperature %s before sending a request',
    async (temperature) => {
      const fetchMock = vi.fn(async () => Response.json({ text: 'hello' }))
      vi.stubGlobal('fetch', fetchMock)
      const adapter = createGroqTranscription(
      'whisper-large-v3',
      'test-api-key',
    )

      await expect(
        adapter.transcribe({
          model: 'whisper-large-v3',
          audio: new ArrayBuffer(8),
          logger: testLogger,
          modelOptions: { temperature },
        }),
      ).rejects.toThrow(
        'Groq transcription temperature must be a finite number between 0 and 1',
      )
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([0, 0.5, 1])(
    'sends valid temperature %s as a form field',
    async (temperature) => {
      const fetchMock = vi.fn(
        async (_url: string, _init?: RequestInit) =>
          Response.json({ text: 'hello', language: 'en', duration: 1 }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const adapter = createGroqTranscription(
      'whisper-large-v3',
      'test-api-key',
    )

      await adapter.transcribe({
        model: 'whisper-large-v3',
        audio: new ArrayBuffer(8),
        logger: testLogger,
        modelOptions: { temperature },
      })

      const form = fetchMock.mock.calls[0]![1]!.body as FormData
      expect(form.get('temperature')).toBe(String(temperature))
    },
  )

  const sparseGranularities = new Array<string>(2)
  sparseGranularities[1] = 'word'

  it.each([
    ['an empty array', []],
    ['an unknown granularity', ['word', 'paragraph']],
    ['a sparse array', sparseGranularities],
  ])(
    'rejects timestamp_granularities with %s before sending a request',
    async (_label, timestamp_granularities) => {
      const fetchMock = vi.fn(async () => Response.json({ text: 'hello' }))
      vi.stubGlobal('fetch', fetchMock)
      const adapter = createGroqTranscription(
      'whisper-large-v3',
      'test-api-key',
    )

      await expect(
        adapter.transcribe({
          model: 'whisper-large-v3',
          audio: new ArrayBuffer(8),
          logger: testLogger,
          modelOptions: {
            timestamp_granularities: timestamp_granularities as Array<
              'word' | 'segment'
            >,
          },
        }),
      ).rejects.toThrow(
        'Groq transcription timestamp_granularities must be a non-empty array',
      )
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('rejects timestamp_granularities without verbose_json', async () => {
    const fetchMock = vi.fn(async () => Response.json({ text: 'hello' }))
    vi.stubGlobal('fetch', fetchMock)
    const adapter = createGroqTranscription(
      'whisper-large-v3',
      'test-api-key',
    )

    await expect(
      adapter.transcribe({
        model: 'whisper-large-v3',
        audio: new ArrayBuffer(8),
        logger: testLogger,
        responseFormat: 'json',
        modelOptions: { timestamp_granularities: ['word'] },
      }),
    ).rejects.toThrow(
      "Groq transcription timestamp_granularities requires responseFormat='verbose_json'",
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends valid timestamp_granularities as form fields', async () => {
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
      audio: new ArrayBuffer(8),
      logger: testLogger,
      modelOptions: { timestamp_granularities: ['word', 'segment'] },
    })

    const form = fetchMock.mock.calls[0]![1]!.body as FormData
    expect(form.getAll('timestamp_granularities[]')).toEqual([
      'word',
      'segment',
    ])
  })
})
