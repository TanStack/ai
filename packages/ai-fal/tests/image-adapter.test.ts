import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateImage } from '@tanstack/ai'

import { falImage } from '../src/adapters/image'
import { recordBillableUnitsFromResponse } from '../src/utils/billing'

/**
 * Seed the billing registry the way the wrapped `config.fetch` would after a
 * real fal result fetch: the result response carries both the request id and the
 * billable-units header. The adapter then looks the units up by `requestId`.
 */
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

const createAdapter = () => falImage('fal-ai/flux/dev', { apiKey: 'test-key' })

function createMockImageResponse(images: Array<{ url: string }>) {
  return {
    data: {
      images,
    },
    requestId: 'req-123',
  }
}

describe('Fal Image Adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSubscribe = vi.fn()
    mockConfig = vi.fn()
  })

  it('generates images with correct API call', async () => {
    const mockResponse = createMockImageResponse([
      { url: 'https://fal.media/files/image1.png' },
    ])

    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    const result = await generateImage({
      threadId: 'thread-1',
      adapter: adapter,
      prompt: 'A futuristic city at sunset',
    })

    expect(mockSubscribe).toHaveBeenCalledTimes(1)

    const [model, options] = mockSubscribe.mock.calls[0]!
    expect(model).toBe('fal-ai/flux/dev')
    expect(options).toMatchObject({
      input: {
        prompt: 'A futuristic city at sunset',
      },
    })

    expect(result.images).toHaveLength(1)
    expect(result.images[0]!.url).toBe('https://fal.media/files/image1.png')
    expect(result.model).toBe('fal-ai/flux/dev')
  })

  it('generates multiple images', async () => {
    const mockResponse = createMockImageResponse([
      { url: 'https://fal.media/files/image1.png' },
      { url: 'https://fal.media/files/image2.png' },
    ])

    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    const result = await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A cute robot mascot',
      numberOfImages: 2,
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input).toMatchObject({
      num_images: 2,
    })

    expect(result.images).toHaveLength(2)
    expect(result.images[0]!.url).toBe('https://fal.media/files/image1.png')
    expect(result.images[1]!.url).toBe('https://fal.media/files/image2.png')
  })

  it('keeps a default num_images when the call omits numberOfImages', async () => {
    mockSubscribe.mockResolvedValueOnce(
      createMockImageResponse([{ url: 'https://fal.media/files/image1.png' }]),
    )

    const adapter = falImage('fal-ai/flux/dev', {
      apiKey: 'test-key',
      defaultModelOptions: { num_images: 3 },
    })

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A cute robot mascot',
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input.num_images).toBe(3)
  })

  it('lets an explicit numberOfImages replace a default num_images', async () => {
    mockSubscribe.mockResolvedValueOnce(
      createMockImageResponse([
        { url: 'https://fal.media/files/image1.png' },
        { url: 'https://fal.media/files/image2.png' },
      ]),
    )

    const adapter = falImage('fal-ai/flux/dev', {
      apiKey: 'test-key',
      defaultModelOptions: { num_images: 3 },
    })

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A cute robot mascot',
      numberOfImages: 2,
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input.num_images).toBe(2)
  })

  it('lets an explicit size replace a default image_size', async () => {
    mockSubscribe.mockResolvedValueOnce(
      createMockImageResponse([{ url: 'https://fal.media/files/image1.png' }]),
    )

    const adapter = falImage('fal-ai/flux/dev', {
      apiKey: 'test-key',
      defaultModelOptions: { image_size: 'square_hd' },
    })

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A cute robot mascot',
      size: 'landscape_4_3',
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input.image_size).toBe('landscape_4_3')
  })

  it('handles base64 image responses', async () => {
    const base64Data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const mockResponse = createMockImageResponse([
      { url: `data:image/png;base64,${base64Data}` },
    ])

    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    const result = await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A simple test image',
    })

    expect(result.images).toHaveLength(1)
    expect(result.images[0]!.b64Json).toBe(base64Data)
    expect(result.images[0]!.url).toBeUndefined()
  })

  it('passes image_size preset through model options', async () => {
    const mockResponse = createMockImageResponse([
      { url: 'https://fal.media/files/image.png' },
    ])

    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A wide landscape',
      modelOptions: { image_size: 'landscape_4_3' },
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input).toMatchObject({
      image_size: 'landscape_4_3',
    })
  })

  it('forwards request-specific abortSignal to fal.subscribe()', async () => {
    const mockResponse = createMockImageResponse([
      { url: 'https://fal.media/files/image.png' },
    ])
    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()
    const controller = new AbortController()

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A landscape',
      abortSignal: controller.signal,
    })

    expect(mockSubscribe).toHaveBeenCalledTimes(1)
    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.abortSignal).toBeInstanceOf(AbortSignal)
    // Must be request-scoped options, not a side effect of fal.config().
    expect(mockConfig).toHaveBeenCalled()
    for (const call of mockConfig.mock.calls) {
      expect(call[0]).not.toHaveProperty('abortSignal')
    }
  })

  it('forwards activity timeout as abortSignal to fal.subscribe()', async () => {
    const mockResponse = createMockImageResponse([
      { url: 'https://fal.media/files/image.png' },
    ])
    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A landscape',
      timeout: 60_000,
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.abortSignal).toBeInstanceOf(AbortSignal)
    expect(options.abortSignal.aborted).toBe(false)
  })

  it('passes custom image_size through model options', async () => {
    const mockResponse = createMockImageResponse([
      { url: 'https://fal.media/files/image.png' },
    ])

    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'A custom size image',
      modelOptions: { image_size: { width: 800, height: 600 } },
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input).toMatchObject({
      image_size: { width: 800, height: 600 },
    })
  })

  it('passes model options correctly', async () => {
    const mockResponse = createMockImageResponse([
      { url: 'https://fal.media/files/image.png' },
    ])

    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'Test',
      modelOptions: {
        num_inference_steps: 28,
        guidance_scale: 3.5,
        seed: 12345,
      },
    })

    const [, options] = mockSubscribe.mock.calls[0]!
    expect(options.input).toMatchObject({
      num_inference_steps: 28,
      guidance_scale: 3.5,
      seed: 12345,
    })
  })

  it('handles single image response format', async () => {
    const mockResponse = {
      data: {
        image: { url: 'https://fal.media/files/single.png' },
      },
      requestId: 'req-456',
    }

    mockSubscribe.mockResolvedValueOnce(mockResponse)

    const adapter = createAdapter()

    const result = await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'Single image test',
    })

    expect(result.images).toHaveLength(1)
    expect(result.images[0]!.url).toBe('https://fal.media/files/single.png')
  })

  it('throws error on SDK error', async () => {
    mockSubscribe.mockRejectedValueOnce(new Error('Model not found'))

    const adapter = createAdapter()

    await expect(
      generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'Test prompt',
      }),
    ).rejects.toThrow('Model not found')
  })

  it('configures client with API key', () => {
    falImage('fal-ai/flux/dev', { apiKey: 'my-api-key' })

    expect(mockConfig).toHaveBeenCalledWith({
      credentials: 'my-api-key',
      fetch: expect.any(Function),
    })
  })

  it('configures client with proxy URL and credentials when both provided', () => {
    falImage('fal-ai/flux/dev', {
      apiKey: 'my-api-key',
      proxyUrl: '/api/fal/proxy',
    })

    expect(mockConfig).toHaveBeenCalledWith({
      credentials: 'my-api-key',
      fetch: expect.any(Function),
      proxyUrl: '/api/fal/proxy',
    })
  })

  it('throws a descriptive error when image payload is missing a url', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        images: [{ not_a_url: 'oops' }],
      },
      requestId: 'req-bad-1',
    })

    const adapter = createAdapter()

    await expect(
      generateImage({ threadId: 'thread-1', adapter, prompt: 'bad payload' }),
    ).rejects.toThrow(/Invalid image payload from fal response/)
  })

  it('throws on unknown response shape (no images[] or image{})', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        image_url: 'https://fal.media/files/unexpected.png',
      },
      requestId: 'req-unknown-1',
    })

    const adapter = createAdapter()

    await expect(
      generateImage({ threadId: 'thread-1', adapter, prompt: 'unknown shape' }),
    ).rejects.toThrow(
      /Unexpected fal image response shape\. Expected images\[\] or image\{\}\. Got keys: image_url/,
    )
  })

  it('throws on unknown response shape with array under different key', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        output: [{ url: 'https://fal.media/files/output.png' }],
      },
      requestId: 'req-unknown-2',
    })

    const adapter = createAdapter()

    await expect(
      generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'unknown shape 2',
      }),
    ).rejects.toThrow(
      /Unexpected fal image response shape\. Expected images\[\] or image\{\}\. Got keys: output/,
    )
  })

  it('accepts bare string URLs in the images array', async () => {
    mockSubscribe.mockResolvedValueOnce({
      data: {
        images: ['https://fal.media/files/direct-string.png'],
      },
      requestId: 'req-str-1',
    })

    const adapter = createAdapter()

    const result = await generateImage({
      threadId: 'thread-1',
      adapter,
      prompt: 'string image',
    })
    expect(result.images).toHaveLength(1)
    expect(result.images[0]!.url).toBe(
      'https://fal.media/files/direct-string.png',
    )
  })

  it('surfaces fal billable units as usage', async () => {
    seedBillableUnits('req-billed-img', '4')
    mockSubscribe.mockResolvedValueOnce({
      data: { images: [{ url: 'https://fal.media/files/billed.png' }] },
      requestId: 'req-billed-img',
    })

    const result = await generateImage({
      threadId: 'thread-1',
      adapter: createAdapter(),
      prompt: 'billed image',
    })

    expect(result.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      billed: { quantity: 4, unit: 'units' },
    })
  })

  it('omits usage when fal does not report billable units', async () => {
    mockSubscribe.mockResolvedValueOnce(
      createMockImageResponse([
        { url: 'https://fal.media/files/unbilled.png' },
      ]),
    )

    const result = await generateImage({
      threadId: 'thread-1',
      adapter: createAdapter(),
      prompt: 'unbilled image',
    })

    expect(result.usage).toBeUndefined()
  })
})
