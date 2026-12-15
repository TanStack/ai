import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createVercelGatewayVideo } from '../src/adapters/video'
import type { MediaPrompt, VideoGenerationOptions } from '@tanstack/ai'
import type { VercelGatewayVideoProviderOptions } from '../src/video/video-provider-options'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const MODEL = 'google/veo-3.1-generate-001'
const adapter = createVercelGatewayVideo(MODEL, 'test-key')

/** An operation with characters that need base64url (`+`, `/`) and non-ASCII. */
const OPERATION = { id: 'op_1', provider: 'google', note: 'Ünïcode ?>?>' }

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? 'OK' : 'Bad Request',
    headers: { 'content-type': 'application/json' },
  })
}

function request(index = 0) {
  const [url, init] = fetchMock.mock.calls[index]!
  const body: unknown = JSON.parse(String(init?.body))
  return { url: String(url), headers: new Headers(init?.headers), body }
}

type VeoOptions = VideoGenerationOptions<
  VercelGatewayVideoProviderOptions<typeof MODEL>,
  '16:9' | '9:16',
  4 | 6 | 8
>

function jobOptions(overrides?: Partial<VeoOptions>): VeoOptions {
  return {
    model: MODEL,
    prompt: 'A paper boat on a rainy street',
    logger: resolveDebugOption(false),
    ...overrides,
  }
}

async function startJob(prompt?: MediaPrompt) {
  fetchMock.mockResolvedValueOnce(jsonResponse({ operation: OPERATION }))
  return adapter.createVideoJob(jobOptions(prompt ? { prompt } : {}))
}

/** Start a job, then answer the next status call with `statusBody`. */
async function jobWithStatus(statusBody: unknown) {
  const { jobId } = await startJob()
  fetchMock.mockResolvedValueOnce(jsonResponse(statusBody))
  return jobId
}

describe('createVideoJob', () => {
  it('POSTs the start body and headers and returns a job id', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ operation: OPERATION }))

    const result = await adapter.createVideoJob(
      jobOptions({
        size: '16:9',
        duration: 8,
        modelOptions: {
          resolution: '1080p',
          fps: 24,
          seed: 7,
          generateAudio: true,
          providerOptions: { google: { personGeneration: 'allow_all' } },
          gateway: { order: ['google'] },
        },
      }),
    )

    const sent = request()
    expect(sent.url).toBe(
      'https://ai-gateway.vercel.sh/v4/ai/video-model/start',
    )
    expect(sent.headers.get('ai-video-model-specification-version')).toBe('4')
    expect(sent.headers.get('ai-model-id')).toBe(MODEL)
    expect(sent.body).toEqual({
      prompt: 'A paper boat on a rainy street',
      aspectRatio: '16:9',
      duration: 8,
      resolution: '1080p',
      fps: 24,
      seed: 7,
      generateAudio: true,
      providerOptions: {
        google: { personGeneration: 'allow_all' },
        gateway: { order: ['google'] },
      },
    })
    expect(result.model).toBe(MODEL)
    expect(result.jobId).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  it('sends one unroled image as `image` and video parts as references', async () => {
    await startJob([
      { type: 'text', content: 'Animate this' },
      {
        type: 'image',
        source: { type: 'data', value: 'iVBORw0K', mimeType: 'image/png' },
      },
      {
        type: 'video',
        source: { type: 'url', value: 'https://cdn.test/ref.mp4' },
      },
    ])

    expect(request().body).toEqual({
      prompt: 'Animate this',
      image: { type: 'file', mediaType: 'image/png', data: 'iVBORw0K' },
      inputReferences: [{ type: 'url', url: 'https://cdn.test/ref.mp4' }],
    })
  })

  it('sends start and end frames as `frameImages`', async () => {
    await startJob([
      {
        type: 'image',
        source: { type: 'url', value: 'https://cdn.test/a.png' },
        metadata: { role: 'start_frame' },
      },
      {
        type: 'image',
        source: { type: 'url', value: 'https://cdn.test/b.png' },
        metadata: { role: 'end_frame' },
      },
    ])

    expect(request().body).toEqual({
      frameImages: [
        {
          image: { type: 'url', url: 'https://cdn.test/a.png' },
          frameType: 'first_frame',
        },
        {
          image: { type: 'url', url: 'https://cdn.test/b.png' },
          frameType: 'last_frame',
        },
      ],
    })
  })

  it('rejects audio prompt parts before any request', async () => {
    await expect(
      adapter.createVideoJob(
        jobOptions({
          prompt: [
            {
              type: 'audio',
              source: { type: 'url', value: 'https://cdn.test/a.mp3' },
            },
          ],
        }),
      ),
    ).rejects.toThrow('audio prompt parts are not supported')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rethrows a gateway error with its status', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'bad' }, 400))

    await expect(adapter.createVideoJob(jobOptions())).rejects.toMatchObject({
      status: 400,
    })
  })
})

