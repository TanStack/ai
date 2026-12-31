import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { rerank } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createVercelGatewayRerank } from '../src/adapters/rerank'
import type { RerankOptions } from '@tanstack/ai'
import type { VercelGatewayRerankProviderOptions } from '../src/adapters/rerank'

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

function rerankOptions(
  overrides?: Partial<RerankOptions<VercelGatewayRerankProviderOptions>>,
): RerankOptions<VercelGatewayRerankProviderOptions> {
  return {
    model: 'cohere/rerank-v3.5',
    query: 'talk about rain',
    documents: ['sunny day', 'rainy afternoon'],
    logger: resolveDebugOption(false),
    ...overrides,
  }
}

const adapter = createVercelGatewayRerank('cohere/rerank-v3.5', 'test-key')

it('POSTs to /v4/ai/reranking-model and maps the ranking', async () => {
  fetchMock.mockResolvedValue(
    jsonResponse({
      ranking: [
        { index: 1, relevanceScore: 0.92 },
        { index: 0, relevanceScore: 0.11 },
      ],
    }),
  )

  const result = await adapter.rerank(
    rerankOptions({
      topN: 2,
      modelOptions: {
        providerOptions: { cohere: { maxTokensPerDoc: 512 } },
        gateway: { order: ['cohere'] },
      },
    }),
  )

  const { url, init, body } = lastRequest()
  expect(url).toBe('https://ai-gateway.vercel.sh/v4/ai/reranking-model')
  expect(init?.headers).toMatchObject({
    Authorization: 'Bearer test-key',
    'ai-model-id': 'cohere/rerank-v3.5',
    'ai-reranking-model-specification-version': '4',
    'ai-gateway-protocol-version': '0.0.1',
  })
  expect(body).toEqual({
    query: 'talk about rain',
    documents: { type: 'text', values: ['sunny day', 'rainy afternoon'] },
    topN: 2,
    providerOptions: {
      cohere: { maxTokensPerDoc: 512 },
      gateway: { order: ['cohere'] },
    },
  })
  expect(result.ranking).toEqual([
    { index: 1, score: 0.92 },
    { index: 0, score: 0.11 },
  ])
  expect(result.id).toMatch(/^vercel-gateway-/)
})

it('sends no topN or providerOptions when none are set', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ ranking: [] }))

  await adapter.rerank(rerankOptions())

  expect(lastRequest().body).toEqual({
    query: 'talk about rain',
    documents: { type: 'text', values: ['sunny day', 'rainy afternoon'] },
  })
})

it('sends object documents as JSON text and returns the originals through rerank()', async () => {
  fetchMock.mockResolvedValue(
    jsonResponse({ ranking: [{ index: 1, relevanceScore: 0.8 }] }),
  )

  const result = await rerank({
    adapter,
    query: 'rain',
    documents: [{ title: 'Sun' }, { title: 'Rain' }],
  })

  expect(lastRequest().body).toMatchObject({
    documents: {
      type: 'text',
      values: ['{"title":"Sun"}', '{"title":"Rain"}'],
    },
  })
  expect(result.rerankedDocuments).toEqual([{ title: 'Rain' }])
})

it('forwards the abort signal to fetch', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ ranking: [] }))
  const controller = new AbortController()

  await adapter.rerank(rerankOptions({ abortSignal: controller.signal }))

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
    adapter.rerank(
      rerankOptions({
        logger: resolveDebugOption({ logger: userLogger, errors: true }),
      }),
    ),
  ).rejects.toMatchObject({ status: 429 })
  expect(userLogger.error).toHaveBeenCalledWith(
    expect.stringContaining('vercel-gateway.rerank fatal'),
    expect.anything(),
  )
})

it('throws when the response has no ranking', async () => {
  fetchMock.mockResolvedValue(jsonResponse({ results: [] }))

  await expect(adapter.rerank(rerankOptions())).rejects.toThrow(
    'vercel-gateway: rerank response was missing ranking',
  )
})

it('throws when a ranking entry has no relevanceScore', async () => {
  fetchMock.mockResolvedValue(
    jsonResponse({ ranking: [{ index: 0, score: 0.5 }] }),
  )

  await expect(adapter.rerank(rerankOptions())).rejects.toThrow(
    'vercel-gateway: rerank response had an unexpected ranking entry',
  )
})
