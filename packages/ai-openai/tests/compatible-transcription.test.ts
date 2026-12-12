import { describe, expect, expectTypeOf, it } from 'vitest'
import { generateTranscription } from '@tanstack/ai'
import {
  OpenAICompatibleTranscriptionAdapter,
  openaiCompatibleTranscription,
} from '../src/compatible'
import type { OpenAICompatibleTranscriptionConfig } from '../src/compatible'

const config = {
  apiKey: 'local',
  baseURL: 'http://localhost:1234/custom/v1',
  maxRetries: 0,
} satisfies OpenAICompatibleTranscriptionConfig

function setup(
  response: Response = Response.json({ text: 'Hello world' }),
  overrides: Partial<OpenAICompatibleTranscriptionConfig> = {},
) {
  const requests: Array<Request> = []
  const adapter = openaiCompatibleTranscription('custom/transcription:v1', {
    ...config,
    fetch: async (url, init) => {
      requests.push(new Request(url, init))
      return response
    },
    ...overrides,
  })
  return { adapter, requests }
}

describe('openaiCompatibleTranscription', () => {
  it('exports a transcription adapter with an arbitrary model literal', () => {
    const { adapter } = setup()
    expect(adapter).toBeInstanceOf(OpenAICompatibleTranscriptionAdapter)
    expect(adapter.kind).toBe('transcription')
    expect(adapter.name).toBe('openai-compatible')
    expectTypeOf(adapter.model).toEqualTypeOf<'custom/transcription:v1'>()
  })

  it.each([
    [
      'ArrayBuffer',
      new Uint8Array([1, 2, 3]).buffer,
      'audio.mp3',
      'audio/mpeg',
    ],
    [
      'Uint8Array subarray',
      new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4),
      'audio.mp3',
      'audio/mpeg',
    ],
    [
      'Buffer subarray',
      Buffer.from([9, 1, 2, 3, 9]).subarray(1, 4),
      'audio.mp3',
      'audio/mpeg',
    ],
    [
      'Blob',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
      'audio.wav',
      'audio/wav',
    ],
    [
      'File',
      new File([new Uint8Array([1, 2, 3])], 'speech.webm', {
        type: 'audio/webm',
      }),
      'speech.webm',
      'audio/webm',
    ],
    ['base64', 'AQID', 'audio.mp3', 'audio/mpeg'],
    ['data URL', 'data:audio/wav;base64,AQID', 'audio.wav', 'audio/wav'],
    ['MPEG data URL', 'data:audio/mpeg;base64,AQID', 'audio.mp3', 'audio/mpeg'],
    [
      'WAV MIME alias',
      'data:audio/x-wav;base64,AQID',
      'audio.wav',
      'audio/x-wav',
    ],
    [
      'Blob with codecs',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm;codecs=opus' }),
      'audio.webm',
      'audio/webm;codecs=opus',
    ],
    [
      'Blob without a type',
      new Blob([new Uint8Array([1, 2, 3])]),
      'audio.mp3',
      'audio/mpeg',
    ],
  ] as const)(
    'uploads %s as multipart audio',
    async (_label, audio, filename, type) => {
      const { adapter, requests } = setup()
      const result = await generateTranscription({
        adapter,
        audio,
        threadId: 'test',
        debug: false,
      })
      expect(requests).toHaveLength(1)
      const request = requests[0]!
      expect(request.url).toBe(
        'http://localhost:1234/custom/v1/audio/transcriptions',
      )
      expect(request.method).toBe('POST')
      expect(request.headers.get('content-type')).toContain(
        'multipart/form-data; boundary=',
      )
      const form = await request.formData()
      expect(form.get('model')).toBe('custom/transcription:v1')
      expect(form.has('stream')).toBe(false)
      const file = form.get('file')
      expect(file).toBeInstanceOf(File)
      if (!(file instanceof File)) throw new Error('Missing audio file')
      expect(file.name).toBe(filename)
      expect(file.type).toBe(type)
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(
        new Uint8Array([1, 2, 3]),
      )
      expect(result).toEqual({
        id: expect.stringMatching(/^openai-compatible-/),
        model: adapter.model,
        text: 'Hello world',
      })
    },
  )

  it('forwards headers, credentials, defaults, and provider options', async () => {
    const { adapter, requests } = setup(undefined, {
      name: 'local-asr',
      apiKey: async () => 'rotating-key',
      defaultHeaders: { 'x-provider': 'custom' },
      defaultModelOptions: { temperature: 0.2, custom_option: 'default' },
    })
    const result = await generateTranscription({
      adapter,
      audio: 'AQID',
      threadId: 'test',
      language: 'en',
      prompt: 'Names: TanStack',
      responseFormat: 'verbose_json',
      modelOptions: {
        temperature: 0.5,
        timestamp_granularities: ['segment'],
        model: 'cannot-override',
        file: 'cannot-override',
        stream: true,
        language: 'fr',
        prompt: 'cannot-override',
        response_format: 'text',
      },
      debug: false,
    })
    const request = requests[0]!
    expect(request.headers.get('x-provider')).toBe('custom')
    expect(request.headers.get('authorization')).toBe('Bearer rotating-key')
    const form = await request.formData()
    expect(Object.fromEntries(form)).toMatchObject({
      model: adapter.model,
      language: 'en',
      prompt: 'Names: TanStack',
      response_format: 'verbose_json',
      temperature: '0.5',
      custom_option: 'default',
      'timestamp_granularities[]': 'segment',
    })
    expect(form.get('file')).toBeInstanceOf(File)
    expect(form.has('stream')).toBe(false)
    expect(result.id).toMatch(/^local-asr-/)
    expect(result.language).toBe('en')
  })

  it('forwards client query, organization, project, and fetch options', async () => {
    const { adapter, requests } = setup(undefined, {
      baseURL: `${config.baseURL}/`,
      defaultQuery: { route: 'speech' },
      organization: 'test-org',
      project: 'test-project',
      fetchOptions: { cache: 'no-store' },
    })
    await generateTranscription({
      adapter,
      audio: 'AQID',
      threadId: 'test',
      debug: false,
    })
    const request = requests[0]!
    expect(request.url).toBe(
      `${config.baseURL}/audio/transcriptions?route=speech`,
    )
    expect(request.headers.get('openai-organization')).toBe('test-org')
    expect(request.headers.get('openai-project')).toBe('test-project')
    expect(request.cache).toBe('no-store')
  })

  it('normalizes verbose JSON without OpenAI model restrictions', async () => {
    const segments = [{ id: 0, start: 0, end: 1.5, text: 'Bonjour' }]
    const words = [{ word: 'Bonjour', start: 0, end: 1.5 }]
    const { adapter } = setup(
      Response.json({
        text: 'Bonjour',
        language: 'fr',
        duration: 0,
        segments,
        words,
      }),
    )
    const result = await generateTranscription({
      adapter,
      audio: 'AQID',
      responseFormat: 'verbose_json',
      language: 'en',
      threadId: 'test',
      debug: false,
    })
    expect(result).toMatchObject({
      text: 'Bonjour',
      language: 'fr',
      duration: 0,
      segments,
      words,
    })
  })

  it('preserves empty segments and words and accepts a format in modelOptions', async () => {
    const { adapter, requests } = setup(
      Response.json({ text: '', segments: [], words: [] }),
    )
    const result = await generateTranscription({
      adapter,
      audio: 'AQID',
      modelOptions: { response_format: 'verbose_json' },
      threadId: 'test',
      debug: false,
    })
    expect(result.text).toBe('')
    expect(result.segments).toEqual([])
    expect(result.words).toEqual([])
    expect((await requests[0]!.formData()).get('response_format')).toBe(
      'verbose_json',
    )
  })

  it.each(['text', 'srt', 'vtt'] as const)(
    'normalizes a %s response',
    async (responseFormat) => {
      const { adapter } = setup(
        new Response('Hello world', {
          headers: { 'content-type': 'text/plain' },
        }),
      )
      const result = await generateTranscription({
        adapter,
        audio: 'AQID',
        responseFormat,
        language: 'en',
        threadId: 'test',
        debug: false,
      })
      expect(result.text).toBe('Hello world')
      expect(result.model).toBe(adapter.model)
      expect(result.language).toBe('en')
    },
  )

  it('propagates cancellation to fetch', async () => {
    const controller = new AbortController()
    let signal: AbortSignal | null | undefined
    const { adapter } = setup(undefined, {
      fetch: (_url, init) => {
        signal = init?.signal
        controller.abort(new Error('caller cancelled'))
        return Promise.reject(controller.signal.reason)
      },
    })
    await expect(
      generateTranscription({
        adapter,
        audio: 'AQID',
        abortSignal: controller.signal,
        threadId: 'test',
        debug: false,
      }),
    ).rejects.toThrow()
    expect(signal).toBeDefined()
    expect(signal?.aborted).toBe(true)
  })

  it('cancels the provider request when the activity times out', async () => {
    let signal: AbortSignal | null | undefined
    const { adapter } = setup(undefined, {
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          signal = init?.signal
          signal?.addEventListener('abort', () => reject(signal?.reason), {
            once: true,
          })
        }),
    })
    await expect(
      generateTranscription({
        adapter,
        audio: 'AQID',
        timeout: 50,
        threadId: 'test',
        debug: false,
      }),
    ).rejects.toThrow()
    expect(signal).toBeDefined()
    expect(signal?.aborted).toBe(true)
  })

  it('propagates provider errors with status and message', async () => {
    const { adapter } = setup(
      Response.json({ error: { message: 'unknown model' } }, { status: 400 }),
    )
    await expect(
      generateTranscription({
        adapter,
        audio: 'AQID',
        threadId: 'test',
        debug: false,
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('unknown model'),
    })
  })

  it.each(['data:audio/wav;base64', 'data:audio/wav,AQID'])(
    'rejects malformed audio data URLs before fetching: %s',
    async (audio) => {
      const { adapter, requests } = setup()
      await expect(
        generateTranscription({
          adapter,
          audio,
          threadId: 'test',
          debug: false,
        }),
      ).rejects.toThrow('Audio data URLs must contain base64-encoded audio')
      expect(requests).toHaveLength(0)
    },
  )
})
