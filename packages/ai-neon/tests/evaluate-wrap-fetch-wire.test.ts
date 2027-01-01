import { describe, expect, it } from 'vitest'
import { boolean, decide } from '@tanstack/ai'
import { createNeonDecider } from '../src/adapters/evaluate'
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

/** Runs one decision. Gives back what the wrapper and the configured fetch saw. */
async function send(wrapped?: Array<SeenRequest>) {
  const sent: Array<SeenRequest> = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sent.push(await read(input, init))
    return Response.json({
      model: 'jev-1.13.0',
      answers: { refund: { type: 'noul', noul: 0.9 } },
      usage: { input_tokens: 12, output_tokens: 0 },
    })
  }
  await decide({
    adapter: createNeonDecider('typesafeai-jev-1-14-0', 'test-key', {
      baseURL: 'https://neon.test',
      fetch,
    }),
    state: 'I want my money back.',
    questions,
    ...(wrapped ? { wrapFetch: traceWrapper(wrapped) } : {}),
  })
  return sent
}

describe('Neon decide() with wrapFetch', () => {
  it('gives the wrapper the real request', async () => {
    const wrapped: Array<SeenRequest> = []
    await send(wrapped)
    expect(wrapped).toHaveLength(1)
    expect(wrapped[0]?.url).toBe('https://neon.test/typesafe/v1/systemone')
    expect(wrapped[0]?.body).toMatchObject({
      model: 'typesafeai-jev-1-14-0',
      state: 'I want my money back.',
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
