import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGatewayModelCaller } from '../src/utils/gateway-fetch'
import type { GatewayModelRequest } from '../src/utils/gateway-fetch'
import type { VercelGatewayClientConfig } from '../src/utils/client'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => Response.json({ ok: true }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const speechRequest: GatewayModelRequest = {
  kind: 'speech',
  model: 'openai/tts-1',
  body: { text: 'Hello', voice: 'alloy' },
}

async function post(
  request: Partial<GatewayModelRequest> = {},
  config: Partial<VercelGatewayClientConfig> = {},
) {
  const caller = createGatewayModelCaller({ apiKey: 'gw_key', ...config })
  return caller({ ...speechRequest, ...request })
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

describe('createGatewayModelCaller', () => {
  it('POSTs JSON to the default origin and returns the parsed body', async () => {
    fetchMock.mockResolvedValue(Response.json({ audio: 'AAAA' }))

    const result = await post()

    const request = sent()
    expect(result).toEqual({ audio: 'AAAA' })
    expect(request.url).toBe('https://ai-gateway.vercel.sh/v4/ai/speech-model')
    expect(request.init?.method).toBe('POST')
    expect(request.body).toEqual({ text: 'Hello', voice: 'alloy' })
    expect(Object.fromEntries(request.headers)).toEqual({
      authorization: 'Bearer gw_key',
      'content-type': 'application/json',
      'ai-gateway-protocol-version': '0.0.1',
      'ai-speech-model-specification-version': '4',
      'ai-model-id': 'openai/tts-1',
    })
  })

  it('keeps only the origin of baseURL and appends the sub-route', async () => {
    await post(
      { kind: 'video', path: 'start', model: 'google/veo-3' },
      { baseURL: 'https://proxy.example.com/v1/some/path' },
    )

    const request = sent()
    expect(request.url).toBe(
      'https://proxy.example.com/v4/ai/video-model/start',
    )
    expect(request.headers.get('ai-video-model-specification-version')).toBe(
      '4',
    )
    expect(request.headers.get('ai-model-id')).toBe('google/veo-3')
  })

  it.each([
    { form: 'record', defaultHeaders: { 'x-team': 'ai' } },
    { form: 'Headers', defaultHeaders: new Headers({ 'x-team': 'ai' }) },
    { form: 'tuple array', defaultHeaders: [['x-team', 'ai']] },
  ])(
    'sends httpReferer, xTitle and $form defaultHeaders',
    async ({ defaultHeaders }) => {
      await post(
        {},
        {
          httpReferer: 'https://app.example',
          xTitle: 'My App',
          defaultHeaders,
        },
      )

      const { headers } = sent()
      expect(headers.get('http-referer')).toBe('https://app.example')
      expect(headers.get('x-title')).toBe('My App')
      expect(headers.get('x-team')).toBe('ai')
    },
  )

  it('lets the fixed gateway headers win over defaultHeaders', async () => {
    await post(
      {},
      { defaultHeaders: { Authorization: 'Bearer other', 'ai-model-id': 'x' } },
    )

    const { headers } = sent()
    expect(headers.get('authorization')).toBe('Bearer gw_key')
    expect(headers.get('ai-model-id')).toBe('openai/tts-1')
  })

  it('uses the fetch from the client config', async () => {
    const customFetch = vi.fn<typeof fetch>()
    customFetch.mockResolvedValue(Response.json({ from: 'custom' }))

    const result = await post({}, { fetch: customFetch })

    expect(result).toEqual({ from: 'custom' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('passes the abort signal only when one is given', async () => {
    const controller = new AbortController()
    await post({ abortSignal: controller.signal })
    await post()

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal)
    expect(fetchMock.mock.calls[1]?.[1]).not.toHaveProperty('signal')
  })

  it('throws with the status and the response text when not ok', async () => {
    fetchMock.mockResolvedValue(
      new Response('model not found', { status: 404, statusText: 'Not Found' }),
    )

    await expect(post({ kind: 'reranking' })).rejects.toMatchObject({
      message:
        'Vercel Gateway reranking request failed: 404 Not Found — model not found',
      status: 404,
    })
  })

  it('still throws with the status when the error text cannot be read', async () => {
    const response = new Response(null, {
      status: 500,
      statusText: 'Server Error',
    })
    vi.spyOn(response, 'text').mockRejectedValue(new Error('stream broke'))
    fetchMock.mockResolvedValue(response)

    await expect(post()).rejects.toMatchObject({
      message: 'Vercel Gateway speech request failed: 500 Server Error',
      status: 500,
    })
  })
})
