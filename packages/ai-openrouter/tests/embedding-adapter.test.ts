import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embed } from '@tanstack/ai'
import {
  createOpenRouterEmbedding,
  openRouterEmbedding,
} from '../src/adapters/embedding'

const fetchMock = vi.fn<typeof fetch>()
const model = 'openai/text-embedding-3-small'
const adapter = () =>
  createOpenRouterEmbedding(model, 'test-key', {
    retryConfig: { strategy: 'none' },
  })
function response(
  usage?: { prompt_tokens: number; total_tokens: number; cost?: number },
  indexed = true,
) {
  return new Response(
    JSON.stringify({
      object: 'list',
      model,
      data: indexed
        ? [
            { object: 'embedding', index: 1, embedding: [0, 1] },
            { object: 'embedding', index: 0, embedding: [1, 0] },
          ]
        : [{ object: 'embedding', embedding: [1, 0] }],
      usage,
    }),
    { headers: { 'content-type': 'application/json' } },
  )
}
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
async function request() {
  const input = fetchMock.mock.calls[0]?.[0]
  if (!(input instanceof Request)) throw new Error('Expected a Request')
  return { request: input, body: await input.clone().json() }
}
describe('OpenRouter embeddings', () => {
  it('embeds a single string and handles missing optional metadata', async () => {
    fetchMock.mockResolvedValue(response(undefined, false))
    const result = await embed({ adapter: adapter(), input: 'hello' })
    expect(result.embeddings).toEqual([{ index: 0, vector: [1, 0] }])
    expect(result.id).toMatch(/^openrouter-/)
    expect(result.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    })
    const sent = await request()
    expect(sent.request.url).toBe('https://openrouter.ai/api/v1/embeddings')
    expect(sent.request.headers.get('authorization')).toBe('Bearer test-key')
    expect(sent.body).toEqual({
      model,
      input: ['hello'],
      encoding_format: 'float',
    })
  })
  it.each([0, 0.001])(
    'orders batch vectors and preserves cost %s',
    async (cost) => {
      fetchMock.mockResolvedValue(
        response({ prompt_tokens: 4, total_tokens: 4, cost }),
      )
      const result = await embed({
        adapter: adapter(),
        input: ['first', 'second'],
      })
      expect(result.embeddings).toEqual([
        { index: 0, vector: [1, 0] },
        { index: 1, vector: [0, 1] },
      ])
      expect(result.usage).toEqual({
        promptTokens: 4,
        completionTokens: 0,
        totalTokens: 4,
        cost,
      })
    },
  )
  it('forwards dimensions, routing, and default model options for custom models', async () => {
    fetchMock.mockResolvedValue(
      response({ prompt_tokens: 1, total_tokens: 1 }, false),
    )
    await embed({
      adapter: createOpenRouterEmbedding('custom/embed:free', 'test-key', {
        defaultModelOptions: {
          user: 'user-1',
          provider: { order: ['OpenAI'] },
        },
      }),
      input: 'hello',
      dimensions: 2,
      modelOptions: {
        provider: { allowFallbacks: false },
        inputType: 'search_query',
      },
    })
    expect((await request()).body).toEqual({
      model: 'custom/embed:free',
      input: ['hello'],
      dimensions: 2,
      encoding_format: 'float',
      user: 'user-1',
      provider: { allow_fallbacks: false },
      input_type: 'search_query',
    })
  })
  it('reads the environment key', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'env-key')
    fetchMock.mockResolvedValue(response(undefined, false))
    await embed({ adapter: openRouterEmbedding(model), input: 'hello' })
    expect((await request()).request.headers.get('authorization')).toBe(
      'Bearer env-key',
    )
  })
  it('omits absent cost', async () => {
    fetchMock.mockResolvedValue(
      response({ prompt_tokens: 1, total_tokens: 1 }, false),
    )
    expect(
      (await embed({ adapter: adapter(), input: 'hello' })).usage,
    ).not.toHaveProperty('cost')
  })
  it('propagates API errors', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: 401, message: 'Invalid key' } }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    )
    await expect(
      embed({ adapter: adapter(), input: 'hello' }),
    ).rejects.toThrow()
  })
  it('forwards cancellation to the network request', async () => {
    const controller = new AbortController()
    fetchMock.mockImplementation(async (input) => {
      if (!(input instanceof Request)) throw new Error('Expected Request')
      return new Promise<Response>((_, reject) => {
        input.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
        controller.abort()
      })
    })
    await expect(
      embed({
        adapter: adapter(),
        input: 'hello',
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow()
    expect((await request()).request.signal.aborted).toBe(true)
  })
  it('rejects unexpected base64 vectors', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          object: 'list',
          model,
          data: [{ object: 'embedding', embedding: 'AAAA' }],
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    )
    await expect(embed({ adapter: adapter(), input: 'hello' })).rejects.toThrow(
      'base64',
    )
  })
})

it('restricts known and custom embedding models to text inputs', () => {
  const check = () => {
    const known = createOpenRouterEmbedding(
      'openai/text-embedding-3-small',
      'test-key',
    )
    const custom = createOpenRouterEmbedding('custom/embed:free', 'test-key')
    void embed({ adapter: known, input: { type: 'text', content: 'hello' } })
    void embed({ adapter: custom, input: ['hello'] })
    const image = {
      type: 'image',
      source: { type: 'url', value: 'https://example.com/image.png' },
    } as const
    // @ts-expect-error Known models only accept text inputs.
    void embed({ adapter: known, input: image })
    // @ts-expect-error Custom model identifiers also use this text-only adapter.
    void embed({ adapter: custom, input: image })
  }
  void check
})
