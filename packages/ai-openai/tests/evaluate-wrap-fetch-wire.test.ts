import { afterEach, describe, expect, it, vi } from 'vitest'
import { boolean, decide } from '@tanstack/ai'
import { createOpenaiDecider } from '../src/adapters/evaluate'
import type { FetchWrapper } from '@tanstack/ai'

const questions = {
  refund: boolean({ instructions: 'Is the customer asking for a refund?' }),
}

/** One request as a fetch saw it. */
interface SeenRequest {
  url: string
  headers: Headers
  body: unknown
}

async function read(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<SeenRequest> {
  const request = new Request(input, init)
  return {
    url: request.url,
    headers: request.headers,
    body: await request.json(),
  }
}

/** A wrapper that keeps each request, adds one header, then calls the next fetch. */
function traceWrapper(seen: Array<SeenRequest>): FetchWrapper {
  return (next) => async (input, init) => {
    seen.push(await read(input, init))
    const headers = new Headers(init?.headers)
    headers.set('x-trace-id', 'trace-1')
    return next(input, { ...init, headers })
  }
}

function setup() {
  const sent: Array<SeenRequest> = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sent.push(await read(input, init))
    return Response.json({
      model: 'gpt-6-luna',
      answers: [{ type: 'predicate', name: 'refund', probability: 0.9 }],
      usage: { input_tokens: 12, output_tokens: 0, total_tokens: 12 },
    })
  }
  const adapter = createOpenaiDecider('gpt-6-luna', 'test-key', {
    fetch,
    maxRetries: 0,
  })
  return { adapter, sent }
}

async function send(wrapped?: Array<SeenRequest>) {
  const { adapter, sent } = setup()
  await decide({
    adapter,
    state: 'I want my money back.',
    questions,
    ...(wrapped ? { wrapFetch: traceWrapper(wrapped) } : {}),
  })
  return sent
}

describe('OpenAI decide() with wrapFetch', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('keeps the original base URL when the environment changes', async () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://first.example/v1')
    const { adapter, sent } = setup()
    vi.stubEnv('OPENAI_BASE_URL', 'https://second.example/v1')

    const call = { adapter, state: 'Refund please.', questions }
    await decide(call)
    await decide({ ...call, wrapFetch: (next) => next })

    expect(sent.map((request) => request.url)).toEqual([
      'https://first.example/v1/decisions',
      'https://first.example/v1/decisions',
    ])
  })

  it('gives the wrapper the real request', async () => {
    const wrapped: Array<SeenRequest> = []
    await send(wrapped)
    expect(wrapped).toHaveLength(1)
    expect(wrapped[0]?.url).toBe('https://api.openai.com/v1/decisions')
    expect(wrapped[0]?.body).toMatchObject({
      model: 'gpt-6-luna',
      input: 'I want my money back.',
    })
  })

  it('runs the configured fetch inside the wrapper', async () => {
    const sent = await send([])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.headers.get('x-trace-id')).toBe('trace-1')
    expect(sent[0]?.headers.get('authorization')).toBe('Bearer test-key')
  })

  it('sends the request unchanged without a wrapper', async () => {
    const sent = await send()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.headers.has('x-trace-id')).toBe(false)
  })
})
