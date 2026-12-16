import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { RUN_CANCEL_REASON } from '../src/activities/chat/cancel'
import { collectChunks, createMockAdapter, ev } from './test-utils'
import type {
  AbortInfo,
  ChatMiddleware,
  ChatMiddlewarePhase,
} from '../src/activities/chat/middleware/types'
import type { StreamChunk } from '../src/types'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('chat() timeout option', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('rejects invalid timeout values synchronously', () => {
    const { adapter } = createMockAdapter({ iterations: [] })

    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'hi' }],
          timeout: invalid,
        }),
      ).toThrow(/Invalid activity timeout/)
    }
  })

  it('aborts a hung chatStream (deferred first chunk, ignores signal) and triggers onAbort once', async () => {
    vi.useFakeTimers()
    let seenSignal: AbortSignal | undefined
    let iteratorClosed = false
    const firstChunk = deferred()

    const { adapter } = createMockAdapter({
      chatStreamFn: (options) => {
        seenSignal = options.request?.signal
        return (async function* () {
          try {
            await firstChunk.promise
            yield ev.runStarted()
            yield ev.runFinished('stop')
          } finally {
            iteratorClosed = true
          }
        })()
      },
    })

    const onAbort = vi.fn()
    const onError = vi.fn()
    const onFinish = vi.fn()
    const middleware: Array<ChatMiddleware> = [
      { name: 'observer', onAbort, onError, onFinish },
    ]

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      timeout: 50,
      middleware,
    })

    const run = collectChunks(stream as AsyncIterable<StreamChunk>)
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
      message: expect.stringContaining('timed out'),
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(seenSignal).toBeInstanceOf(AbortSignal)
    expect(seenSignal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(50)
    await assertion

    expect(seenSignal?.aborted).toBe(true)
    expect(seenSignal?.reason).toMatchObject({ name: 'TimeoutError' })
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onAbort.mock.calls[0]![1]).toMatchObject({
      reason: expect.stringContaining('timed out'),
      cancelRequested: false,
      duration: expect.any(Number),
    })
    expect(onError).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()

    // Once the stalled promise eventually settles, the queued return() runs finally.
    firstChunk.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(iteratorClosed).toBe(true)
  })

  it('invokes custom iterator return() immediately when stalled next() times out', async () => {
    vi.useFakeTimers()
    let returned = false

    const { adapter } = createMockAdapter({
      chatStreamFn: () => ({
        [Symbol.asyncIterator]() {
          return {
            next: () => new Promise(() => {}),
            return: () => {
              returned = true
              return Promise.resolve({ value: undefined, done: true })
            },
          }
        },
      }),
    })

    const run = collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        timeout: 40,
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(40)
    await assertion
    expect(returned).toBe(true)
  })

  it('aborts a mid-stream stall and rejects with TimeoutError', async () => {
    vi.useFakeTimers()
    const stall = deferred()

    const { adapter } = createMockAdapter({
      chatStreamFn: () =>
        (async function* () {
          yield ev.runStarted()
          yield ev.textStart()
          yield ev.textContent('partial ')
          await stall.promise
          yield ev.textContent('never')
        })(),
    })

    const onAbort = vi.fn()
    const onError = vi.fn()
    const received: Array<StreamChunk> = []

    const run = (async () => {
      for await (const chunk of chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        timeout: 50,
        middleware: [{ name: 'observer', onAbort, onError }],
      }) as AsyncIterable<StreamChunk>) {
        received.push(chunk)
      }
    })()

    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(50)
    await assertion

    expect(received.some((c) => c.type === 'TEXT_MESSAGE_CONTENT')).toBe(true)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('rejects with TimeoutError even when an adapter respects the signal and returns cleanly', async () => {
    vi.useFakeTimers()
    const { adapter } = createMockAdapter({
      chatStreamFn: (options) =>
        (async function* () {
          const signal = options.request?.signal
          yield ev.runStarted()
          await new Promise<void>((resolve) => {
            signal?.addEventListener('abort', () => resolve(), { once: true })
          })
          // Returns cleanly without throwing
        })(),
    })

    const onAbort = vi.fn()
    const onError = vi.fn()
    const onFinish = vi.fn()

    const run = collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        timeout: 30,
        middleware: [{ name: 'observer', onAbort, onError, onFinish }],
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(30)
    await assertion

    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()
  })

  it('non-streaming chat({ stream: false, timeout }) rejects with TimeoutError', async () => {
    vi.useFakeTimers()
    const { adapter } = createMockAdapter({
      chatStreamFn: () =>
        (async function* () {
          yield* []
          await new Promise(() => {})
        })(),
    })

    const onAbort = vi.fn()
    const onError = vi.fn()

    const run = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      timeout: 50,
      middleware: [{ name: 'observer', onAbort, onError }],
    })
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(50)
    await assertion

    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('preserves caller abort with RUN_CANCEL_REASON when caller aborts before timeout', async () => {
    vi.useFakeTimers()
    let seenSignal: AbortSignal | undefined

    const { adapter } = createMockAdapter({
      chatStreamFn: (options) => {
        seenSignal = options.request?.signal
        return (async function* () {
          yield ev.runStarted()
          await new Promise(() => {})
        })()
      },
    })

    const abortController = new AbortController()
    const abortInfos: Array<AbortInfo> = []
    const onError = vi.fn()

    const run = collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        abortController,
        timeout: 1_000,
        middleware: [
          {
            name: 'observer',
            onAbort: (_ctx, info) => {
              abortInfos.push(info)
            },
            onError,
          },
        ],
      }) as AsyncIterable<StreamChunk>,
    )

    await vi.advanceTimersByTimeAsync(10)
    abortController.abort(RUN_CANCEL_REASON)

    await expect(run).resolves.toBeDefined()
    expect(seenSignal?.aborted).toBe(true)
    expect(seenSignal?.reason).toBe(RUN_CANCEL_REASON)
    expect(abortInfos).toHaveLength(1)
    expect(abortInfos[0]).toMatchObject({
      reason: RUN_CANCEL_REASON,
      cancelRequested: true,
    })
    expect(onError).not.toHaveBeenCalled()

    // Advancing past the original timeout must not fire a second abort.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(abortInfos).toHaveLength(1)
  })

  it('first abort wins when timeout fires before caller abort', async () => {
    vi.useFakeTimers()
    let seenSignal: AbortSignal | undefined

    const { adapter } = createMockAdapter({
      chatStreamFn: (options) => {
        seenSignal = options.request?.signal
        return (async function* () {
          yield* []
          await new Promise(() => {})
        })()
      },
    })

    const abortController = new AbortController()
    const onAbort = vi.fn()
    const onError = vi.fn()

    const run = collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        abortController,
        timeout: 40,
        middleware: [{ name: 'observer', onAbort, onError }],
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(40)
    await assertion

    abortController.abort(RUN_CANCEL_REASON)
    expect(seenSignal?.reason).toMatchObject({ name: 'TimeoutError' })
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onAbort.mock.calls[0]![1]).toMatchObject({
      reason: expect.stringContaining('timed out'),
      cancelRequested: false,
    })
    expect(onError).not.toHaveBeenCalled()
  })

  it('structured output (Promise) rejects with TimeoutError when structuredOutput stalls', async () => {
    vi.useFakeTimers()
    const PersonSchema = z.object({ name: z.string() })
    let seenSignal: AbortSignal | undefined

    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('thinking'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: (options) => {
        seenSignal = options.chatOptions.request?.signal
        return new Promise(() => {})
      },
    })

    const phases: Array<ChatMiddlewarePhase> = []
    const onAbort = vi.fn((ctx) => {
      phases.push(ctx.phase)
    })
    const onError = vi.fn()

    const run = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: PersonSchema,
      timeout: 50,
      middleware: [{ name: 'observer', onAbort, onError }],
    })
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(50)
    await assertion

    expect(seenSignal?.aborted).toBe(true)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(phases).toEqual(['structuredOutput'])
    expect(onError).not.toHaveBeenCalled()
  })

  it('structured output (Promise) preserves caller abort reason when caller aborts before timeout', async () => {
    vi.useFakeTimers()
    const PersonSchema = z.object({ name: z.string() })
    const abortController = new AbortController()

    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('thinking'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: () => new Promise(() => {}),
    })

    const onAbort = vi.fn()
    const onError = vi.fn()

    const run = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: PersonSchema,
      abortController,
      timeout: 60_000,
      middleware: [{ name: 'observer', onAbort, onError }],
    })
    const assertion = expect(run).rejects.toMatchObject({
      message: 'caller cancelled',
    })

    await vi.advanceTimersByTimeAsync(10)
    abortController.abort(new Error('caller cancelled'))

    await assertion
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('structured output (streaming) aborts a stalled structuredOutputStream and cleans up its iterator', async () => {
    vi.useFakeTimers()
    const PersonSchema = z.object({ name: z.string() })
    let returned = false

    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('thinking'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    adapter.structuredOutputStream = () => ({
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise(() => {}),
          return: () => {
            returned = true
            return Promise.resolve({ value: undefined, done: true })
          },
        }
      },
    })

    const onAbort = vi.fn()
    const onError = vi.fn()

    const run = collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        outputSchema: PersonSchema,
        stream: true,
        timeout: 50,
        middleware: [{ name: 'observer', onAbort, onError }],
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(50)
    await assertion

    expect(returned).toBe(true)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('clears the timeout timer on successful completion', async () => {
    vi.useFakeTimers()
    let seenSignal: AbortSignal | undefined

    const { adapter } = createMockAdapter({
      chatStreamFn: (options) => {
        seenSignal = options.request?.signal
        return (async function* () {
          yield ev.runStarted()
          yield ev.textStart()
          yield ev.textContent('done')
          yield ev.textEnd()
          yield ev.runFinished('stop')
        })()
      },
    })

    const onFinish = vi.fn()
    const onAbort = vi.fn()

    const result = await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      timeout: 500,
      middleware: [{ name: 'observer', onFinish, onAbort }],
    })

    expect(result.text).toBe('done')
    expect(onFinish).toHaveBeenCalledTimes(1)
    expect(onAbort).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(seenSignal?.aborted).toBe(false)
    expect(onAbort).not.toHaveBeenCalled()
  })

  it('does not misclassify a caller-supplied TimeoutError as an opted-in timeout', async () => {
    vi.useFakeTimers()
    const abortController = new AbortController()
    const callerTimeout = new DOMException('caller timeout', 'TimeoutError')

    const { adapter } = createMockAdapter({
      chatStreamFn: () =>
        (async function* () {
          yield ev.runStarted()
          yield ev.textStart()
          abortController.abort(callerTimeout)
          yield ev.textContent('after-abort')
          yield ev.runFinished('stop')
        })(),
    })

    const onAbort = vi.fn()
    const onError = vi.fn()

    // No `timeout` option on chat() — caller-only abort stops cleanly,
    // does NOT reject with TimeoutError, and preserves undefined reason.
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        abortController,
        middleware: [{ name: 'observer', onAbort, onError }],
      }) as AsyncIterable<StreamChunk>,
    )

    expect(chunks.some((c) => c.type === 'RUN_STARTED')).toBe(true)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onAbort.mock.calls[0]![1]).toMatchObject({
      reason: undefined,
      cancelRequested: false,
    })
    expect(onError).not.toHaveBeenCalled()
  })
})
