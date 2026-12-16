import { test, expect } from './fixtures'

/**
 * The gateway decision model answers each question by key. `decide()` with
 * the Vercel AI Gateway decider must map the choice, score and boolean
 * answers, the TypeSafe confidence, and the usage to the unified result.
 */
test('vercel-gateway decide maps choice, score and boolean answers', async ({
  request,
}) => {
  const response = await request.post('/api/vercel-gateway-decision')
  expect(response.status(), await response.text()).toBe(200)
  expect(await response.json()).toEqual({
    queue: {
      type: 'choice',
      value: 'billing',
      probability: 0.82,
      confidence: 0.88,
      probabilities: { billing: 0.82, tech: 0.12, sales: 0.06 },
    },
    urgency: {
      type: 'score',
      value: 'high',
      probability: 0.7,
      confidence: 0.77,
      score: 2,
      legend: { '0': 'low', '1': 'medium', '2': 'high' },
      probabilities: { '0': 0.1, '1': 0.2, '2': 0.7 },
    },
    refund: { type: 'boolean', value: true, probability: 0.93 },
    meta: {
      model: 'typesafe-ai/jev',
      usage: { promptTokens: 40, completionTokens: 6, totalTokens: 46 },
    },
  })
})
