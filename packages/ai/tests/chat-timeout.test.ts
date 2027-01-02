import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { defineAgent } from '../src/activities/chat/agents/define-agent'
import { RUN_CANCEL_REASON } from '../src/activities/chat/cancel'
import { defineInterrupt } from '../src/interrupt-definition'
import { collectChunks, createMockAdapter, ev } from './test-utils'
import type { MCPToolSource } from '../src/activities/chat/mcp/types'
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

  it('keeps caller-only cancellation cleanup when MCP discovery rejects', async () => {
    const { adapter } = createMockAdapter({ iterations: [] })
    const abortController = new AbortController()
    const events: Array<string> = []
    const source: MCPToolSource = {
      tools: async () => {
        abortController.abort('caller')
        throw new Error('discovery aborted')
      },
      close: async () => {
        events.push('close')
      },
    }
    await collectChunks(
      chat({
        threadId: 'caller-only',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        abortController,
        mcp: { clients: [source] },
        middleware: [
          {
            name: 'observer',
            onAbort() {
              events.push('abort')
            },
          },
        ],
      }),
    )
    // Discovery cleans up its failure before the engine handles the abort.
    // The run then performs its usual final cleanup.
    expect(events).toEqual(['close', 'abort', 'close'])
  })

  it('adds no timer or request signal when timeout is omitted', async () => {
    vi.useFakeTimers()
    const ready = deferred()
    const resume = deferred()
    const { adapter } = createMockAdapter({
      chatStreamFn: async function* (options) {
        expect(options.request?.signal).toBeUndefined()
        ready.resolve()
        await resume.promise
        yield ev.runStarted()
        yield ev.textStart()
        yield ev.textContent('done')
        yield ev.textEnd()
        yield ev.runFinished('stop')
      },
    })
    const result = chat({
      threadId: 'no-deadline',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    })
    await ready.promise
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(86_400_000)
    resume.resolve()
    expect((await result).text).toBe('done')
  })

  it.each([undefined, 30_000])(
    'keeps middleware cancellation graceful with timeout %s',
    async (timeout) => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('ignored'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const onAbort = vi.fn()
      const onError = vi.fn()
      const stream = chat({
        threadId: 'middleware-abort',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        timeout,
        middleware: [
          {
            name: 'observer',
            onChunk(ctx, chunk) {
              if (chunk.type === 'TEXT_MESSAGE_START') ctx.abort('halt')
            },
            onAbort,
            onError,
          },
        ],
      })
      await collectChunks(stream)
      expect(onError).not.toHaveBeenCalled()
      expect(onAbort).toHaveBeenCalledTimes(1)
      expect(onAbort.mock.calls[0]![1]).toMatchObject({
        reason: 'halt',
        cancelRequested: false,
      })
      expect(onAbort.mock.calls[0]![1]).not.toHaveProperty('timedOut')
    },
  )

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
      timedOut: true,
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
    expect(abortInfos[0]).not.toHaveProperty('timedOut')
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

  it('rejects with TimeoutError when timeout fires during MCP discovery (stream, non-stream, structured)', async () => {
    vi.useFakeTimers()
    const { adapter } = createMockAdapter({ iterations: [] })
    const stalledMcp = (): MCPToolSource => ({
      tools: () => new Promise(() => {}),
      close: async () => {},
    })

    // 1. Streaming
    const onAbortStream = vi.fn()
    const onErrorStream = vi.fn()
    const streamRun = collectChunks(
      chat({
        threadId: 'thread-mcp-stream',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        mcp: { clients: [stalledMcp()] },
        timeout: 40,
        middleware: [
          { name: 'obs', onAbort: onAbortStream, onError: onErrorStream },
        ],
      }) as AsyncIterable<StreamChunk>,
    )
    const streamAssert = expect(streamRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await streamAssert
    expect(onAbortStream).toHaveBeenCalledTimes(1)
    expect(onErrorStream).not.toHaveBeenCalled()

    // 2. Non-streaming
    const onAbortNonStream = vi.fn()
    const nonStreamRun = chat({
      threadId: 'thread-mcp-nonstream',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: { clients: [stalledMcp()] },
      timeout: 40,
      middleware: [{ name: 'obs', onAbort: onAbortNonStream }],
    })
    const nonStreamAssert = expect(nonStreamRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await nonStreamAssert
    expect(onAbortNonStream).toHaveBeenCalledTimes(1)

    // 3. Streaming structured output
    const onAbortStruct = vi.fn()
    const structRun = collectChunks(
      chat({
        threadId: 'thread-mcp-struct',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        outputSchema: z.object({ ok: z.boolean() }),
        stream: true,
        mcp: { clients: [stalledMcp()] },
        timeout: 40,
        middleware: [{ name: 'obs', onAbort: onAbortStruct }],
      }) as AsyncIterable<StreamChunk>,
    )
    const structAssert = expect(structRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await structAssert
    expect(onAbortStruct).toHaveBeenCalledTimes(1)
  })

  it.each(['beforeModel', 'afterModel'] as const)(
    'rejects with TimeoutError when timeout fires during a %s interrupt boundary',
    async (phase) => {
      vi.useFakeTimers()
      const review = defineInterrupt({
        id: 'review',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const { adapter } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const onAbort = vi.fn()
      const onFinish = vi.fn()
      const assertion = expect(
        collectChunks(
          chat({
            threadId: 'thread-boundary-timeout',
            adapter,
            messages: [{ role: 'user', content: 'hi' }],
            timeout: 50,
            interrupts: [review],
            middleware: [
              {
                name: 'slow-boundary',
                onInterruptBoundary: async (ctx) => {
                  if (ctx.phase !== phase) return
                  await new Promise((resolve) => setTimeout(resolve, 80))
                  return {
                    interrupts: [
                      review.interrupt({
                        key: 'review',
                        reason: 'review',
                        message: 'Review?',
                      }),
                    ],
                  }
                },
                onAbort,
                onFinish,
              },
            ],
          }) as AsyncIterable<StreamChunk>,
        ),
      ).rejects.toMatchObject({ name: 'TimeoutError' })
      await vi.advanceTimersByTimeAsync(80)
      await assertion
      expect(onAbort).toHaveBeenCalledTimes(1)
      expect(onAbort.mock.calls[0]![1]).toMatchObject({ timedOut: true })
      expect(onFinish).not.toHaveBeenCalled()
    },
  )

  it('propagates live-signal provider TimeoutError/AbortError and invokes onError (not onAbort)', async () => {
    vi.useFakeTimers()

    for (const providerError of [
      new DOMException('upstream timed out', 'TimeoutError'),
      new DOMException('upstream aborted', 'AbortError'),
    ]) {
      const { adapter } = createMockAdapter({
        chatStreamFn: () =>
          (async function* () {
            yield* []
            throw providerError
          })(),
      })

      const onAbort = vi.fn()
      const onError = vi.fn()

      const run = collectChunks(
        chat({
          threadId: 'thread-live-err',
          adapter,
          messages: [{ role: 'user', content: 'hi' }],
          timeout: 60_000,
          middleware: [{ name: 'obs', onAbort, onError }],
        }) as AsyncIterable<StreamChunk>,
      )

      await expect(run).rejects.toBe(providerError)
      expect(onError).toHaveBeenCalledTimes(1)
      expect(onError.mock.calls[0]![1].error).toBe(providerError)
      expect(onAbort).not.toHaveBeenCalled()
    }

    // Fallback structuredOutput path with live signal
    const upstreamErr = new DOMException('provider timeout', 'TimeoutError')
    const { adapter: structAdapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: async () => {
        throw upstreamErr
      },
    })
    const onAbortStruct = vi.fn()
    const onErrorStruct = vi.fn()

    await expect(
      chat({
        threadId: 'thread-live-struct-err',
        adapter: structAdapter,
        messages: [{ role: 'user', content: 'hi' }],
        outputSchema: z.object({ ok: z.boolean() }),
        timeout: 60_000,
        middleware: [
          { name: 'obs', onAbort: onAbortStruct, onError: onErrorStruct },
        ],
      }),
    ).rejects.toThrow('provider timeout')
    expect(onErrorStruct).toHaveBeenCalledTimes(1)
    expect(onAbortStruct).not.toHaveBeenCalled()
  })

  it('caller-aborted non-streaming chat with timeout rejects instead of returning partial text', async () => {
    vi.useFakeTimers()
    const abortController = new AbortController()
    const hold = deferred()

    const { adapter } = createMockAdapter({
      chatStreamFn: () =>
        (async function* () {
          yield ev.runStarted()
          yield ev.textStart()
          yield ev.textContent('partial ')
          await hold.promise
          yield ev.textContent('rest')
          yield ev.textEnd()
          yield ev.runFinished('stop')
        })(),
    })

    const onAbort = vi.fn()
    const onError = vi.fn()

    const run = chat({
      threadId: 'thread-nonstream-abort',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      abortController,
      timeout: 60_000,
      middleware: [{ name: 'obs', onAbort, onError }],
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

  it('bounds a stalled iterator.return() during retry cleanup by the existing timeout and calls it once', async () => {
    vi.useFakeTimers()
    let returnCalls = 0

    const { adapter } = createMockAdapter({
      chatStreamFn: () => ({
        [Symbol.asyncIterator]() {
          let step = 0
          return {
            next: async () => {
              if (step++ === 0) {
                return {
                  value: {
                    ...ev.runError('rate limited'),
                    retryAfterMs: 100,
                  },
                  done: false,
                }
              }
              return { value: undefined, done: true }
            },
            return: () => {
              returnCalls++
              // Stalls forever during retry cleanup
              return new Promise(() => {})
            },
          }
        },
      }),
    })

    const onAbort = vi.fn()
    const onError = vi.fn()

    const run = collectChunks(
      chat({
        threadId: 'thread-stalled-return',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        retry: { maxRetries: 1 },
        timeout: 40,
        middleware: [{ name: 'obs', onAbort, onError }],
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(40)
    await assertion

    expect(returnCalls).toBe(1)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('enforces parent timeout on routed subagent ctx.chat with an uncooperative provider', async () => {
    vi.useFakeTimers()
    let childReturned = false
    const { adapter: uncooperativeChildAdapter } = createMockAdapter({
      chatStreamFn: () => ({
        [Symbol.asyncIterator]() {
          return {
            next: () => new Promise(() => {}),
            return: () => {
              childReturned = true
              return Promise.resolve({ value: undefined, done: true })
            },
          }
        },
      }),
    })
    const { adapter: parentAdapter } = createMockAdapter({ iterations: [] })

    const worker = defineAgent({
      name: 'worker',
      description: 'Calls uncooperative provider',
      run: async (ctx) => {
        const result = await ctx.chat({
          adapter: uncooperativeChildAdapter,
          stream: false,
        })
        return result.text
      },
    })

    const run = collectChunks(
      chat({
        threadId: 'thread-routed-subagent-timeout',
        adapter: parentAdapter,
        messages: [{ role: 'user', content: 'go' }],
        timeout: 50,
        subagents: {
          agents: [worker],
          router: () => ['worker'],
        },
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(50)
    await assertion
    expect(childReturned).toBe(true)
  })

  it('enforces parent timeout on synthetic subagent ctx.chat with an uncooperative provider', async () => {
    vi.useFakeTimers()
    let childReturned = false
    const { adapter: uncooperativeChildAdapter } = createMockAdapter({
      chatStreamFn: () => ({
        [Symbol.asyncIterator]() {
          return {
            next: () => new Promise(() => {}),
            return: () => {
              childReturned = true
              return Promise.resolve({ value: undefined, done: true })
            },
          }
        },
      }),
    })
    const { adapter: parentAdapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.toolStart('c1', 'worker'),
          ev.toolArgs('c1', '{}'),
          ev.runFinished('tool_calls'),
        ],
        [ev.runStarted(), ev.runFinished('stop')],
      ],
    })

    const worker = defineAgent({
      name: 'worker',
      description: 'Calls uncooperative provider',
      run: async (ctx) => {
        const result = await ctx.chat({
          adapter: uncooperativeChildAdapter,
          stream: false,
        })
        return result.text
      },
    })

    const onAbort = vi.fn()
    const onError = vi.fn()

    const run = collectChunks(
      chat({
        threadId: 'thread-synthetic-subagent-timeout',
        adapter: parentAdapter,
        messages: [{ role: 'user', content: 'go' }],
        timeout: 50,
        subagents: { agents: [worker] },
        middleware: [{ name: 'obs', onAbort, onError }],
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(50)
    await assertion
    expect(childReturned).toBe(true)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('preserves child-first and parent-first deadline attribution when child sets its own timeout', async () => {
    vi.useFakeTimers()
    const makeHungAdapter = () =>
      createMockAdapter({
        chatStreamFn: () => ({
          [Symbol.asyncIterator]() {
            return {
              next: () => new Promise(() => {}),
              return: () => Promise.resolve({ value: undefined, done: true }),
            }
          },
        }),
      }).adapter

    const { adapter: parentAdapter } = createMockAdapter({ iterations: [] })

    // 1. Child timeout (30ms) fires before parent timeout (200ms) -> child gets its 30ms TimeoutError
    let childErrorMessage: string | undefined
    const fastChild = defineAgent({
      name: 'fast-child',
      description: 'Has shorter timeout than parent',
      run: async (ctx) => {
        try {
          await ctx.chat({
            adapter: makeHungAdapter(),
            stream: false,
            timeout: 30,
          })
          return 'ok'
        } catch (error) {
          childErrorMessage =
            error instanceof Error ? error.message : String(error)
          return 'fallback'
        }
      },
    })

    const childFirstRun = collectChunks(
      chat({
        threadId: 'thread-child-first',
        adapter: parentAdapter,
        messages: [{ role: 'user', content: 'go' }],
        timeout: 200,
        subagents: { agents: [fastChild], router: () => ['fast-child'] },
      }) as AsyncIterable<StreamChunk>,
    )
    await vi.advanceTimersByTimeAsync(30)
    await expect(childFirstRun).resolves.toBeDefined()
    expect(childErrorMessage).toContain('30ms')

    // 2. Parent timeout (40ms) fires before child timeout (200ms) -> parent 40ms TimeoutError wins
    let parentFirstChildMsg: string | undefined
    const slowChild = defineAgent({
      name: 'slow-child',
      description: 'Has longer timeout than parent',
      run: async (ctx) => {
        try {
          await ctx.chat({
            adapter: makeHungAdapter(),
            stream: false,
            timeout: 200,
          })
          return 'ok'
        } catch (error) {
          parentFirstChildMsg =
            error instanceof Error ? error.message : String(error)
          throw error
        }
      },
    })

    const parentFirstRun = collectChunks(
      chat({
        threadId: 'thread-parent-first',
        adapter: parentAdapter,
        messages: [{ role: 'user', content: 'go' }],
        timeout: 40,
        subagents: { agents: [slowChild], router: () => ['slow-child'] },
      }) as AsyncIterable<StreamChunk>,
    )
    const parentAssert = expect(parentFirstRun).rejects.toMatchObject({
      name: 'TimeoutError',
      message: expect.stringContaining('40ms'),
    })
    await vi.advanceTimersByTimeAsync(40)
    await parentAssert
    expect(parentFirstChildMsg).toContain('40ms')
  })

  it('returns valid structured output and non-streaming text when deadline or caller abort fires during successful onFinish', async () => {
    vi.useFakeTimers()
    const PersonSchema = z.object({ name: z.string() })

    // 1. Structured output Promise: timeout expires during awaited onFinish
    const { adapter: structAdapter1 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: async () => ({
        data: { name: 'Ada' },
        rawText: '{"name":"Ada"}',
      }),
    })
    let mcpClosed = false
    const onAbort1 = vi.fn()
    const structTimeoutRun = chat({
      threadId: 'thread-finish-overrun-timeout',
      adapter: structAdapter1,
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: PersonSchema,
      timeout: 30,
      mcp: {
        clients: [
          {
            tools: async () => [],
            close: async () => {
              mcpClosed = true
            },
          },
        ],
      },
      middleware: [
        {
          name: 'slow-finish',
          onFinish: async () => {
            await new Promise((resolve) => setTimeout(resolve, 60))
          },
          onAbort: onAbort1,
        },
      ],
    })
    await vi.advanceTimersByTimeAsync(70)
    await expect(structTimeoutRun).resolves.toEqual({ name: 'Ada' })
    expect(onAbort1).not.toHaveBeenCalled()
    expect(mcpClosed).toBe(true)

    // 2. Structured output Promise: caller aborts during awaited onFinish
    const controller2 = new AbortController()
    const { adapter: structAdapter2 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: async () => ({
        data: { name: 'Grace' },
        rawText: '{"name":"Grace"}',
      }),
    })
    const structCallerRun = chat({
      threadId: 'thread-finish-overrun-caller',
      adapter: structAdapter2,
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: PersonSchema,
      abortController: controller2,
      timeout: 60_000,
      middleware: [
        {
          name: 'abort-during-finish',
          onFinish: async () => {
            controller2.abort(new Error('late caller abort'))
            await Promise.resolve()
          },
        },
      ],
    })
    await expect(structCallerRun).resolves.toEqual({ name: 'Grace' })

    // 3. Non-streaming text: caller aborts during awaited onFinish
    const controller3 = new AbortController()
    const { adapter: textAdapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('hello'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const textCallerRun = chat({
      threadId: 'thread-text-finish-overrun',
      adapter: textAdapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      abortController: controller3,
      timeout: 60_000,
      middleware: [
        {
          name: 'abort-during-finish',
          onFinish: async () => {
            controller3.abort(new Error('late caller abort'))
            await Promise.resolve()
          },
        },
      ],
    })
    await expect(textCallerRun).resolves.toMatchObject({ text: 'hello' })
  })

  it('bounds a hung MCP close() by the existing deadline across all three chat paths without overriding committed results', async () => {
    vi.useFakeTimers()
    const PersonSchema = z.object({ ok: z.boolean() })
    const makeHungCloseMcp = () => {
      let closeCalls = 0
      const source: MCPToolSource = {
        tools: async () => [],
        close: () => {
          closeCalls++
          return new Promise(() => {})
        },
      }
      return { source, getCloseCalls: () => closeCalls }
    }

    // 1. Non-streaming text: committed 'hi' returns at deadline, close() called once
    const mcp1 = makeHungCloseMcp()
    const { adapter: textAdapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('hi'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const nonStreamRun = chat({
      threadId: 'thread-mcp-close-text',
      adapter: textAdapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: { clients: [mcp1.source] },
      timeout: 40,
    })
    await vi.advanceTimersByTimeAsync(40)
    await expect(nonStreamRun).resolves.toMatchObject({ text: 'hi' })
    expect(mcp1.getCloseCalls()).toBe(1)

    // 2. Promise structured output: committed { ok: true } returns at deadline, close() called once
    const mcp2 = makeHungCloseMcp()
    const { adapter: structAdapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: async () => ({
        data: { ok: true },
        rawText: '{"ok":true}',
      }),
    })
    const structPromiseRun = chat({
      threadId: 'thread-mcp-close-struct-promise',
      adapter: structAdapter,
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: PersonSchema,
      mcp: { clients: [mcp2.source] },
      timeout: 40,
    })
    await vi.advanceTimersByTimeAsync(40)
    await expect(structPromiseRun).resolves.toEqual({ ok: true })
    expect(mcp2.getCloseCalls()).toBe(1)

    // 3. Streaming structured output: committed stream finishes at deadline, close() called once
    const mcp3 = makeHungCloseMcp()
    const { adapter: structStreamAdapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: async () => ({
        data: { ok: true },
        rawText: '{"ok":true}',
      }),
    })
    const structStreamRun = collectChunks(
      chat({
        threadId: 'thread-mcp-close-struct-stream',
        adapter: structStreamAdapter,
        messages: [{ role: 'user', content: 'hi' }],
        outputSchema: PersonSchema,
        stream: true,
        mcp: { clients: [mcp3.source] },
        timeout: 40,
      }) as AsyncIterable<StreamChunk>,
    )
    await vi.advanceTimersByTimeAsync(40)
    const chunks = await structStreamRun
    expect(
      chunks.some(
        (c) => c.type === 'CUSTOM' && c.name === 'structured-output.complete',
      ),
    ).toBe(true)
    expect(mcp3.getCloseCalls()).toBe(1)

    // 4. Stalled provider + hung close(): rejects with TimeoutError without hanging, close() called once
    const mcp4 = makeHungCloseMcp()
    const { adapter: stalledAdapter } = createMockAdapter({
      chatStreamFn: () => ({
        [Symbol.asyncIterator]() {
          return {
            next: () => new Promise(() => {}),
            return: () => Promise.resolve({ value: undefined, done: true }),
          }
        },
      }),
    })
    const stalledRun = chat({
      threadId: 'thread-mcp-close-stalled-provider',
      adapter: stalledAdapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: { clients: [mcp4.source] },
      timeout: 40,
    })
    const stalledAssert = expect(stalledRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await stalledAssert
    expect(mcp4.getCloseCalls()).toBe(1)
  })

  it('preserves long timeout durations above 2^31 - 1 ms without premature 1ms overflow', async () => {
    vi.useFakeTimers()
    const longMs = 2_147_483_648 // 2^31 (overflows 32-bit signed setTimeout)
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

    const run = collectChunks(
      chat({
        threadId: 'thread-long-timeout',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        timeout: longMs,
      }) as AsyncIterable<StreamChunk>,
    )
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
      message: expect.stringContaining(`${longMs}ms`),
    })

    // Must NOT abort after 1ms or even 2^31 - 1 ms
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seenSignal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(2_147_483_647 - 1_000)
    expect(seenSignal?.aborted).toBe(false)

    // Fires once the full 2_147_483_648 ms elapses
    await vi.advanceTimersByTimeAsync(1)
    await assertion
    expect(seenSignal?.aborted).toBe(true)
  })

  it('propagates failing onFinish errors on both Promise modes even when timeout or caller abort fires during onFinish', async () => {
    vi.useFakeTimers()
    const PersonSchema = z.object({ name: z.string() })

    // 1. Structured output Promise: timeout expires during failing onFinish -> propagates finish error, not TimeoutError
    const finishErr1 = new Error('finish boom timeout')
    const { adapter: structAdapter1 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: async () => ({
        data: { name: 'Ada' },
        rawText: '{"name":"Ada"}',
      }),
    })
    const structTimeoutRun = chat({
      threadId: 'thread-fail-finish-struct-timeout',
      adapter: structAdapter1,
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: PersonSchema,
      timeout: 30,
      middleware: [
        {
          name: 'failing-finish',
          onFinish: async () => {
            await new Promise((resolve) => setTimeout(resolve, 60))
            throw finishErr1
          },
        },
      ],
    })
    const assert1 = expect(structTimeoutRun).rejects.toBe(finishErr1)
    await vi.advanceTimersByTimeAsync(70)
    await assert1

    // 2. Structured output Promise: caller aborts during failing onFinish -> propagates finish error (not swallowed)
    const finishErr2 = new Error('finish boom caller')
    const controller2 = new AbortController()
    const { adapter: structAdapter2 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
      structuredOutput: async () => ({
        data: { name: 'Grace' },
        rawText: '{"name":"Grace"}',
      }),
    })
    const structCallerRun = chat({
      threadId: 'thread-fail-finish-struct-caller',
      adapter: structAdapter2,
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: PersonSchema,
      abortController: controller2,
      timeout: 60_000,
      middleware: [
        {
          name: 'failing-finish',
          onFinish: async () => {
            controller2.abort(new Error('late caller abort'))
            await Promise.resolve()
            throw finishErr2
          },
        },
      ],
    })
    await expect(structCallerRun).rejects.toBe(finishErr2)

    // 3. Non-streaming text: timeout expires during failing onFinish -> propagates finish error, not TimeoutError
    const finishErr3 = new Error('text finish boom timeout')
    const { adapter: textAdapter1 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('hello'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const textTimeoutRun = chat({
      threadId: 'thread-fail-finish-text-timeout',
      adapter: textAdapter1,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      timeout: 30,
      middleware: [
        {
          name: 'failing-finish',
          onFinish: async () => {
            await new Promise((resolve) => setTimeout(resolve, 60))
            throw finishErr3
          },
        },
      ],
    })
    const assert3 = expect(textTimeoutRun).rejects.toBe(finishErr3)
    await vi.advanceTimersByTimeAsync(70)
    await assert3

    // 4. Non-streaming text: caller aborts during failing onFinish -> propagates finish error (not swallowed)
    const finishErr4 = new Error('text finish boom caller')
    const controller4 = new AbortController()
    const { adapter: textAdapter2 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('hello'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const textCallerRun = chat({
      threadId: 'thread-fail-finish-text-caller',
      adapter: textAdapter2,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      abortController: controller4,
      timeout: 60_000,
      middleware: [
        {
          name: 'failing-finish',
          onFinish: async () => {
            controller4.abort(new Error('late caller abort'))
            await Promise.resolve()
            throw finishErr4
          },
        },
      ],
    })
    await expect(textCallerRun).rejects.toBe(finishErr4)
  })

  it('closes settled MCP sources promptly and defers a single close for late-acquired discovery, while respecting keep-alive', async () => {
    vi.useFakeTimers()
    const { adapter } = createMockAdapter({ iterations: [] })

    // 1. Default connection: 'close' -> already-settled sibling closes promptly;
    // in-flight lazy source defers its single close() until late acquisition settles.
    const lateDiscover = deferred<Array<any>>()
    let fastCloseCalls = 0
    const fastSource: MCPToolSource = {
      tools: async () => [],
      close: async () => {
        fastCloseCalls++
      },
    }
    let lazyCloseCalls = 0
    let connected = false
    const lazySource: MCPToolSource = {
      tools: async () => {
        const result = await lateDiscover.promise
        connected = true
        return result
      },
      close: async () => {
        lazyCloseCalls++
        if (connected) connected = false
      },
    }

    const run = chat({
      threadId: 'thread-mcp-late-acquire',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: { clients: [fastSource, lazySource] },
      timeout: 40,
    })
    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await assertion
    expect(fastCloseCalls).toBe(1)
    expect(lazyCloseCalls).toBe(0)

    // Source ignores signal and finishes connecting AFTER timeout disposal
    lateDiscover.resolve([])
    await vi.advanceTimersByTimeAsync(0)
    expect(connected).toBe(false)
    expect(lazyCloseCalls).toBe(1)

    // 2. connection: 'keep-alive' -> never closes even on late acquisition
    const lateKeepAlive = deferred<Array<any>>()
    let keepAliveCloseCalls = 0
    const keepAliveSource: MCPToolSource = {
      tools: () => lateKeepAlive.promise,
      close: async () => {
        keepAliveCloseCalls++
      },
    }
    const kaRun = chat({
      threadId: 'thread-mcp-late-keepalive',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: { clients: [keepAliveSource], connection: 'keep-alive' },
      timeout: 40,
    })
    const kaAssert = expect(kaRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await kaAssert
    lateKeepAlive.resolve([])
    await vi.advanceTimersByTimeAsync(0)
    expect(keepAliveCloseCalls).toBe(0)
  })

  it('propagates failing onFinish errors after caller abort on routed main and handoff main', async () => {
    vi.useFakeTimers()
    const worker = defineAgent({
      name: 'worker',
      description: 'Quick worker',
      run: async () => 'worker output',
    })

    // 1. Router selects ['main']
    const finishErr1 = new Error('routed main finish boom')
    const controller1 = new AbortController()
    const { adapter: mainAdapter1 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('main reply'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const mainRouteRun = collectChunks(
      chat({
        threadId: 'thread-routed-main-finish-err',
        adapter: mainAdapter1,
        messages: [{ role: 'user', content: 'hi' }],
        abortController: controller1,
        timeout: 60_000,
        subagents: {
          agents: [worker],
          router: () => ['main'],
        },
        middleware: [
          {
            name: 'failing-finish',
            onFinish: async () => {
              controller1.abort(new Error('late caller abort'))
              await Promise.resolve()
              throw finishErr1
            },
          },
        ],
      }) as AsyncIterable<StreamChunk>,
    )
    await expect(mainRouteRun).rejects.toBe(finishErr1)

    // 2. Handoff to main after child completes
    const finishErr2 = new Error('handoff main finish boom')
    const controller2 = new AbortController()
    const { adapter: mainAdapter2 } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('handoff reply'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const handoffRun = collectChunks(
      chat({
        threadId: 'thread-handoff-main-finish-err',
        adapter: mainAdapter2,
        messages: [{ role: 'user', content: 'hi' }],
        abortController: controller2,
        timeout: 60_000,
        subagents: {
          agents: [worker],
          router: () => ['worker'],
          strategy: 'handoff',
        },
        middleware: [
          {
            name: 'failing-finish',
            onFinish: async () => {
              controller2.abort(new Error('late caller abort'))
              await Promise.resolve()
              throw finishErr2
            },
          },
        ],
      }) as AsyncIterable<StreamChunk>,
    )
    await expect(handoffRun).rejects.toBe(finishErr2)
  })

  it('keeps the deadline and finish errors when a routed run finishes without main', async () => {
    vi.useFakeTimers()
    const worker = defineAgent({
      name: 'worker',
      description: 'Quick worker',
      run: async () => 'worker output',
    })
    const subagents = { agents: [worker], router: () => ['worker'] }

    // The deadline expires while the finish-only run discovers MCP tools.
    const { adapter } = createMockAdapter({ iterations: [] })
    const onAbort = vi.fn()
    const onFinish = vi.fn()
    const timedOut = expect(
      collectChunks(
        chat({
          threadId: 'thread-finish-only-timeout',
          adapter,
          messages: [{ role: 'user', content: 'hi' }],
          timeout: 50,
          subagents,
          mcp: {
            clients: [
              { tools: () => new Promise(() => {}), close: async () => {} },
            ],
          },
          middleware: [{ name: 'observer', onAbort, onFinish }],
        }) as AsyncIterable<StreamChunk>,
      ),
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(50)
    await timedOut
    expect(onFinish).not.toHaveBeenCalled()
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onAbort.mock.calls[0]![1]).toMatchObject({ timedOut: true })

    // The caller aborts during an `onFinish` that then throws.
    const finishError = new Error('finish boom')
    const controller = new AbortController()
    await expect(
      collectChunks(
        chat({
          threadId: 'thread-finish-only-error',
          adapter,
          messages: [{ role: 'user', content: 'hi' }],
          abortController: controller,
          timeout: 60_000,
          subagents,
          middleware: [
            {
              name: 'failing-finish',
              onFinish: async () => {
                controller.abort(new Error('late caller abort'))
                await Promise.resolve()
                throw finishError
              },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      ),
    ).rejects.toBe(finishError)
  })

  it('rejects with TimeoutError when timeout fires in onChunk for the finish of a finish-only run', async () => {
    vi.useFakeTimers()
    const worker = defineAgent({
      name: 'worker',
      description: 'Quick worker',
      run: async () => 'worker output',
    })
    const onAbort = vi.fn()
    const onFinish = vi.fn()
    const assertion = expect(
      collectChunks(
        chat({
          threadId: 'thread-finish-only-slow-chunk',
          adapter: createMockAdapter({ iterations: [] }).adapter,
          messages: [{ role: 'user', content: 'hi' }],
          timeout: 50,
          subagents: { agents: [worker], router: () => ['worker'] },
          middleware: [
            {
              name: 'slow-finish-chunk',
              onChunk: async (_ctx, chunk) => {
                if (chunk.type !== 'RUN_FINISHED') return
                await new Promise((resolve) => setTimeout(resolve, 80))
              },
              onAbort,
              onFinish,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      ),
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(80)
    await assertion
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onAbort.mock.calls[0]![1]).toMatchObject({ timedOut: true })
    expect(onFinish).not.toHaveBeenCalled()
  })

  it.each([undefined, 60_000])(
    'rejects with the original error when an MCP source throws synchronously (timeout: %s)',
    async (timeout) => {
      const error = new Error('sync discovery boom')
      const onDiscoveryError = vi.fn()
      const close = vi.fn(async () => {})
      await expect(
        collectChunks(
          chat({
            threadId: 'thread-mcp-sync-throw',
            adapter: createMockAdapter({
              iterations: [[ev.runStarted(), ev.runFinished('stop')]],
            }).adapter,
            messages: [{ role: 'user', content: 'hi' }],
            ...(timeout !== undefined && { timeout }),
            mcp: {
              clients: [
                {
                  tools: () => {
                    throw error
                  },
                  close,
                },
              ],
              onDiscoveryError,
            },
          }) as AsyncIterable<StreamChunk>,
        ),
      ).rejects.toBe(error)
      expect(onDiscoveryError).not.toHaveBeenCalled()
      expect(close).toHaveBeenCalledTimes(1)
    },
  )

  it('defers single close for late MCP prompt and resource operations and stops new reads after abort', async () => {
    vi.useFakeTimers()
    const { adapter } = createMockAdapter({ iterations: [] })

    // 1. Late getPrompt + fallback source must not be called after abort
    const latePrompt = deferred<{ messages: Array<any> }>()
    let promptCloseCalls = 0
    let promptConnected = false
    let fallbackPromptCalled = false
    const slowPromptSource: MCPToolSource = {
      tools: async () => [],
      getPrompt: async () => {
        const res = await latePrompt.promise
        promptConnected = true
        return res
      },
      close: async () => {
        promptCloseCalls++
        if (promptConnected) promptConnected = false
      },
    }
    let fallbackCloseCalls = 0
    const fallbackPromptSource: MCPToolSource = {
      tools: async () => [],
      getPrompt: async () => {
        fallbackPromptCalled = true
        return { messages: [] }
      },
      close: async () => {
        fallbackCloseCalls++
      },
    }

    const promptRun = chat({
      threadId: 'thread-mcp-late-prompt',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: {
        clients: [slowPromptSource, fallbackPromptSource],
        prompts: { name: 'summary' },
      },
      timeout: 40,
    })
    const promptAssert = expect(promptRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await promptAssert
    // Settled sibling closed promptly; in-flight prompt source defers close
    expect(fallbackCloseCalls).toBe(1)
    expect(promptCloseCalls).toBe(0)

    latePrompt.resolve({ messages: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(promptConnected).toBe(false)
    expect(promptCloseCalls).toBe(1)
    expect(fallbackPromptCalled).toBe(false)

    // 2. Late readResource + second URI must not start after abort
    const lateRead = deferred<{
      contents: Array<{ uri: string; text: string }>
    }>()
    let resourceCloseCalls = 0
    let resourceConnected = false
    const readUris: Array<string> = []
    const slowResourceSource: MCPToolSource = {
      tools: async () => [],
      readResource: async (uri) => {
        readUris.push(uri)
        const res = await lateRead.promise
        resourceConnected = true
        return res
      },
      close: async () => {
        resourceCloseCalls++
        if (resourceConnected) resourceConnected = false
      },
    }

    const resourceRun = chat({
      threadId: 'thread-mcp-late-resource',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: {
        clients: [slowResourceSource],
        attachResources: { uris: ['file:///a.txt', 'file:///b.txt'] },
      },
      timeout: 40,
    })
    const resourceAssert = expect(resourceRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await resourceAssert
    expect(resourceCloseCalls).toBe(0)

    lateRead.resolve({
      contents: [{ uri: 'file:///a.txt', text: 'hello' }],
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(resourceConnected).toBe(false)
    expect(resourceCloseCalls).toBe(1)
    expect(readUris).toEqual(['file:///a.txt'])

    // 3. Auto-resource listing + delayed requestMeta must not start a read after abort
    const lateList = deferred<Array<{ uri: string }>>()
    let listCloseCalls = 0
    let listConnected = false
    let autoReadCalled = false
    const autoListSource: MCPToolSource = {
      tools: async () => [],
      listResources: async () => {
        const items = await lateList.promise
        listConnected = true
        return items
      },
      readResource: async () => {
        autoReadCalled = true
        return { contents: [] }
      },
      close: async () => {
        listCloseCalls++
        if (listConnected) listConnected = false
      },
    }
    const autoRun = chat({
      threadId: 'thread-mcp-late-autolist',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: {
        clients: [autoListSource],
        attachResources: { auto: true, max: 4 },
      },
      timeout: 40,
    })
    const autoAssert = expect(autoRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await autoAssert
    expect(listCloseCalls).toBe(0)
    lateList.resolve([{ uri: 'file:///auto.txt' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(listConnected).toBe(false)
    expect(listCloseCalls).toBe(1)
    expect(autoReadCalled).toBe(false)

    // 4. Delayed requestMeta resolving after abort must not start readResource
    const lateMeta = deferred<Record<string, unknown>>()
    let metaReadCalled = false
    const metaSource: MCPToolSource = {
      tools: async () => [],
      readResource: async () => {
        metaReadCalled = true
        return { contents: [] }
      },
      close: async () => {},
    }
    const metaRun = chat({
      threadId: 'thread-mcp-late-meta',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: {
        clients: [metaSource],
        attachResources: { uris: ['file:///meta.txt'] },
        requestMeta: () => lateMeta.promise,
      },
      timeout: 40,
    })
    const metaAssert = expect(metaRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await metaAssert
    lateMeta.resolve({ traceId: 'late' })
    await vi.advanceTimersByTimeAsync(0)
    expect(metaReadCalled).toBe(false)
  })

  it('preserves live-signal provider error identity when onError triggers caller abort or deadline across modes', async () => {
    vi.useFakeTimers()

    const schema = z.object({ answer: z.string() })
    const worker = defineAgent({
      name: 'worker',
      description: 'Unused worker',
      run: async () => 'worker',
    })
    const modes = [
      'stream',
      'text',
      'structured',
      'router-main',
      'handoff-main',
    ] as const
    const triggers = ['caller-abort', 'deadline'] as const

    for (const mode of modes) {
      for (const trigger of triggers) {
        const providerErr = new Error(`${mode} provider boom (${trigger})`)
        const abortController = new AbortController()
        let onErrorCount = 0
        let onAbortCount = 0
        const { adapter } = createMockAdapter({
          ...(mode === 'structured'
            ? {
                iterations: [
                  [
                    ev.runStarted(),
                    ev.textStart(),
                    ev.textContent('thinking'),
                    ev.textEnd(),
                    ev.runFinished('stop'),
                  ],
                ],
                structuredOutput: async () => {
                  throw providerErr
                },
              }
            : {
                chatStreamFn: async function* () {
                  yield* []
                  throw providerErr
                },
              }),
        })
        const middleware: Array<ChatMiddleware> = [
          {
            name: `abort-in-on-error-${mode}-${trigger}`,
            onError: async () => {
              onErrorCount++
              if (trigger === 'caller-abort') {
                abortController.abort(new Error('late caller abort'))
              } else {
                await new Promise((r) => setTimeout(r, 80))
              }
            },
            onAbort: () => {
              onAbortCount++
            },
          },
        ]

        const base = {
          threadId: `thread-${mode}-err-${trigger}`,
          adapter,
          messages: [{ role: 'user' as const, content: 'hi' }],
          abortController,
          timeout: 40,
          middleware,
        }

        const run: Promise<unknown> =
          mode === 'stream'
            ? collectChunks(chat(base) as AsyncIterable<StreamChunk>)
            : mode === 'text'
              ? chat({ ...base, stream: false })
              : mode === 'structured'
                ? chat({ ...base, outputSchema: schema })
                : chat({
                    ...base,
                    stream: false,
                    subagents:
                      mode === 'router-main'
                        ? { agents: [worker], router: () => ['main'] }
                        : {
                            agents: [worker],
                            strategy: 'handoff',
                            router: () => ['worker'],
                          },
                  })

        const assertion =
          mode === 'structured'
            ? expect(run).rejects.toThrow(providerErr.message)
            : expect(run).rejects.toBe(providerErr)
        if (trigger === 'deadline') {
          await vi.advanceTimersByTimeAsync(100)
        }
        await assertion
        expect(onErrorCount).toBe(1)
        expect(onAbortCount).toBe(0)
      }
    }
  })

  it('preserves structured validation failure when onError triggers caller abort or deadline', async () => {
    vi.useFakeTimers()

    const schema = z.object({ answer: z.string() })

    for (const trigger of ['caller-abort', 'deadline'] as const) {
      const abortController = new AbortController()
      let onErrorCount = 0
      let onAbortCount = 0
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('{"wrong":123}'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
        structuredOutput: async () => ({
          data: { wrong: 123 },
          rawText: '{"wrong":123}',
        }),
      })
      const run = chat({
        threadId: `thread-structured-val-${trigger}`,
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        outputSchema: schema,
        abortController,
        timeout: 40,
        middleware: [
          {
            name: `abort-in-validation-on-error-${trigger}`,
            onError: async () => {
              onErrorCount++
              if (trigger === 'caller-abort') {
                abortController.abort(new Error('late caller abort'))
              } else {
                await new Promise((r) => setTimeout(r, 80))
              }
            },
            onAbort: () => {
              onAbortCount++
            },
          },
        ],
      })

      let caught: unknown
      const handled = run.catch((err) => {
        caught = err
      })
      if (trigger === 'deadline') {
        await vi.advanceTimersByTimeAsync(100)
      }
      await handled

      expect(caught).toBeInstanceOf(Error)
      expect((caught as Error).name).not.toBe('AbortError')
      expect((caught as Error).name).not.toBe('TimeoutError')
      expect((caught as Error).message).toMatch(/validation|answer|string/i)
      expect(onErrorCount).toBe(1)
      expect(onAbortCount).toBe(0)
    }
  })

  it('tracks async MCP onDiscoveryError per source, skips remaining handlers after abort, and preserves keep-alive', async () => {
    vi.useFakeTimers()

    const { adapter } = createMockAdapter({
      iterations: [[ev.runStarted(), ev.runFinished('stop')]],
    })

    // 1. In-flight onDiscoveryError defers its own source.close() until it settles,
    //    closes settled siblings promptly, and skips subsequent failed sources after abort.
    const lateErrorWork = deferred<void>()
    let source1Connected = false
    let source1CloseCalls = 0
    let siblingCloseCalls = 0
    let source3CloseCalls = 0
    let onDiscoveryErrorCalls = 0

    const source1: MCPToolSource = {
      tools: async () => {
        throw new Error('source1 discovery failed')
      },
      close: async () => {
        source1CloseCalls++
        if (source1Connected) source1Connected = false
      },
    }
    const sibling: MCPToolSource = {
      tools: async () => [],
      close: async () => {
        siblingCloseCalls++
      },
    }
    const source3: MCPToolSource = {
      tools: async () => {
        throw new Error('source3 discovery failed')
      },
      close: async () => {
        source3CloseCalls++
      },
    }

    const run = chat({
      threadId: 'thread-mcp-late-on-discovery-error',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: {
        clients: [source1, sibling, source3],
        onDiscoveryError: async (_err, source) => {
          onDiscoveryErrorCalls++
          if (source === source1) {
            await lateErrorWork.promise
            source1Connected = true
          }
        },
      },
      timeout: 40,
    })

    const assertion = expect(run).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await assertion

    // Bounded settlement: sibling and source3 already closed, source1 waits for onDiscoveryError
    expect(siblingCloseCalls).toBe(1)
    expect(source3CloseCalls).toBe(1)
    expect(source1CloseCalls).toBe(0)
    expect(onDiscoveryErrorCalls).toBe(1)

    // Once onDiscoveryError finishes and opens a late connection, source1 closes once
    lateErrorWork.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(source1Connected).toBe(false)
    expect(source1CloseCalls).toBe(1)
    // source3's onDiscoveryError must not have started after abort
    expect(onDiscoveryErrorCalls).toBe(1)

    // 2. keep-alive never calls close() even after async onDiscoveryError settles
    const keepAliveWork = deferred<void>()
    let keepAliveCloseCalls = 0
    const keepAliveSource: MCPToolSource = {
      tools: async () => {
        throw new Error('keep-alive discovery failed')
      },
      close: async () => {
        keepAliveCloseCalls++
      },
    }

    const keepAliveRun = chat({
      threadId: 'thread-mcp-late-on-discovery-error-keep-alive',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      mcp: {
        clients: [keepAliveSource],
        connection: 'keep-alive',
        onDiscoveryError: async () => {
          await keepAliveWork.promise
        },
      },
      timeout: 40,
    })

    const keepAliveAssert = expect(keepAliveRun).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    await vi.advanceTimersByTimeAsync(40)
    await keepAliveAssert
    keepAliveWork.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(keepAliveCloseCalls).toBe(0)
  })
})
