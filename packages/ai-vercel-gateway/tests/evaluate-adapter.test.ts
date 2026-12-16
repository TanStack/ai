import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { EVALUATE_REFUSAL_CODE, EvaluateError } from '@tanstack/ai/adapters'
import { createVercelGatewayDecider } from '../src/adapters/evaluate'
import type { EvaluateOptions } from '@tanstack/ai/adapters'

const testLogger = resolveDebugOption(false)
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
  return { url: String(url), headers: new Headers(init?.headers), body }
}

function evaluateOptions(
  overrides?: Partial<EvaluateOptions>,
): EvaluateOptions {
  return {
    model: 'typesafe-ai/jev',
    state: 'The support agent issued a full refund to the customer.',
    questions: {
      refund: {
        type: 'noul',
        instructions: 'Was a refund issued?',
        criteria: { true: 'Money went back to the customer' },
      },
      queue: {
        type: 'choice',
        instructions: 'Which team should handle this ticket?',
        criteria: {
          billing: 'Payments, invoices, refunds',
          tech: null,
        },
      },
      urgency: {
        type: 'score',
        instructions: 'How urgent is this ticket?',
        criteria: ['low', 'medium', 'high'],
      },
    },
    logger: testLogger,
    ...overrides,
  }
}

const gatewayAnswers = {
  refund: { type: 'boolean', probability: 0.81 },
  queue: {
    type: 'choice',
    choice: 'billing',
    probabilities: { billing: 0.82, tech: 0.18 },
  },
  urgency: {
    type: 'score',
    score: 1.6,
    probabilities: { '0': 0.05, '1': 0.3, '2': 0.65 },
  },
}

it('POSTs a decision request and maps boolean, choice and score answers', async () => {
  fetchMock.mockResolvedValue(
    jsonResponse({
      answers: gatewayAnswers,
      model: 'typesafe-ai/jev-1.14.0',
      usage: { inputTokens: 12, outputTokens: 4 },
      providerMetadata: {
        typesafe: { confidence: { queue: 0.91, urgency: 0.78 } },
      },
    }),
  )

  const adapter = createVercelGatewayDecider('typesafe-ai/jev', 'gw_test_key')
  const result = await adapter.evaluate(
    evaluateOptions({
      modelOptions: {
        maxOutputTokens: 256,
        reasoning: 'low',
        gateway: { zeroDataRetention: true },
        typesafe: { effort: 'high' },
      },
    }),
  )

  const request = lastRequest()
  expect(request.url).toBe('https://ai-gateway.vercel.sh/v4/ai/decision-model')
  expect(request.headers.get('Authorization')).toBe('Bearer gw_test_key')
  expect(request.headers.get('ai-gateway-protocol-version')).toBe('0.0.1')
  expect(request.headers.get('ai-decision-model-specification-version')).toBe(
    '4',
  )
  expect(request.headers.get('ai-model-id')).toBe('typesafe-ai/jev')
  expect(request.body).toEqual({
    stateParts: [
      {
        type: 'text',
        text: 'The support agent issued a full refund to the customer.',
      },
    ],
    questions: {
      refund: {
        type: 'boolean',
        instructions: 'Was a refund issued?',
        criteria: { true: 'Money went back to the customer' },
      },
      queue: {
        type: 'choice',
        instructions: 'Which team should handle this ticket?',
        criteria: { billing: 'Payments, invoices, refunds', tech: null },
      },
      urgency: {
        type: 'score',
        instructions: 'How urgent is this ticket?',
        criteria: ['low', 'medium', 'high'],
      },
    },
    maxOutputTokens: 256,
    reasoning: 'low',
    providerOptions: {
      gateway: { zeroDataRetention: true },
      typesafe: { effort: 'high' },
    },
  })
  expect(result).toEqual({
    model: 'typesafe-ai/jev-1.14.0',
    answers: {
      refund: { type: 'noul', noul: 0.81 },
      queue: {
        type: 'choice',
        choice: 'billing',
        probabilities: { billing: 0.82, tech: 0.18 },
        confidence: 0.91,
      },
      urgency: {
        type: 'score',
        score: 1.6,
        legend: { '0': 'low', '1': 'medium', '2': 'high' },
        probabilities: { '0': 0.05, '1': 0.3, '2': 0.65 },
        confidence: 0.78,
      },
    },
    usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 },
  })
})

