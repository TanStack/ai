import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createVercelGatewayTranscription } from '../src/adapters/transcription'
import type { Logger, TranscriptionOptions } from '@tanstack/ai'
import type { VercelGatewayTranscriptionProviderOptions } from '../src/adapters/transcription'

const fetchMock = vi.fn<typeof fetch>()

const userLogger: Logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}

// Bytes 1, 2, 3 encode to the base64 string 'AQID'.
const BYTES = new Uint8Array([1, 2, 3])

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => Response.json({ text: 'hello' }))
  vi.mocked(userLogger.error).mockReset()
})

type Options = TranscriptionOptions<VercelGatewayTranscriptionProviderOptions>

function transcribe(overrides: Partial<Options> = {}) {
  const adapter = createVercelGatewayTranscription(
    'openai/whisper-1',
    'gw_key',
    { fetch: fetchMock },
  )
  return adapter.transcribe({
    model: 'openai/whisper-1',
    audio: 'data:audio/mpeg;base64,AQID',
    logger: resolveDebugOption({ logger: userLogger, errors: true }),
    ...overrides,
  })
}

function sent() {
  const [url, init] = fetchMock.mock.calls[0]!
  return {
    url: String(url),
    init,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  }
}

describe('vercelGatewayTranscription', () => {
  it('POSTs base64 JSON to the transcription route and maps the response', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        text: 'hello world',
        language: 'en',
        durationInSeconds: 2.5,
        segments: [
          { text: 'hello', startSecond: 0, endSecond: 1 },
          { text: 'world', startSecond: 1, endSecond: 2.5 },
        ],
      }),
    )

    const result = await transcribe({
      modelOptions: {
        providerOptions: {
          openai: { language: 'en' },
          gateway: { order: ['openai'] },
        },
      },
    })

    const request = sent()
    expect(request.url).toBe(
      'https://ai-gateway.vercel.sh/v4/ai/transcription-model',
    )
    expect(request.headers.get('authorization')).toBe('Bearer gw_key')
    expect(
      request.headers.get('ai-transcription-model-specification-version'),
    ).toBe('4')
    expect(request.headers.get('ai-model-id')).toBe('openai/whisper-1')
    expect(request.body).toEqual({
      audio: 'AQID',
      mediaType: 'audio/mpeg',
      providerOptions: {
        openai: { language: 'en' },
        gateway: { order: ['openai'] },
      },
    })
    expect(result).toMatchObject({
      model: 'openai/whisper-1',
      text: 'hello world',
      language: 'en',
      duration: 2.5,
      segments: [
        { id: 0, start: 0, end: 1, text: 'hello' },
        { id: 1, start: 1, end: 2.5, text: 'world' },
      ],
    })
    expect(result.id).toMatch(/^vercel-gateway-/)
  })

  it('sends the header that wrapFetch adds', async () => {
    await transcribe({
      wrapFetch: (next) => (input, init) => {
        const headers = new Headers(init?.headers)
        headers.set('x-trace-id', 'trace-1')
        return next(input, { ...init, headers })
      },
    })

    const request = sent()
    expect(request.headers.get('x-trace-id')).toBe('trace-1')
    expect(request.headers.get('authorization')).toBe('Bearer gw_key')
  })

  it('maps gateway words onto result.words', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        text: 'hello world',
        words: [
          { text: 'hello', startSecond: 0, endSecond: 0.4 },
          { text: 'world', startSecond: 0.5, endSecond: 1 },
        ],
      }),
    )

    const result = await transcribe()

    expect(result.words).toEqual([
      { word: 'hello', start: 0, end: 0.4 },
      { word: 'world', start: 0.5, end: 1 },
    ])
  })

  it.each([
    {
      name: 'raw base64 with modelOptions.mediaType',
      audio: 'AQID',
      mediaType: 'audio/wav',
      expected: 'audio/wav',
    },
    {
      name: 'Blob with its own type',
      audio: new Blob([BYTES], { type: 'audio/webm' }),
      mediaType: undefined,
      expected: 'audio/webm',
    },
    {
      name: 'File with its own type',
      audio: new File([BYTES], 'clip.mp3', { type: 'audio/mpeg' }),
      mediaType: undefined,
      expected: 'audio/mpeg',
    },
    {
      name: 'ArrayBuffer with modelOptions.mediaType',
      audio: BYTES.slice().buffer,
      mediaType: 'audio/flac',
      expected: 'audio/flac',
    },
    {
      name: 'Blob whose type is replaced by modelOptions.mediaType',
      audio: new Blob([BYTES], { type: 'audio/webm' }),
      mediaType: 'audio/ogg',
      expected: 'audio/ogg',
    },
  ])(
    'sends $name as base64 + mediaType',
    async ({ audio, mediaType, expected }) => {
      await transcribe({ audio, modelOptions: { mediaType } })

      expect(sent().body).toEqual({ audio: 'AQID', mediaType: expected })
    },
  )

  it.each([
    {
      name: 'an ArrayBuffer has no mediaType',
      audio: BYTES.slice().buffer,
      message: /Set modelOptions\.mediaType/,
    },
    {
      name: 'the audio is an http URL',
      audio: 'https://example.com/clip.mp3',
      message: /does not accept audio URLs/,
    },
  ])('throws before any request when $name', async ({ audio, message }) => {
    await expect(transcribe({ audio })).rejects.toThrow(message)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('leaves segments out when the response has none, and keeps an empty list', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ text: 'a' }))
    fetchMock.mockResolvedValueOnce(Response.json({ text: 'b', segments: [] }))

    const without = await transcribe()
    const empty = await transcribe()

    expect(without).not.toHaveProperty('segments')
    expect(empty.segments).toEqual([])
  })

  it('throws when the response has no text', async () => {
    fetchMock.mockResolvedValue(Response.json({ segments: [] }))

    await expect(transcribe()).rejects.toThrow(/unexpected shape/)
  })

  it('rejects with the HTTP status and logs the error', async () => {
    fetchMock.mockResolvedValue(
      new Response('bad audio', { status: 422, statusText: 'Unprocessable' }),
    )

    await expect(transcribe()).rejects.toMatchObject({ status: 422 })
    expect(userLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('vercel-gateway.transcribe fatal'),
      expect.anything(),
    )
  })

  it('forwards the abort signal to fetch', async () => {
    const controller = new AbortController()

    await transcribe({ abortSignal: controller.signal })

    expect(sent().init?.signal).toBe(controller.signal)
  })
})
