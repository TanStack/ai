import { test, expect } from './fixtures'

const RANKING = [
  {
    index: 1,
    score: 0.98,
    document: { id: 'rain', text: 'rainy afternoon in the city' },
  },
  {
    index: 2,
    score: 0.3,
    document: { id: 'snow', text: 'snow in the mountains' },
  },
  {
    index: 0,
    score: 0.1,
    document: { id: 'sun', text: 'sunny day at the beach' },
  },
]

for (const top of ['1', 'all']) {
  test(`vercel-gateway rerank cohere/rerank-v3.5: ${top === '1' ? 'top result' : 'all results'}`, async ({
    request,
    testId,
  }) => {
    const params = new URLSearchParams({ top, testId })
    const response = await request.post(`/api/vercel-gateway-rerank?${params}`)
    expect(response.status(), await response.text()).toBe(200)
    const expectedRanking = RANKING.slice(0, top === '1' ? 1 : 3)
    expect(await response.json()).toEqual({
      id: expect.any(String),
      model: 'cohere/rerank-v3.5',
      ranking: expectedRanking,
      rerankedDocuments: expectedRanking.map(({ document }) => document),
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      originalDocumentsPreserved: true,
    })
  })
}
