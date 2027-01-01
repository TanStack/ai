import { describe, expect, it } from 'vitest'
import { boolean, decide } from '@tanstack/ai'
import { createVercelGatewayDecider } from '../src/adapters/evaluate'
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
      model: 'typesafe-ai/jev',
      answers: { refund: { type: 'boolean', probability: 0.9 } },
      usage: { inputTokens: 12, outputTokens: 0 },
    })
  }
  await decide({
    adapter: createVercelGatewayDecider('typesafe-ai/jev', 'test-key', {
      fetch,
    }),
    state: 'I want my money back.',
    questions,
    ...(wrapped ? { wrapFetch: traceWrapper(wrapped) } : {}),
  })
  return sent
}

describe('Vercel AI Gateway decide() with wrapFetch', () => {
  it('gives the wrapper the real request', async () => {
    const wrapped: Array<SeenRequest> = []
    await send(wrapped)
    expect(wrapped).toHaveLength(1)
    expect(wrapped[0]?.url).toBe(
      'https://ai-gateway.vercel.sh/v4/ai/decision-model',
    )
    expect(wrapped[0]?.body).toMatchObject({
      stateParts: [{ type: 'text', text: 'I want my money back.' }],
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
