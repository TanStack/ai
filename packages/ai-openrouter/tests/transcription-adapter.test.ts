import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventType, generateTranscription } from '@tanstack/ai'
import type { StreamChunk } from '@tanstack/ai'
import {
  createOpenRouterTranscription,
  openRouterTranscription,
} from '../src/adapters/transcription'

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('Unexpected live HTTP request')),
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function setup(body: unknown = { text: 'Hello' }, status = 200) {
  const request = vi.fn(
    async (_request: Request) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          'content-type': 'application/json',
          'x-generation-id': 'stt-1',
        },
      }),
  )
  const adapter = createOpenRouterTranscription(
    'openai/whisper-1',
    'test-key',
    {
      serverURL: 'https://example.com/v1',
      httpClient: { request },
      retryConfig: { strategy: 'none' },
    },
  )
  return { adapter, request }
}

describe('OpenRouter transcription', () => {
  it('streams the expected transcript and normalized result through the activity', async () => {
    const { adapter, request } = setup({
      text: 'Expected transcript',
      usage: { seconds: 2, cost: 0 },
    })
    const chunks: Array<StreamChunk> = []
    for await (const chunk of generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'data:audio/wav;base64,AQID',
      stream: true,
    }))
      chunks.push(chunk)
    expect(request).toHaveBeenCalledOnce()
    expect(
      chunks.find((chunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toMatchObject({ delta: 'Expected transcript' })
    expect(
      chunks.find(
        (chunk) =>
          chunk.type === EventType.CUSTOM && chunk.name === 'generation:result',
      ),
    ).toMatchObject({
      value: {
        id: 'stt-1',
        model: 'openai/whisper-1',
        text: 'Expected transcript',
        usage: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          billed: { quantity: 2, unit: 'seconds' },
          cost: 0,
        },
      },
    })
    expect(chunks.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      threadId: 'test',
    })
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
  })

  it('emits an error rather than a successful result for an HTTP failure', async () => {
    const { adapter } = setup(
      { error: { code: 402, message: 'Audio requires a minimum balance' } },
      402,
    )
    const chunks: Array<StreamChunk> = []
    for await (const chunk of generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'data:audio/wav;base64,AQID',
      stream: true,
    }))
      chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      message: 'Audio requires a minimum balance',
    })
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_FINISHED)).toBe(
      false,
    )
    expect(
      chunks.some(
        (chunk) =>
          chunk.type === EventType.CUSTOM && chunk.name === 'generation:result',
      ),
    ).toBe(false)
  })

  it('merges default model options and forwards configuration headers', async () => {
    const request = vi.fn(
      async (_request: Request) =>
        new Response('{"text":"Hello"}', {
          headers: { 'content-type': 'application/json' },
        }),
    )
    const adapter = createOpenRouterTranscription('custom/stt', 'test-key', {
      httpClient: { request },
      httpReferer: 'https://example.com',
      appTitle: 'STT',
      defaultModelOptions: { audioFormat: 'wav', temperature: 0.5 },
    })
    await generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'AQID',
      modelOptions: { temperature: 0 },
    })
    const sent = request.mock.calls[0]![0]
    expect(sent.headers.get('http-referer')).toBe('https://example.com')
    expect(sent.headers.get('x-openrouter-title')).toBe('STT')
    expect(await sent.json()).toMatchObject({
      temperature: 0,
      input_audio: { format: 'wav' },
    })
  })

  it('forwards cancellation to an in-flight HTTP request', async () => {
    const controller = new AbortController()
    const request = vi.fn(
      (sent: Request) =>
        new Promise<Response>((_resolve, reject) => {
          sent.signal.addEventListener(
            'abort',
            () => reject(sent.signal.reason),
            { once: true },
          )
          controller.abort()
        }),
    )
    const adapter = createOpenRouterTranscription('custom/stt', 'test-key', {
      httpClient: { request },
    })
    await expect(
      generateTranscription({
        adapter,
        threadId: 'test',
        audio: 'data:audio/wav;base64,AQID',
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow()
    expect(request).toHaveBeenCalledOnce()
  })

  it('initializes with explicit and environment keys and arbitrary models', () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'env-key')
    const adapter = openRouterTranscription('custom/stt', {
      defaultModelOptions: { audioFormat: 'wav' },
    })
    expect(adapter).toMatchObject({
      name: 'openrouter',
      kind: 'transcription',
      model: 'custom/stt',
      defaultModelOptions: { audioFormat: 'wav' },
    })
  })

  it.each([
    'data:audio/wav;base64,AQID',
    new File([new Uint8Array([1, 2, 3])], 'clip.wav'),
    new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
    new Uint8Array([1, 2, 3]).buffer,
    'AQID',
  ])(
    'encodes an audio input and constructs the JSON request',
    async (audio) => {
      const { adapter, request } = setup()
      const result = await generateTranscription({
        adapter,
        threadId: 'test',
        audio,
        language: 'en',
        prompt: 'Hello',
        responseFormat: 'verbose_json',
        modelOptions: {
          audioFormat: 'wav',
          temperature: 0,
          timestamp_granularities: ['word'],
          provider: { only: ['openai'], options: { openai: { custom: true } } },
        },
      })
      expect(result.text).toBe('Hello')
      const sent = request.mock.calls[0]![0]
      expect(sent.url).toBe('https://example.com/v1/audio/transcriptions')
      expect(sent.headers.get('authorization')).toBe('Bearer test-key')
      expect(await sent.json()).toMatchObject({
        model: 'openai/whisper-1',
        input_audio: { data: 'AQID', format: 'wav' },
        language: 'en',
        prompt: 'Hello',
        response_format: 'verbose_json',
        temperature: 0,
        timestamp_granularities: ['word'],
        provider: { only: ['openai'] },
      })
    },
  )

  it('forwards remote URLs without downloading them', async () => {
    const { adapter, request } = setup()
    await generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'https://example.com/audio.wav',
    })
    expect(await request.mock.calls[0]![0].json()).toMatchObject({
      input_audio: { url: 'https://example.com/audio.wav' },
    })
  })

  it('sends audioFormat on a remote URL', async () => {
    const { adapter, request } = setup()
    await generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'https://cdn.test/clip',
      modelOptions: { audioFormat: 'wav' },
    })
    expect(await request.mock.calls[0]![0].json()).toMatchObject({
      input_audio: { url: 'https://cdn.test/clip', format: 'wav' },
    })
  })

  it('reads the format from a file when audioFormat is absent', async () => {
    const { adapter, request } = setup()
    await generateTranscription({
      adapter,
      threadId: 'test',
      audio: new File([new Uint8Array([1, 2, 3])], 'clip.mp3', {
        type: 'application/octet-stream',
      }),
    })
    expect(await request.mock.calls[0]![0].json()).toMatchObject({
      input_audio: { format: 'mp3' },
    })
  })

  it('reads the format from a blob MIME type when audioFormat is absent', async () => {
    const { adapter, request } = setup()
    await generateTranscription({
      adapter,
      threadId: 'test',
      audio: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
    })
    expect(await request.mock.calls[0]![0].json()).toMatchObject({
      input_audio: { format: 'wav' },
    })
  })

  it('accepts a large valid base64 payload', async () => {
    const { adapter, request } = setup()
    const audio = 'A'.repeat(8_000_000)
    await generateTranscription({
      adapter,
      threadId: 'test',
      audio,
      modelOptions: { audioFormat: 'wav' },
    })
    const sent = (await request.mock.calls[0]![0].json()) as {
      input_audio: { data: string; format: string }
    }
    expect(sent.input_audio.format).toBe('wav')
    expect(sent.input_audio.data).toHaveLength(8_000_000)
  })

  it('rejects diarize unless the response format is verbose_json', async () => {
    const { adapter, request } = setup()
    await expect(
      generateTranscription({
        adapter,
        threadId: 'test',
        audio: 'data:audio/wav;base64,AQID',
        modelOptions: { diarize: true },
      }),
    ).rejects.toThrow('verbose_json')
    expect(request).not.toHaveBeenCalled()
  })

  it('normalizes segments, words, billing, tokens, cost, and generation id', async () => {
    const { adapter } = setup({
      text: 'Hello',
      language: 'en',
      duration: 1,
      segments: [
        { start: 0, end: 1, text: 'Hello', speaker: 0, speaker_label: 'agent' },
      ],
      words: [{ word: 'Hello', start: 0, end: 1 }],
      usage: {
        seconds: 1,
        input_tokens: 2,
        output_tokens: 3,
        total_tokens: 5,
        cost: 0,
      },
    })
    const result = await generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'data:audio/wav;base64,AQID',
    })
    expect(result).toEqual({
      id: 'stt-1',
      model: 'openai/whisper-1',
      text: 'Hello',
      language: 'en',
      duration: 1,
      segments: [{ id: 0, start: 0, end: 1, text: 'Hello', speaker: 'agent' }],
      words: [{ word: 'Hello', start: 0, end: 1 }],
      usage: {
        promptTokens: 2,
        completionTokens: 3,
        totalTokens: 5,
        cost: 0,
        billed: { quantity: 1, unit: 'seconds' },
      },
    })
  })

  it('omits absent usage', async () => {
    const { adapter } = setup()
    const result = await generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'data:audio/wav;base64,AQID',
    })
    expect(result.usage).toBeUndefined()
  })

  it('preserves the account balance error and provider metadata', async () => {
    const { adapter } = setup(
      {
        error: {
          code: 402,
          message: 'Audio requires a minimum balance',
          metadata: { limit_source: 'openrouter_credits' },
        },
      },
      402,
    )
    await expect(
      generateTranscription({
        adapter,
        threadId: 'test',
        audio: 'data:audio/wav;base64,AQID',
      }),
    ).rejects.toMatchObject({
      name: 'PaymentRequiredResponseError',
      statusCode: 402,
      error: {
        code: 402,
        message: 'Audio requires a minimum balance',
        metadata: { limit_source: 'openrouter_credits' },
      },
    })
  })

  it.each([null, {}, { text: 123 }])(
    'rejects malformed successful responses',
    async (body) => {
      const { adapter } = setup(body)
      await expect(
        generateTranscription({
          adapter,
          threadId: 'test',
          audio: 'data:audio/wav;base64,AQID',
        }),
      ).rejects.toThrow('invalid response')
    },
  )

  it('derives total tokens when the provider omits the total', async () => {
    const { adapter } = setup({
      text: 'Hello',
      usage: { input_tokens: 2, output_tokens: 3, seconds: 1.5, cost: 0.00001 },
    })
    const result = await generateTranscription({
      adapter,
      threadId: 'test',
      audio: 'data:audio/wav;base64,AQID',
    })
    expect(result.usage).toEqual({
      promptTokens: 2,
      completionTokens: 3,
      totalTokens: 5,
      billed: { quantity: 1.5, unit: 'seconds' },
      cost: 0.00001,
    })
  })

  it.each([
    'AQID',
    'data:audio/unknown;base64,AQID',
    'data:audio/wav;base64,!!',
  ])(
    'rejects missing formats and invalid audio before sending',
    async (audio) => {
      const { adapter, request } = setup()
      await expect(
        generateTranscription({ adapter, threadId: 'test', audio }),
      ).rejects.toThrow()
      expect(request).not.toHaveBeenCalled()
    },
  )

  it('rejects unsupported response formats', async () => {
    const { adapter, request } = setup()
    await expect(
      generateTranscription({
        adapter,
        threadId: 'test',
        audio: 'data:audio/wav;base64,AQID',
        responseFormat: 'srt',
      }),
    ).rejects.toThrow('response formats')
    expect(request).not.toHaveBeenCalled()
  })

  it('preserves API error messages', async () => {
    const { adapter } = setup(
      { error: { code: 401, message: 'Invalid key' } },
      401,
    )
    await expect(
      generateTranscription({
        adapter,
        threadId: 'test',
        audio: 'data:audio/wav;base64,AQID',
      }),
    ).rejects.toThrow('Invalid key')
  })

  it('stops before sending an already aborted call', async () => {
    const { adapter, request } = setup()
    await expect(
      generateTranscription({
        adapter,
        threadId: 'test',
        audio: 'data:audio/wav;base64,AQID',
        abortSignal: AbortSignal.abort(),
      }),
    ).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
})
