import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createEmbedOptions, embed } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import {
  OpenAICompatibleEmbeddingAdapter,
  openaiCompatibleEmbedding,
} from '../src/compatible'
import type { OpenAICompatibleEmbeddingConfig } from '../src/compatible'

const config = {
  apiKey: 'local',
  baseURL: 'http://localhost:1234/v1',
  maxRetries: 0,
} satisfies OpenAICompatibleEmbeddingConfig

function setup(response: object = {}) {
  const requests: Array<Request> = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push(new Request(url, init))
    return Response.json({
      model: 'served-model',
      data: [{ embedding: [0.1, 0.2], index: 0 }],
      usage: { prompt_tokens: 3, total_tokens: 3 },
      ...response,
    })
  }
  const adapter = openaiCompatibleEmbedding('custom-embedding-model', {
    ...config,
    fetch,
  })
  return { adapter, requests, fetch }
}

describe('openaiCompatibleEmbedding', () => {
  it('exports the adapter and config, preserving arbitrary model literals', () => {
    const { adapter } = setup()
    expect(adapter).toBeInstanceOf(OpenAICompatibleEmbeddingAdapter)
    expect(adapter.kind).toBe('embedding')
    expect(adapter.name).toBe('openai-compatible')
    expectTypeOf(adapter.model).toEqualTypeOf<'custom-embedding-model'>()
    const options = createEmbedOptions({
      adapter,
      input: ['Hello', { type: 'text', content: 'world' }],
      modelOptions: { input_type: 'query' },
    })
    expect(options.adapter).toBe(adapter)
    createEmbedOptions({
      adapter,
      // @ts-expect-error compatible embeddings accept text only
      input: {
        type: 'image',
        source: { type: 'url', value: 'https://x/a.png' },
      },
    })
  })

  it('posts single text to the configured embeddings endpoint', async () => {
    const { adapter, requests } = setup()
    const result = await embed({ adapter, input: 'Hello world', debug: false })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('http://localhost:1234/v1/embeddings')
    expect(requests[0]?.method).toBe('POST')
    expect(await requests[0]?.json()).toEqual({
      model: 'custom-embedding-model',
      input: ['Hello world'],
      encoding_format: 'float',
    })
    expect(result.id).toMatch(/^openai-compatible-/)
    expect(result.model).toBe('served-model')
    expect(result.embeddings).toEqual([{ vector: [0.1, 0.2], index: 0 }])
    expect(result.usage).toEqual({
      promptTokens: 3,
      completionTokens: 0,
      totalTokens: 3,
    })
  })

  it('sorts returned embeddings by input index', async () => {
    const { adapter, requests } = setup({
      data: [
        { embedding: [3, 4], index: 1 },
        { embedding: [1, 2], index: 0 },
      ],
    })
    const result = await embed({
      adapter,
      input: ['first', 'second'],
      debug: false,
    })
    expect(await requests[0]?.json()).toMatchObject({
      input: ['first', 'second'],
    })
    expect(result.embeddings).toEqual([
      { vector: [1, 2], index: 0 },
      { vector: [3, 4], index: 1 },
    ])
  })

  it('uses array position when mock data items omit index', async () => {
    const { adapter } = setup({
      data: [{ embedding: [1, 2] }, { embedding: [3, 4] }],
    })
    const result = await embed({
      adapter,
      input: ['first', 'second'],
      debug: false,
    })
    expect(result.embeddings).toEqual([
      { vector: [1, 2], index: 0 },
      { vector: [3, 4], index: 1 },
    ])
  })

  it('forwards dimensions, custom options, headers, fetch, and token credentials', async () => {
    const { requests, fetch } = setup()
    const adapter = openaiCompatibleEmbedding('my/model:v1', {
      ...config,
      apiKey: async () => 'rotating-key',
      name: 'local-provider',
      defaultHeaders: { 'x-provider': 'custom' },
      fetch,
      defaultModelOptions: { input_type: 'document', truncate: true },
    })
    const result = await embed({
      adapter,
      input: 'hello',
      dimensions: 2,
      modelOptions: {
        input_type: 'query',
        model: 'cannot-override',
        input: ['cannot-override'],
        encoding_format: 'base64',
        dimensions: 99,
      },
      debug: false,
    })
    expect(adapter.name).toBe('local-provider')
    expect(result.id).toMatch(/^local-provider-/)
    expect(requests[0]?.headers.get('x-provider')).toBe('custom')
    expect(requests[0]?.headers.get('authorization')).toBe(
      'Bearer rotating-key',
    )
    expect(await requests[0]?.json()).toEqual({
      model: 'my/model:v1',
      input: ['hello'],
      encoding_format: 'float',
      dimensions: 2,
      input_type: 'query',
      truncate: true,
    })
  })

  it('does not impose the OpenAI batch limit', async () => {
    const input = Array.from({ length: 2049 }, (_, i) => `text ${i}`)
    const { adapter, requests } = setup({
      data: input.map((_, index) => ({ embedding: [index], index })),
    })
    const result = await embed({ adapter, input, debug: false })
    expect(requests).toHaveLength(1)
    expect(await requests[0]?.json()).toMatchObject({ input })
    expect(result.embeddings).toHaveLength(2049)
  })

  it('allows missing usage and falls back to the configured model', async () => {
    const { adapter } = setup({ usage: undefined, model: undefined })
    const result = await embed({ adapter, input: 'hello', debug: false })
    expect(result.usage).toBeUndefined()
    expect(result.model).toBe('custom-embedding-model')
  })

  it('normalizes partial usage without NaN counts', async () => {
    const { adapter } = setup({ usage: { prompt_tokens: 4 } })
    const result = await embed({ adapter, input: 'hello', debug: false })
    expect(result.usage).toEqual({
      promptTokens: 4,
      completionTokens: 0,
      totalTokens: 4,
    })
  })

  it('propagates cancellation to custom fetch', async () => {
    const controller = new AbortController()
    let signal: AbortSignal | null | undefined
    const fetch: typeof globalThis.fetch = (_url, init) => {
      signal = init?.signal
      controller.abort(new Error('caller cancelled'))
      return Promise.reject(controller.signal.reason)
    }
    const adapter = openaiCompatibleEmbedding('local', { ...config, fetch })
    await expect(
      embed({
        adapter,
        input: 'hello',
        abortSignal: controller.signal,
        debug: false,
      }),
    ).rejects.toThrow()
    expect(signal).toBeDefined()
    expect(signal?.aborted).toBe(true)
  })

  it('rejects API errors with the provider message and status', async () => {
    const adapter = openaiCompatibleEmbedding('local', {
      ...config,
      fetch: async () =>
        Response.json({ error: { message: 'unknown model' } }, { status: 400 }),
    })
    await expect(
      embed({ adapter, input: 'hello', debug: false }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('unknown model'),
    })
  })

  it('rejects image inputs from untyped callers before fetching', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const adapter = openaiCompatibleEmbedding('local', { ...config, fetch })
    await expect(
      adapter.createEmbeddings({
        model: 'local',
        input: [
          { type: 'image', source: { type: 'url', value: 'https://x/a.png' } },
        ],
        logger: resolveDebugOption(false),
      }),
    ).rejects.toThrow('only supports text embedding inputs')
    expect(fetch).not.toHaveBeenCalled()
  })
})
