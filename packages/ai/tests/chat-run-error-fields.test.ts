import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { defineChatMiddleware } from '../src/activities/chat/middleware/index'
import { EventType } from '../src/types'
import { runErrorEventToError } from '../src/utilities/errors'
import { createMockAdapter, ev } from './test-utils'
import type { RunErrorEvent } from '../src/types'

const messages = [{ role: 'user' as const, content: 'hi' }]

const rawEvent = {
  message: 'Rate limit reached',
  type: 'requests',
  param: null,
  code: 'rate_limit_exceeded',
}

function rateLimitChunk(): RunErrorEvent {
  return {
    ...ev.runError('Rate limit reached'),
    code: 'rate_limit_exceeded',
    rawEvent,
    retryAfterMs: 42_000,
    errorType: 'rate_limit_exceeded',
    requestId: 'req_abc',
    status: 429,
  }
}

const thrownDetails = {
  message: 'Rate limit reached',
  code: 'rate_limit_exceeded',
  rawEvent,
  retryAfterMs: 42_000,
  errorType: 'rate_limit_exceeded',
  requestId: 'req_abc',
  status: 429,
}

function spyRetryAfter() {
  let seen: number | undefined
  const middleware = defineChatMiddleware({
    name: 'retry-after-spy',
    onModelError(_ctx, event) {
      seen = event.retryAfterMs
    },
  })
  return {
    middleware,
    seen: () => seen,
  }
}

describe('rejected chat errors keep the RUN_ERROR details', () => {
  it('chat({ stream: false }) throws retryAfterMs and the HTTP status', async () => {
    const { adapter } = createMockAdapter({
      iterations: [[ev.runStarted(), rateLimitChunk()]],
    })
    const spy = spyRetryAfter()

    await expect(
      chat({
        adapter,
        threadId: 't-1',
        messages,
        stream: false,
        middleware: [spy.middleware],
      }),
    ).rejects.toMatchObject(thrownDetails)
    expect(spy.seen()).toBe(42_000)
  })

  it('chat({ outputSchema }) throws the same details', async () => {
    const { adapter } = createMockAdapter({
      supportsCombinedToolsAndSchema: true,
      iterations: [[ev.runStarted(), rateLimitChunk()]],
    })
    const spy = spyRetryAfter()

    await expect(
      chat({
        adapter,
        threadId: 't-2',
        messages,
        outputSchema: z.object({ answer: z.string() }),
        middleware: [spy.middleware],
      }),
    ).rejects.toMatchObject(thrownDetails)
    expect(spy.seen()).toBe(42_000)
  })

  it('reads details that chat() moved onto metadata.tanstack', () => {
    const error = runErrorEventToError({
      type: EventType.RUN_ERROR,
      timestamp: 1,
      message: 'Rate limit reached',
      code: 'rate_limit_exceeded',
      rawEvent,
      metadata: {
        tanstack: {
          retryAfterMs: 42_000,
          errorType: 'rate_limit_exceeded',
          requestId: 'req_abc',
          status: 429,
        },
      },
    })

    expect(error).toMatchObject(thrownDetails)
  })

  it('outputSchema keeps details when the structured-output call throws', async () => {
    const sdkError = Object.assign(new Error('Rate limit reached'), {
      status: 429,
      code: 'rate_limit_exceeded',
      type: 'rate_limit_exceeded',
      requestID: 'req_abc',
      headers: new Headers({
        'retry-after': '42',
        'x-request-id': 'req_abc',
      }),
      error: rawEvent,
    })
    const { adapter } = createMockAdapter({
      structuredOutput: async () => {
        throw sdkError
      },
    })

    await expect(
      chat({
        adapter,
        threadId: 't-3',
        messages,
        outputSchema: z.object({ answer: z.string() }),
      }),
    ).rejects.toMatchObject(thrownDetails)
  })
})
