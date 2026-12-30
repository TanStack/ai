import { describe, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createGrokImage } from '../src/adapters/image'
import { createGrokVideo } from '../src/adapters/video'

const logger = resolveDebugOption(false)

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockFetch(body: unknown) {
  return vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
    jsonResponse(body),
  )
}

describe('Grok direct requests honor the client config', () => {
  it('image edit sends with the configured fetch and defaultHeaders', async () => {
    const fetchMock = mockFetch({ data: [{ b64_json: 'AA==' }] })
    const adapter = createGrokImage('grok-imagine-image', 'test-key', {
      fetch: fetchMock,
      baseURL: 'https://example.test/v1/',
      defaultHeaders: {
        'X-Trace': 'trace-1',
        'X-Removed': 'gone',
        'x-removed': null,
      },
    })

    const result = await adapter.generateImages({
      model: 'grok-imagine-image',
      prompt: [
        { type: 'text', content: 'make it blue' },
        {
          type: 'image',
          source: { type: 'url', value: 'https://example.test/in.png' },
        },
      ],
      logger,
    })

    expect(result.images).toEqual([{ b64Json: 'AA==' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://example.test/v1/images/edits')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer test-key')
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('x-trace')).toBe('trace-1')
    expect(headers.get('x-removed')).toBeNull()
  })

  it('defaultHeaders replace Authorization but not Content-Type', async () => {
    const fetchMock = mockFetch({ status: 'pending' })
    const adapter = createGrokVideo('grok-imagine-video', 'test-key', {
      fetch: fetchMock,
      defaultHeaders: {
        Authorization: 'Bearer proxy',
        'Content-Type': null,
      },
    })

    await adapter.getVideoStatus('req-1')

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://api.x.ai/v1/videos/req-1')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer proxy')
    expect(headers.get('content-type')).toBe('application/json')
  })

  it('video create sends defaultHeaders', async () => {
    const fetchMock = mockFetch({ request_id: 'req-1' })
    const adapter = createGrokVideo('grok-imagine-video', 'test-key', {
      fetch: fetchMock,
      baseURL: 'https://example.test/v1/',
      defaultHeaders: { 'X-Trace': 'trace-2' },
    })

    const result = await adapter.createVideoJob({
      model: 'grok-imagine-video',
      prompt: 'a cat',
      logger,
    })

    expect(result.jobId).toBe('req-1')
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://example.test/v1/videos/generations')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer test-key')
    expect(headers.get('x-trace')).toBe('trace-2')
  })
})
