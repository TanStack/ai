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

interface Seen {
  /** Whether the request was aborted when the body ended by itself. */
  aborted: boolean
  cancelled?: boolean
  signal?: AbortSignal | null
  body?: ReadableStream<Uint8Array>
  close?: () => void
}

/** A body that sends `completed`, then ends after `closeAfterMs` (never if null). */
function fakeFetch(closeAfterMs: number | null, seen: Seen) {
  const fetch: Fetch = async (_url, init) => {
    seen.signal = init?.signal
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        seen.cancelled = true
      },
      start(controller) {
        seen.close = () => controller.close()
        controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify(completed)}\n\n`),
        )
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
  return new Responses(model, 'openai', new OpenAI({ apiKey: 'k', fetch }), {
    fetch,
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const entries = [
  {
    name: 'chatStream',
    run: async (adapter: Responses, signal?: AbortSignal) => {
      for await (const _ of adapter.chatStream({
        threadId: 't',
        logger,
        model,
        ...(signal && { request: { signal } }),
        messages: [{ role: 'user', content: 'Hi' }],
      })) {
        // drain
      }
    },
  },
  {
    name: 'structuredOutputStream',
    run: async (adapter: Responses, signal?: AbortSignal) => {
      for await (const _ of adapter.structuredOutputStream({
        chatOptions: {
          threadId: 't',
          logger,
          model,
          ...(signal && { request: { signal } }),
          messages: [{ role: 'user', content: 'Hi' }],
        },
        outputSchema: { type: 'object', properties: { a: { type: 'number' } } },
      })) {
        // drain
      }
    },
  },
]

describe.each(entries)('$name after response.completed', ({ run }) => {
  function builtInAdapter(seen: Seen) {
    return new Responses(
      model,
      'openai',
      createOpenAIClient({ apiKey: 'k', fetch: fakeFetch(null, seen) }),
    )
  }

  it('lets the built-in client reach EOF after the adapter has returned', async () => {
    const seen: Seen = { aborted: false, cancelled: false }
    const caller = new AbortController()
    await run(builtInAdapter(seen), caller.signal)

    try {
      expect(seen.cancelled).toBe(false)
      expect(seen.signal?.aborted).toBe(false)
    } finally {
      if (!seen.cancelled) seen.close?.()
    }
    await expect.poll(() => seen.body?.locked).toBe(false)
    expect(seen.cancelled).toBe(false)
  })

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

  it('cancels a built-in client body that stays open after completion', async () => {
    const seen: Seen = { aborted: false, cancelled: false }
    await run(builtInAdapter(seen))

    expect(seen.cancelled).toBe(false)
    expect(seen.signal?.aborted).toBe(false)
    await expect.poll(() => seen.signal?.aborted).toBe(true)
    await expect.poll(() => seen.body?.locked).toBe(false)
  })

  it('forwards a caller abort during the built-in client drain', async () => {
    const seen: Seen = { aborted: false }
    const caller = new AbortController()
    await run(builtInAdapter(seen), caller.signal)

    expect(seen.signal?.aborted).toBe(false)
    caller.abort()
    expect(seen.signal?.aborted).toBe(true)
    await expect.poll(() => seen.body?.locked).toBe(false)
  })
})
