/**
 * After a terminal Responses event the adapters stop reading, which makes the
 * OpenAI SDK abort the request. A gateway then logs the finished call as a
 * client cancel (499). The adapters give the body a short time to end by
 * itself and only then abort it (#1965).
 */
import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'
import { createOpenAIClient } from '../src/client/client'
import type { ClientOptions } from 'openai'
import type { OpenAIClientLike } from '../src/client'

type Fetch = NonNullable<ClientOptions['fetch']>

const logger = resolveDebugOption(false)
const model = 'gpt-5.5'
const completed = {
  type: 'response.completed',
  response: {
    id: 'response-1',
    model,
    status: 'completed',
    output: [
      {
        type: 'message',
        id: 'message-1',
        role: 'assistant',
        content: [{ type: 'output_text', text: '{"a":1}', annotations: [] }],
      },
    ],
  },
}

class Responses extends OpenAIBaseResponsesTextAdapter<string> {}

/**
 * The SDK client as an `OpenAIClientLike`. Its method types take the SDK
 * request params, ours take the generated bodies; the runtime calls match.
 * This test needs the SDK `Stream`: only it gives the drain an `abort`.
 */
const sdkClient = (client: OpenAI) => client as unknown as OpenAIClientLike

interface Seen {
  /** Whether the request was aborted when the body ended by itself. */
  aborted: boolean
  cancelled?: boolean
  signal?: AbortSignal | null
  body?: ReadableStream<Uint8Array>
  close?: () => void
}

/** Sends one event and optionally DONE. The body stays open if closeAfterMs is null. */
function fakeFetch(
  closeAfterMs: number | null,
  seen: Seen,
  done = false,
  event: unknown = completed,
) {
  const fetch: Fetch = async (_url, init) => {
    seen.signal = init?.signal
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        seen.cancelled = true
      },
      start(controller) {
        seen.close = () => controller.close()
        controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`),
        )
        if (done)
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
        if (closeAfterMs !== null) {
          setTimeout(() => {
            seen.aborted = init?.signal?.aborted ?? false
            try {
              controller.close()
            } catch {
              // the request was aborted, so the body is already closed
            }
          }, closeAfterMs)
        }
        init?.signal?.addEventListener('abort', () => {
          try {
            controller.error(new Error('aborted'))
          } catch {
            // already closed
          }
        })
      },
    })
    seen.body = body
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  return fetch
}

function adapterFor(fetch: Fetch) {
  return new Responses(
    model,
    'openai',
    sdkClient(new OpenAI({ apiKey: 'k', fetch })),
    {
      fetch,
    },
  )
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const entries = [
  {
    name: 'chatStream',
    run: async (adapter: Responses, signal?: AbortSignal) => {
      const events = []
      for await (const event of adapter.chatStream({
        threadId: 't',
        logger,
        model,
        ...(signal && { request: { signal } }),
        messages: [{ role: 'user', content: 'Hi' }],
      })) {
        events.push(event)
      }
      return events
    },
  },
  {
    name: 'structuredOutputStream',
    run: async (adapter: Responses, signal?: AbortSignal) => {
      const events = []
      for await (const event of adapter.structuredOutputStream({
        chatOptions: {
          threadId: 't',
          logger,
          model,
          ...(signal && { request: { signal } }),
          messages: [{ role: 'user', content: 'Hi' }],
        },
        outputSchema: { type: 'object', properties: { a: { type: 'number' } } },
      })) {
        events.push(event)
      }
      return events
    },
  },
]

describe.each(entries)('$name after response.completed', ({ run }) => {
  function builtInAdapter(seen: Seen, done = false, event?: unknown) {
    return new Responses(
      model,
      'openai',
      createOpenAIClient({
        apiKey: 'k',
        fetch: fakeFetch(null, seen, done, event),
      }),
    )
  }

  it.each([false, true])(
    'lets the built-in client reach EOF after the adapter has returned (trailing DONE: %s)',
    async (done) => {
      const seen: Seen = { aborted: false, cancelled: false }
      const caller = new AbortController()
      await run(builtInAdapter(seen, done), caller.signal)

      try {
        expect(seen.cancelled).toBe(false)
        expect(seen.signal?.aborted).toBe(false)
      } finally {
        if (!seen.cancelled) seen.close?.()
      }
      await expect.poll(() => seen.body?.locked).toBe(false)
      expect(seen.cancelled).toBe(false)
    },
  )

  it('does not abort a body that ends by itself soon after', async () => {
    // starts true so the test fails if the body never ends
    const seen: Seen = { aborted: true }
    await run(adapterFor(fakeFetch(20, seen)))
    await sleep(60)
    expect(seen.aborted).toBe(false)
  })

  it('returns at once and aborts a body that never ends', async () => {
    const seen: Seen = { aborted: false }
    await run(adapterFor(fakeFetch(null, seen)))
    expect(seen.signal?.aborted).toBe(false)
    await sleep(450)
    expect(seen.signal?.aborted).toBe(true)
  })

  it.each([false, true])(
    'cancels a built-in client body that stays open after completion (trailing DONE: %s)',
    async (done) => {
      const seen: Seen = { aborted: false, cancelled: false }
      await run(builtInAdapter(seen, done))

      expect(seen.cancelled).toBe(false)
      expect(seen.signal?.aborted).toBe(false)
      await expect.poll(() => seen.signal?.aborted).toBe(true)
      await expect.poll(() => seen.body?.locked).toBe(false)
    },
  )

  it('forwards a caller abort during the built-in client drain', async () => {
    const seen: Seen = { aborted: false }
    const caller = new AbortController()
    await run(builtInAdapter(seen), caller.signal)

    expect(seen.signal?.aborted).toBe(false)
    caller.abort()
    expect(seen.signal?.aborted).toBe(true)
    await expect.poll(() => seen.body?.locked).toBe(false)
  })

  it('reports an incomplete stream if DONE arrives before completion on an open body', async () => {
    const seen: Seen = { aborted: false }
    const caller = new AbortController()
    const adapter = builtInAdapter(seen, true, {
      type: 'response.output_text.delta',
      item_id: 'message-1',
      output_index: 0,
      content_index: 0,
      delta: 'partial',
    })

    const timeout = setTimeout(() => caller.abort(), 1_000)
    try {
      const events = await run(adapter, caller.signal)
      expect(caller.signal.aborted).toBe(false)
      expect(events.at(-1)).toMatchObject({
        type: 'RUN_ERROR',
        code: 'incomplete-stream',
        message: 'Response stream ended before response.completed',
      })
      expect(seen.body?.locked).toBe(false)
    } finally {
      clearTimeout(timeout)
    }
  })
})

it('ends a direct built-in Responses client stream at DONE before HTTP EOF', async () => {
  const seen: Seen = { aborted: false }
  const client = createOpenAIClient({
    apiKey: 'k',
    fetch: fakeFetch(null, seen, true),
  })
  const stream = await client.responses.create({
    model,
    input: 'Hi',
    stream: true,
  })
  const events = []
  for await (const event of stream) events.push(event.type)
  expect(events).toEqual(['response.completed'])
  expect(seen.body?.locked).toBe(false)
})