it('sends object state as one JSON part and a non-Jev model id in ai-model-id', async () => {
  fetchMock.mockResolvedValue(
    jsonResponse({ answers: { refund: gatewayAnswers.refund } }),
  )
  const ticket = { id: 7, messages: ['Charged twice', 'Please refund'] }

  const adapter = createVercelGatewayDecider(
    'perplexity/pplx-decider-v1.3',
    'gw_test_key',
  )
  const result = await adapter.evaluate(
    evaluateOptions({
      model: 'perplexity/pplx-decider-v1.3',
      state: ticket,
      questions: {
        refund: { type: 'noul', instructions: 'Was a refund asked for?' },
      },
    }),
  )

  const request = lastRequest()
  expect(request.headers.get('ai-model-id')).toBe(
    'perplexity/pplx-decider-v1.3',
  )
  expect(request.body).toEqual({
    stateParts: [{ type: 'json', value: ticket }],
    questions: {
      refund: { type: 'boolean', instructions: 'Was a refund asked for?' },
    },
  })
  expect(result).toEqual({
    model: 'perplexity/pplx-decider-v1.3',
    answers: { refund: { type: 'noul', noul: 0.81 } },
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  })
})

it('throws a refusal EvaluateError with usage, model and the other answers', async () => {
  fetchMock.mockResolvedValue(
    jsonResponse({
      answers: { ...gatewayAnswers, queue: { type: 'refusal' } },
      model: 'typesafe-ai/jev-1.14.0',
      usage: { inputTokens: 9, outputTokens: 2 },
    }),
  )

  const adapter = createVercelGatewayDecider('typesafe-ai/jev', 'gw_test_key')
  const error = await adapter.evaluate(evaluateOptions()).catch((e) => e)

  expect(error).toBeInstanceOf(EvaluateError)
  expect(error).toMatchObject({
    code: EVALUATE_REFUSAL_CODE,
    message: 'Vercel Gateway declined to answer question "queue"',
    model: 'typesafe-ai/jev-1.14.0',
    usage: { promptTokens: 9, completionTokens: 2, totalTokens: 11 },
    answers: {
      refund: { type: 'noul', noul: 0.81 },
      urgency: {
        type: 'score',
        score: 1.6,
        legend: { '0': 'low', '1': 'medium', '2': 'high' },
        probabilities: { '0': 0.05, '1': 0.3, '2': 0.65 },
        confidence: 0,
      },
    },
  })
  expect(error.answers).not.toHaveProperty('queue')
})

it('throws when an answer has an unexpected shape', async () => {
  fetchMock.mockResolvedValue(
    jsonResponse({ answers: { refund: { type: 'boolean' } } }),
  )

  const adapter = createVercelGatewayDecider('typesafe-ai/jev', 'gw_test_key')

  await expect(adapter.evaluate(evaluateOptions())).rejects.toThrow(
    'Vercel Gateway decision answer "refund" had an unexpected shape',
  )
})

it('throws with status when the decision request is not OK', async () => {
  fetchMock.mockResolvedValue(
    new Response('gateway down', {
      status: 503,
      statusText: 'Service Unavailable',
    }),
  )

  const adapter = createVercelGatewayDecider('typesafe-ai/jev', 'gw_test_key')

  await expect(adapter.evaluate(evaluateOptions())).rejects.toMatchObject({
    status: 503,
    message:
      'Vercel Gateway decision request failed: 503 Service Unavailable — gateway down',
  })
})
