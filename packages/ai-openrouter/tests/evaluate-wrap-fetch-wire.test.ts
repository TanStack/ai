import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boolean, decide } from '@tanstack/ai'
import { createOpenRouterDecider } from '../src/adapters/evaluate'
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

/** The global fetch, which the adapter sends with. */
const globalSent: Array<SeenRequest> = []

beforeEach(() => {
  globalSent.length = 0
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      globalSent.push(await read(input, init))
      return Response.json({
        model: 'jev-1.13.0',
        answers: { refund: { type: 'noul', noul: 0.9 } },
        usage: { input_tokens: 12, output_tokens: 0 },
      })
    },
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Runs one decision. Gives back what the wrapper and the global fetch saw. */
async function send(wrapFetch?: FetchWrapper) {
  await decide({
    adapter: createOpenRouterDecider('~typesafe/jev-latest', 'test-key'),
    state: 'I want my money back.',
    questions,
    ...(wrapFetch ? { wrapFetch } : {}),
  })
  return globalSent
}

describe('OpenRouter decide() with wrapFetch', () => {
  it('gives the wrapper the real request', async () => {
    const wrapped: Array<SeenRequest> = []
    await send(traceWrapper(wrapped))
    expect(wrapped).toHaveLength(1)
    expect(wrapped[0]?.url).toBe('https://openrouter.ai/api/alpha/decisions')
    expect(wrapped[0]?.body).toMatchObject({
      model: '~typesafe/jev-latest',
      state: 'I want my money back.',
    })
  })

  it('runs the global fetch inside the wrapper', async () => {
    const sent = await send(traceWrapper([]))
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