describe('getVideoStatus', () => {
  it('sends the original operation back to the status route', async () => {
    const jobId = await jobWithStatus({ status: 'pending' })

    await adapter.getVideoStatus(jobId)

    const sent = request(1)
    expect(sent.url).toBe(
      'https://ai-gateway.vercel.sh/v4/ai/video-model/status',
    )
    expect(sent.headers.get('ai-model-id')).toBe(MODEL)
    expect(sent.body).toEqual({ operation: OPERATION })
  })

  it.each([
    [{ status: 'pending' }, { status: 'processing' }],
    [
      {
        status: 'completed',
        videos: [{ type: 'url', url: 'https://v', mediaType: 'video/mp4' }],
      },
      { status: 'completed' },
    ],
    [
      { status: 'error', error: 'content policy' },
      { status: 'failed', error: 'content policy' },
    ],
    [
      { status: 'cancelled' },
      { status: 'failed', error: 'Video generation was cancelled.' },
    ],
  ])('maps %o', async (statusBody, expected) => {
    const jobId = await jobWithStatus(statusBody)

    expect(await adapter.getVideoStatus(jobId)).toEqual({ jobId, ...expected })
  })

  it('rejects a job id that does not decode', async () => {
    await expect(adapter.getVideoStatus('not a job id!')).rejects.toThrow(
      'invalid video job id',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('getVideo', () => {
  it('returns the url of a url video', async () => {
    const jobId = await jobWithStatus({
      status: 'completed',
      videos: [
        {
          type: 'url',
          url: 'https://cdn.test/out.mp4',
          mediaType: 'video/mp4',
        },
      ],
    })

    expect(await adapter.getVideo(jobId)).toEqual({
      jobId,
      url: 'https://cdn.test/out.mp4',
    })
  })

  it('returns a data url for a base64 video', async () => {
    const jobId = await jobWithStatus({
      status: 'completed',
      videos: [{ type: 'base64', data: 'AAAA', mediaType: 'video/webm' }],
    })

    expect(await adapter.getVideo(jobId)).toEqual({
      jobId,
      url: 'data:video/webm;base64,AAAA',
    })
  })

  it.each([
    [
      {
        status: 'completed',
        videos: [{ type: 'uploaded', mediaType: 'video/mp4' }],
      },
      'no URL to return',
    ],
    [{ status: 'pending' }, 'not finished yet'],
    [{ status: 'error', error: 'content policy' }, 'content policy'],
  ])('throws for %o', async (statusBody, message) => {
    const jobId = await jobWithStatus(statusBody)

    await expect(adapter.getVideo(jobId)).rejects.toThrow(message)
  })
})

describe('availableDurations', () => {
  it('lists the catalog durations of a model', () => {
    expect(adapter.availableDurations()).toEqual({
      kind: 'discrete',
      values: [4, 6, 8],
    })
  })

  it('is none for a model with no listed durations', () => {
    expect(
      createVercelGatewayVideo('topaz/proteus', 'k').availableDurations(),
    ).toEqual({ kind: 'none' })
  })
})
