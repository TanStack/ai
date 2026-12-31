import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { generateSpeech } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createVercelGatewaySpeech } from '../src/adapters/speech'
import type { TTSOptions } from '@tanstack/ai'
import type { VercelGatewaySpeechProviderOptions } from '../src/adapters/speech'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { 'content-type': 'application/json' },
  })
}

function lastRequest() {
  const [url, init] = fetchMock.mock.calls[0]!
  const body: unknown = JSON.parse(String(init?.body))
  return { url: String(url), init, body }
}

function speechOptions(
  overrides?: Partial<TTSOptions<VercelGatewaySpeechProviderOptions>>,
): TTSOptions<VercelGatewaySpeechProviderOptions> {
  return {
    model: 'openai/tts-1-hd',
    text: 'Hello from the gateway',
    logger: resolveDebugOption(false),
    ...overrides,
  }
}

const adapter = createVercelGatewaySpeech('openai/tts-1-hd', 'test-key')

it('POSTs to /v4/ai/speech-model and maps the body and the audio', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ audio: 'UklGRg==' }))

  const result = await adapter.generateSpeech(
    speechOptions({
      voice: 'nova',
      format: 'wav',
      speed: 1.25,
      modelOptions: {
        instructions: 'Speak calmly.',
        language: 'en',
        providerOptions: { openai: { stream_format: 'audio' } },
        gateway: { order: ['openai'] },
      },
    }),
  )

  const { url, init, body } = lastRequest()
  expect(url).toBe('https://ai-gateway.vercel.sh/v4/ai/speech-model')
  expect(init?.headers).toMatchObject({
    Authorization: 'Bearer test-key',
    'ai-model-id': 'openai/tts-1-hd',
    'ai-speech-model-specification-version': '4',
    'ai-gateway-protocol-version': '0.0.1',
  })
  expect(body).toEqual({
    text: 'Hello from the gateway',
    voice: 'nova',
    outputFormat: 'wav',
    instructions: 'Speak calmly.',
    speed: 1.25,
    language: 'en',
    providerOptions: {
      openai: { stream_format: 'audio' },
      gateway: { order: ['openai'] },
    },
  })
  expect(result).toMatchObject({
    model: 'openai/tts-1-hd',
    audio: 'UklGRg==',
    format: 'wav',
    contentType: 'audio/wav',
  })
  expect(result.id).toMatch(/^vercel-gateway-/)
})

it('sends only the text and reports mp3 when no format is asked for', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ audio: 'SUQz' }))

  const result = await adapter.generateSpeech(speechOptions())

  expect(lastRequest().body).toEqual({ text: 'Hello from the gateway' })
  expect(result).toMatchObject({ format: 'mp3', contentType: 'audio/mpeg' })
})

it('merges defaultModelOptions under the call modelOptions', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ audio: 'SUQz' }))
  const withDefaults = createVercelGatewaySpeech('openai/tts-1', 'test-key', {
    defaultModelOptions: { language: 'en', instructions: 'Speak calmly.' },
  })

  await generateSpeech({
    adapter: withDefaults,
    text: 'Hi',
    threadId: 'thread-1',
    modelOptions: { instructions: 'Sound excited.' },
  })

  expect(lastRequest().body).toEqual({
    text: 'Hi',
    language: 'en',
    instructions: 'Sound excited.',
  })
})

it('forwards the abort signal to fetch', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ audio: 'SUQz' }))
  const controller = new AbortController()

  await adapter.generateSpeech(
    speechOptions({ abortSignal: controller.signal }),
  )

  expect(lastRequest().init?.signal).toBe(controller.signal)
})

it('throws with the HTTP status and logs the error', async () => {
  fetchMock.mockResolvedValue(
    new Response('rate limited', { status: 429, statusText: 'Too Many' }),
  )
  const userLogger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }

  await expect(
    adapter.generateSpeech(
      speechOptions({
        logger: resolveDebugOption({ logger: userLogger, errors: true }),
      }),
    ),
  ).rejects.toMatchObject({ status: 429 })
  expect(userLogger.error).toHaveBeenCalledWith(
    expect.stringContaining('vercel-gateway.generateSpeech fatal'),
    expect.anything(),
  )
})

it('throws when the response has no audio', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ audio: '' }))

  await expect(adapter.generateSpeech(speechOptions())).rejects.toThrow(
    'vercel-gateway: speech response contained no audio',
  )
})
