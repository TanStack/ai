import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createImageOptions, generateImage } from '@tanstack/ai'
import {
  OpenAICompatibleImageAdapter,
  openaiCompatibleImage,
} from '../src/compatible'
import type { MediaPrompt } from '@tanstack/ai'
import type { OpenAICompatibleImageConfig } from '../src/compatible'

const config = {
  apiKey: 'local',
  baseURL: 'http://localhost:1234/v1',
  maxRetries: 0,
} satisfies OpenAICompatibleImageConfig
const activity = { threadId: 'compatible-image', debug: false } as const

function setup(response: object = {}) {
  const requests: Array<Request> = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push(new Request(url, init))
    return Response.json({ data: [{ b64_json: 'image-bytes' }], ...response })
  }
  const adapter = openaiCompatibleImage('my/image-model:v1', {
    ...config,
    fetch,
  })
  return { adapter, requests, fetch }
}

describe('openaiCompatibleImage', () => {
  it('exports a text-only image adapter preserving arbitrary model literals', () => {
    const { adapter } = setup()
    expect(adapter).toBeInstanceOf(OpenAICompatibleImageAdapter)
    expect(adapter.kind).toBe('image')
    expect(adapter.name).toBe('openai-compatible')
    expectTypeOf(adapter.model).toEqualTypeOf<'my/image-model:v1'>()
    createImageOptions({
      ...activity,
      adapter,
      prompt: 'A guitar',
      size: '768x512',
    })
    createImageOptions({
      ...activity,
      adapter,
      prompt: [
        // @ts-expect-error compatible images accept text only
        { type: 'image', source: { type: 'url', value: 'https://x/a.png' } },
      ],
    })
  })

  it('posts only model and prompt when activity options are omitted', async () => {
    const { adapter, requests } = setup()
    const result = await generateImage({
      ...activity,
      adapter,
      prompt: 'A guitar',
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('http://localhost:1234/v1/images/generations')
    expect(requests[0]?.method).toBe('POST')
    expect(await requests[0]?.json()).toEqual({
      model: 'my/image-model:v1',
      prompt: 'A guitar',
    })
    expect(result.id).toMatch(/^openai-compatible-/)
    expect(result.model).toBe('my/image-model:v1')
    expect(result.images).toEqual([{ b64Json: 'image-bytes' }])
    expect(result.usage).toBeUndefined()
  })

  it('forwards config and provider options with activity fields taking precedence', async () => {
    const { requests, fetch } = setup()
    const adapter = openaiCompatibleImage('arbitrary-model', {
      ...config,
      fetch,
      name: 'local-images',
      apiKey: async () => 'rotating-key',
      defaultHeaders: { 'x-provider': 'custom' },
      defaultModelOptions: { quality: 'draft', steps: 4 },
    })
    const result = await generateImage({
      ...activity,
      adapter,
      prompt: [{ type: 'text', content: 'A guitar' }],
      numberOfImages: 2,
      size: '768x512',
      modelOptions: {
        model: 'cannot-override',
        prompt: 'cannot-override',
        n: 99,
        size: 'cannot-override',
        quality: 'high',
        response_format: 'b64_json',
        stream: true,
      },
    })
    expect(result.id).toMatch(/^local-images-/)
    expect(requests[0]?.headers.get('authorization')).toBe(
      'Bearer rotating-key',
    )
    expect(requests[0]?.headers.get('x-provider')).toBe('custom')
    expect(await requests[0]?.json()).toEqual({
      model: 'arbitrary-model',
      prompt: 'A guitar',
      n: 2,
      size: '768x512',
      quality: 'high',
      steps: 4,
      response_format: 'b64_json',
    })
  })

  it('keeps provider n and size when activity fields are omitted and normalizes URLs', async () => {
    const { adapter, requests } = setup({
      data: [
        {
          url: 'https://example.com/image.png',
          revised_prompt: 'A revised guitar',
        },
        {},
      ],
    })
    const result = await generateImage({
      ...activity,
      adapter,
      prompt: 'A guitar',
      modelOptions: { n: 3, size: '512x512', response_format: 'url' },
    })
    expect(await requests[0]?.json()).toEqual({
      model: 'my/image-model:v1',
      prompt: 'A guitar',
      n: 3,
      size: '512x512',
      response_format: 'url',
    })
    expect(result.images).toEqual([
      {
        url: 'https://example.com/image.png',
        revisedPrompt: 'A revised guitar',
      },
    ])
  })

  it('preserves revised prompts on base64 images and native image usage', async () => {
    const { adapter } = setup({
      data: [{ b64_json: 'bytes', revised_prompt: '' }],
      usage: { input_tokens: 3, output_tokens: 5, total_tokens: 8 },
    })
    const result = await generateImage({
      ...activity,
      adapter,
      prompt: 'A guitar',
    })
    expect(result.images).toEqual([{ b64Json: 'bytes', revisedPrompt: '' }])
    expect(result.usage).toMatchObject({
      promptTokens: 3,
      completionTokens: 5,
      totalTokens: 8,
    })
  })

  it.each([undefined, [], [{}]])(
    'rejects empty image responses (%j)',
    async (data) => {
      const { adapter } = setup({ data })
      await expect(
        generateImage({ ...activity, adapter, prompt: 'A guitar' }),
      ).rejects.toThrow('openai-compatible: image response contained no images')
    },
  )

  it('retains billed usage on empty responses', async () => {
    const { adapter } = setup({
      data: [],
      usage: { input_tokens: 3, output_tokens: 5, total_tokens: 8 },
    })
    await expect(
      generateImage({ ...activity, adapter, prompt: 'A guitar' }),
    ).rejects.toMatchObject({
      usage: { promptTokens: 3, completionTokens: 5, totalTokens: 8 },
    })
  })

  it.each(['image', 'audio', 'video', 'model3d'] as const)(
    'rejects %s prompt parts before fetching',
    async (type) => {
      const { adapter, requests } = setup()
      const prompt: MediaPrompt = [
        { type: 'text', content: 'A guitar' },
        { type, source: { type: 'url', value: 'https://example.com/media' } },
      ]
      await expect(
        // @ts-expect-error runtime validation for callers without text-only types
        generateImage({ ...activity, adapter, prompt }),
      ).rejects.toThrow('text-only prompt')
      expect(requests).toHaveLength(0)
    },
  )

  it.each([
    { b64Json: '/9j/4AAQ', contentType: 'image/jpeg' },
    { b64Json: 'UklGRgAAAABXRUJQ', contentType: 'image/webp' },
    { b64Json: 'iVBORw0KGgo=', contentType: 'image/png' },
  ])(
    'detects $contentType from base64 bytes',
    async ({ b64Json, contentType }) => {
      const { adapter } = setup({ data: [{ b64_json: b64Json }] })
      const result = await generateImage({
        ...activity,
        adapter,
        prompt: 'A guitar',
      })
      expect(result.images).toEqual([{ b64Json, contentType }])
    },
  )

  it.each([
    ['svg', 'image/svg+xml'],
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['gif', 'image/gif'],
  ])(
    'maps output_format %s to %s',
    async (outputFormat, contentType) => {
      const { adapter } = setup({
        output_format: outputFormat,
        data: [{ b64_json: 'unrecognized-bytes' }],
      })
      const result = await generateImage({
        ...activity,
        adapter,
        prompt: 'A guitar',
      })
      expect(result.images).toEqual([
        { b64Json: 'unrecognized-bytes', contentType },
      ])
    },
  )

  it('sniffs bytes when output_format is not a known token', async () => {
    const { adapter } = setup({
      output_format: 'tiff',
      data: [{ b64_json: '/9j/4AAQ' }],
    })
    const result = await generateImage({
      ...activity,
      adapter,
      prompt: 'A guitar',
    })
    expect(result.images).toEqual([
      { b64Json: '/9j/4AAQ', contentType: 'image/jpeg' },
    ])
  })

  it('preserves the provider output format when bytes cannot be identified', async () => {
    const { adapter } = setup({
      output_format: 'webp',
      data: [
        { b64_json: 'unrecognized-bytes', revised_prompt: 'A revised guitar' },
      ],
    })
    const result = await generateImage({
      ...activity,
      adapter,
      prompt: 'A guitar',
    })
    expect(result.images).toEqual([
      {
        b64Json: 'unrecognized-bytes',
        contentType: 'image/webp',
        revisedPrompt: 'A revised guitar',
      },
    ])
  })

  it('rejects empty text before fetching', async () => {
    const { adapter, requests } = setup()
    await expect(
      generateImage({ ...activity, adapter, prompt: '' }),
    ).rejects.toThrow('Prompt cannot be empty')
    expect(requests).toHaveLength(0)
  })

  it('propagates provider errors', async () => {
    const adapter = openaiCompatibleImage('custom', {
      ...config,
      fetch: () =>
        Promise.resolve(
          Response.json(
            { error: { message: 'Model unavailable' } },
            { status: 400 },
          ),
        ),
    })
    await expect(
      generateImage({ ...activity, adapter, prompt: 'A guitar' }),
    ).rejects.toThrow('Model unavailable')
  })

  it('passes activity cancellation to fetch', async () => {
    let resolveStarted!: (signal: AbortSignal) => void
    const started = new Promise<AbortSignal>((resolve) => {
      resolveStarted = resolve
    })
    const aborted = vi.fn()
    const adapter = openaiCompatibleImage('custom', {
      ...config,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal
          if (!signal) throw new Error('Missing signal')
          resolveStarted(signal)
          signal.addEventListener(
            'abort',
            () => {
              aborted()
              reject(new DOMException('Aborted', 'AbortError'))
            },
            { once: true },
          )
        }),
    })
    const controller = new AbortController()
    const result = generateImage({
      ...activity,
      adapter,
      prompt: 'A guitar',
      abortSignal: controller.signal,
    })
    const rejected = expect(result).rejects.toThrow()
    const signal = await started
    controller.abort()
    await rejected
    expect(signal.aborted).toBe(true)
    expect(aborted).toHaveBeenCalledOnce()
  })
})
