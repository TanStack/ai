import { describe, expect, it, vi } from 'vitest'
import {
  DetachableRunCapability,
  EventType,
  RUN_CANCEL_REASON,
  chat,
  defineChatMiddleware,
  provideDetachableRun,
  requestRunCancel,
} from '@tanstack/ai'
import type {
  AdapterYieldChunk,
  AnyTextAdapter,
  ChatMiddleware,
  ChatMiddlewareContext,
  StreamChunk,
} from '@tanstack/ai'
import { memoryPersistence } from '../src/memory'
import { withPersistence } from '../src/middleware'
import type { AIPersistence, RunStore } from '../src'

/**
 * Abort semantics (Phase 3, Task 6).
 *
 * `'interrupted'` is a human-in-the-loop PAUSE and is NOT terminal; `'aborted'`
 * is an explicit end. Conflating them meant a cancelled run never reached a
 * terminal status, so nothing downstream (notably the reaper) could classify it.
 */

/** Adapter that emits RUN_STARTED then hangs until the signal aborts. */
function hangingAdapter(signal: AbortSignal): AnyTextAdapter {
  return {
    kind: 'text',
    name: 'mock',
    model: 'test-model',
    '~types': {},
    chatStream: () =>
      (async function* () {
        yield {
          type: EventType.RUN_STARTED,
          runId: 'r1',
          threadId: 't1',
          timestamp: 1,
        } satisfies StreamChunk
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      })(),
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
  } as unknown as AnyTextAdapter
}

/**
 * Stand-in for `withSandbox`'s durability wiring: declares the run detachable.
 * The capability is imported from CORE — persistence must never import
 * `@tanstack/ai-sandbox`, which is exactly why core owns it.
 */
const detachableProvider: ChatMiddleware = defineChatMiddleware({
  name: 'detachable-provider',
  provides: [DetachableRunCapability],
  setup(ctx: ChatMiddlewareContext) {
    provideDetachableRun(ctx, true)
  },
})

interface AbortScenario {
  /** Whether a middleware declares the run detachable. */
  detachable: boolean
  /** Abort reason. A string reaches `AbortInfo.reason`; omit for a bare close. */
  reason?: string
  /** Runs once the run row exists, before the abort (e.g. a durable cancel). */
  beforeAbort?: (runs: RunStore, runId: string) => Promise<void>
}

async function driveAbort(
  runId: string,
  scenario: AbortScenario,
  persistence = memoryPersistence(),
): Promise<AIPersistence> {
  const runs = persistence.stores.runs
  if (!runs) throw new Error('memoryPersistence must provide a run store')
  const controller = new AbortController()

  const stream = chat({
    adapter: hangingAdapter(controller.signal),
    messages: [{ role: 'user', content: 'hi' }],
    runId,
    threadId: 't1',
    abortController: controller,
    middleware: scenario.detachable
      ? [detachableProvider, withPersistence(persistence)]
      : [withPersistence(persistence)],
  }) as AsyncIterable<StreamChunk>

  const reader = (async () => {
    try {
      for await (const _ of stream) {
        // drain until the abort ends the stream
      }
    } catch {
      // an abort may reject the stream; the status is what is under test
    }
  })()

  // Let onConfig/onStart establish the run row before aborting.
  await vi.waitFor(async () => {
    expect((await runs.get(runId))?.status).toBe('running')
  })
  await scenario.beforeAbort?.(runs, runId)
  if (scenario.reason === undefined) controller.abort()
  else controller.abort(scenario.reason)
  await reader

  return persistence
}

describe('chat onAbort status', () => {
  it('writes aborted for an explicit cancel signalled in-process', async () => {
    // Detachable, so only the explicit cancel can make this terminal.
    const persistence = await driveAbort('cancel-inproc', {
      detachable: true,
      reason: RUN_CANCEL_REASON,
    })

    const run = await persistence.stores.runs!.get('cancel-inproc')
    expect(run?.status).toBe('aborted')
    expect(run?.finishedAt).toBeTypeOf('number')
  })

  it('writes aborted for an explicit cancel recorded durably', async () => {
    // The abort itself is indistinguishable from a disconnect (no cancel
    // reason); the intent is read back off the run record. This is the only
    // channel that works when the cancel reached a different host.
    const persistence = await driveAbort('cancel-durable', {
      detachable: true,
      beforeAbort: (runs, runId) => requestRunCancel(runs, runId),
    })

    const run = await persistence.stores.runs!.get('cancel-durable')
    expect(run?.status).toBe('aborted')
    expect(run?.finishedAt).toBeTypeOf('number')
  })

  it('writes NOTHING for a plain disconnect on a detachable run', async () => {
    const persistence = await driveAbort('detach-plain', {
      detachable: true,
    })

    // The agent is still running and a later attach can take it over, so the
    // record must stay claimable. `detachedSince` is the detach path's job.
    const run = await persistence.stores.runs!.get('detach-plain')
    expect(run?.status).toBe('running')
    expect(run?.finishedAt).toBeUndefined()
  })

  it('leaves the run open if an explicit cancel cannot retire pending interrupts', async () => {
    const persistence = memoryPersistence()
    const interrupts = persistence.stores.interrupts!
    const runId = 'cancel-store-failure'
    const cancel = vi
      .spyOn(interrupts, 'cancel')
      .mockRejectedValue(new Error('offline'))
    await driveAbort(
      runId,
      {
        detachable: true,
        reason: RUN_CANCEL_REASON,
        beforeAbort: async () => {
          await interrupts.create({
            interruptId: 'pending',
            threadId: 't1',
            runId,
            payload: { toolCallId: 'tc-1', toolName: 'run', input: {} },
            requestedAt: 4,
          })
        },
      },
      persistence,
    )
    expect(cancel).toHaveBeenCalledWith('pending')
    expect((await persistence.stores.runs!.get(runId))?.status).toBe('running')
  })

  it('writes aborted when a detachable run times out (timedOut: true, cancelRequested: false)', async () => {
    const persistence = memoryPersistence()
    const runId = 'detach-timeout'
    const adapter = {
      kind: 'text',
      name: 'mock',
      model: 'test-model',
      '~types': {},
      chatStream: () =>
        (async function* () {
          yield {
            type: EventType.RUN_STARTED,
            runId,
            threadId: 't1',
            timestamp: 1,
          } satisfies AdapterYieldChunk
          await new Promise(() => {})
        })(),
      structuredOutput: () => Promise.reject(new Error('unused')),
    } as unknown as AnyTextAdapter

    const stream = chat({
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      threadId: 't1',
      runId,
      timeout: 30,
      middleware: [
        defineChatMiddleware({
          name: 'test-detachable-publisher',
          setup(ctx) {
            provideDetachableRun(ctx, true)
          },
        }),
        withPersistence(persistence),
      ],
    })

    await expect(
      (async () => {
        for await (const _chunk of stream) {
          // drain until timeout
        }
      })(),
    ).rejects.toMatchObject({ name: 'TimeoutError' })

    const run = await persistence.stores.runs!.get(runId)
    expect(run?.status).toBe('aborted')
    expect(run?.finishedAt).toBeTypeOf('number')
  })

  it('retires pending interrupts owned by an active run on timeout while keeping unrelated ones', async () => {
    const persistence = memoryPersistence()
    const runId = 'active-timeout-interrupts'
    const adapter = {
      kind: 'text',
      name: 'mock',
      model: 'test-model',
      '~types': {},
      chatStream: () =>
        (async function* () {
          yield {
            type: EventType.RUN_STARTED,
            runId,
            threadId: 't1',
            timestamp: 1,
          } satisfies AdapterYieldChunk
          await persistence.stores.interrupts!.create({
            interruptId: 'int-active-1',
            threadId: 't1',
            runId,
            payload: { toolCallId: 'tc-1', toolName: 'run', input: {} },
            requestedAt: 1,
          })
          await persistence.stores.interrupts!.create({
            interruptId: 'int-other-run',
            threadId: 't1',
            runId: 'other-run',
            payload: { toolCallId: 'tc-2', toolName: 'other', input: {} },
            requestedAt: 1,
          })
          await new Promise(() => {})
        })(),
      structuredOutput: () => Promise.reject(new Error('unused')),
    } as unknown as AnyTextAdapter

    const stream = chat({
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      threadId: 't1',
      runId,
      timeout: 30,
      middleware: [withPersistence(persistence)],
    })

    await expect(
      (async () => {
        for await (const _chunk of stream) {
          // drain until timeout
        }
      })(),
    ).rejects.toMatchObject({ name: 'TimeoutError' })

    const run = await persistence.stores.runs!.get(runId)
    expect(run?.status).toBe('aborted')
    const pending = await persistence.stores.interrupts!.listPending('t1')
    expect(pending.map((r) => r.interruptId)).toEqual(['int-other-run'])
  })

  it('still writes aborted run status and updates streaming rows when interrupt cancellation fails on timeout', async () => {
    const persistence = memoryPersistence()
    const runId = 'timeout-interrupt-cancel-fails'
    persistence.stores.interrupts!.cancel = async () => {
      throw new Error('interrupt store unavailable')
    }

    const adapter = {
      kind: 'text',
      name: 'mock',
      model: 'test-model',
      '~types': {},
      chatStream: () =>
        (async function* () {
          yield {
            type: EventType.RUN_STARTED,
            runId,
            threadId: 't1',
            timestamp: 1,
          } satisfies AdapterYieldChunk
          yield {
            type: EventType.TEXT_MESSAGE_START,
            messageId: 'm-stream-1',
            role: 'assistant',
            timestamp: 2,
          } satisfies AdapterYieldChunk
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'm-stream-1',
            delta: 'partial',
            timestamp: 3,
          } satisfies AdapterYieldChunk
          await persistence.stores.interrupts!.create({
            interruptId: 'int-boom',
            threadId: 't1',
            runId,
            payload: { toolCallId: 'tc-1', toolName: 'run', input: {} },
            requestedAt: 4,
          })
          await new Promise(() => {})
        })(),
      structuredOutput: () => Promise.reject(new Error('unused')),
    } as unknown as AnyTextAdapter

    const stream = chat({
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      threadId: 't1',
      runId,
      timeout: 30,
      middleware: [withPersistence(persistence, { snapshotStreaming: true })],
    })

    await expect(
      (async () => {
        for await (const _chunk of stream) {
          // drain until timeout
        }
      })(),
    ).rejects.toMatchObject({ name: 'TimeoutError' })

    const run = await persistence.stores.runs!.get(runId)
    expect(run?.status).toBe('aborted')
    expect(run?.finishedAt).toBeTypeOf('number')
    const msgs = await persistence.stores.messages.loadThread('t1')
    const assistant = msgs.find((m) => m.id === 'm-stream-1')
    expect(
      (
        assistant?.metadata as
          | { tanstack?: { stopReason?: string } }
          | undefined
      )?.tanstack?.stopReason,
    ).toBe('aborted')
  })

  it('writes aborted for a plain disconnect on a non-detachable run', async () => {
    const persistence = await driveAbort('detach-absent', {
      detachable: false,
    })

    // No durability wired: there is no journal to reattach to, so the
    // disconnect really is the end of the run.
    const run = await persistence.stores.runs!.get('detach-absent')
    expect(run?.status).toBe('aborted')
    expect(run?.finishedAt).toBeTypeOf('number')
  })

  it('preserves known usage when the run is cancelled during a tool call', async () => {
    const persistence = memoryPersistence()
    const controller = new AbortController()
    const usage = {
      promptTokens: 9,
      completionTokens: 2,
      totalTokens: 11,
    }
    const adapter = {
      kind: 'text',
      name: 'mock',
      model: 'test-model',
      '~types': {},
      chatStream: () =>
        (async function* () {
          yield {
            type: EventType.RUN_STARTED,
            runId: 'usage-abort',
            threadId: 't1',
            timestamp: 1,
          } satisfies AdapterYieldChunk
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId: 'tool-1',
            toolCallName: 'cancel',
            timestamp: 1,
          } satisfies AdapterYieldChunk
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: 'tool-1',
            delta: '{}',
            timestamp: 1,
          } satisfies AdapterYieldChunk
          yield {
            type: EventType.RUN_FINISHED,
            runId: 'usage-abort',
            threadId: 't1',
            finishReason: 'tool_calls',
            timestamp: 1,
            usage,
          } satisfies AdapterYieldChunk
        })(),
      structuredOutput: async () => ({ data: {}, rawText: '{}' }),
    } as unknown as AnyTextAdapter

    const stream = chat({
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [
        {
          name: 'cancel',
          description: 'Cancel',
          execute: () => {
            controller.abort(RUN_CANCEL_REASON)
            return { cancelled: true }
          },
        },
      ],
      runId: 'usage-abort',
      threadId: 't1',
      abortController: controller,
      middleware: [withPersistence(persistence)],
    }) as AsyncIterable<StreamChunk>
    try {
      for await (const _ of stream) {
        // drain
      }
    } catch {
      // cancellation may reject the stream
    }

    expect(await persistence.stores.runs!.get('usage-abort')).toMatchObject({
      status: 'aborted',
      usage,
    })
  })

  it('clears a leftover detachedSince when the run completes', async () => {
    const persistence = memoryPersistence()
    const runs = persistence.stores.runs
    if (!runs) throw new Error('memoryPersistence must provide a run store')
    const runId = 'complete-clears-detach'
    await runs.createOrResume({ runId, threadId: 't1', startedAt: 1 })
    await runs.update(runId, { detachedSince: 1_000 })

    const adapter = {
      kind: 'text',
      name: 'mock',
      model: 'test-model',
      '~types': {},
      chatStream: () =>
        (async function* () {
          yield {
            type: EventType.RUN_STARTED,
            runId,
            threadId: 't1',
            timestamp: 1,
          } satisfies StreamChunk
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId: 't1',
            finishReason: 'stop',
            timestamp: 1,
          } satisfies StreamChunk
        })(),
      structuredOutput: async () => ({ data: {}, rawText: '{}' }),
    } as unknown as AnyTextAdapter

    const stream = chat({
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      runId,
      threadId: 't1',
      middleware: [withPersistence(persistence)],
    }) as AsyncIterable<StreamChunk>
    for await (const _ of stream) {
      // drain
    }

    const run = await runs.get(runId)
    expect(run?.status).toBe('completed')
    expect(run?.detachedSince).toBeUndefined()
  })
})

describe('interrupt status shape', () => {
  it('marks an interrupt boundary interrupted with NO finishedAt', async () => {
    const persistence = memoryPersistence()
    const adapter = {
      kind: 'text',
      name: 'mock',
      model: 'test-model',
      '~types': {},
      chatStream: () =>
        (async function* () {
          yield {
            type: EventType.RUN_STARTED,
            runId: 'r1',
            threadId: 't1',
            timestamp: 1,
          } satisfies StreamChunk
          yield {
            type: EventType.RUN_FINISHED,
            runId: 'r1',
            threadId: 't1',
            finishReason: 'tool_calls',
            timestamp: 1,
            outcome: {
              type: 'interrupt',
              interrupts: [
                { id: 'interrupt-1', reason: 'tool_call', toolCallId: 'tc1' },
              ],
            },
          } satisfies StreamChunk
        })(),
      structuredOutput: async () => ({ data: {}, rawText: '{}' }),
    } as unknown as AnyTextAdapter

    const stream = chat({
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      runId: 'r1',
      threadId: 't1',
      middleware: [withPersistence(persistence)],
    }) as AsyncIterable<StreamChunk>
    for await (const _ of stream) {
      // drain
    }

    const run = await persistence.stores.runs!.get('r1')
    expect(run?.status).toBe('interrupted')
    // A non-terminal status has not finished. Stamping a terminal timestamp on
    // it was the incoherence this task removed.
    expect(run?.finishedAt).toBeUndefined()
  })
})

/**
 * Adapter that reaches an interrupt boundary and then hangs until the signal
 * aborts, so the abort lands on a run the middleware already marked
 * `'interrupted'`. The abort lands before the invocation ends, so `chat()`
 * routes it to `onAbort` and not to `onFinish`.
 */
function interruptThenHangAdapter(signal: AbortSignal): AnyTextAdapter {
  return {
    kind: 'text',
    name: 'mock',
    model: 'test-model',
    '~types': {},
    chatStream: () =>
      (async function* () {
        yield {
          type: EventType.RUN_STARTED,
          runId: 'r1',
          threadId: 't1',
          timestamp: 1,
        } satisfies StreamChunk
        yield {
          type: EventType.RUN_FINISHED,
          runId: 'r1',
          threadId: 't1',
          finishReason: 'tool_calls',
          timestamp: 1,
          outcome: {
            type: 'interrupt',
            interrupts: [
              { id: 'interrupt-1', reason: 'tool_call', toolCallId: 'tc1' },
            ],
          },
        } satisfies StreamChunk
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      })(),
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
  } as unknown as AnyTextAdapter
}

async function driveInterruptedAbort(
  runId: string,
  reason?: string,
): Promise<AIPersistence> {
  const persistence = memoryPersistence()
  const runs = persistence.stores.runs
  if (!runs) throw new Error('memoryPersistence must provide a run store')
  const controller = new AbortController()

  // Non-detachable on purpose: no durability wired, which is the branch that
  // used to unconditionally terminalize the run.
  const stream = chat({
    adapter: interruptThenHangAdapter(controller.signal),
    messages: [{ role: 'user', content: 'hi' }],
    runId,
    threadId: 't1',
    abortController: controller,
    middleware: [withPersistence(persistence)],
  }) as AsyncIterable<StreamChunk>

  const reader = (async () => {
    try {
      for await (const _ of stream) {
        // drain until the abort ends the stream
      }
    } catch {
      // an abort may reject the stream; the status is what is under test
    }
  })()

  // Wait for the interrupt boundary to be recorded before aborting.
  await vi.waitFor(async () => {
    expect((await runs.get(runId))?.status).toBe('interrupted')
  })
  if (reason === undefined) controller.abort()
  else controller.abort(reason)
  await reader

  return persistence
}

describe('chat onAbort on a paused (interrupted) run', () => {
  it('writes NOTHING for a plain disconnect on a non-detachable interrupted run', async () => {
    const persistence = await driveInterruptedAbort('interrupted-plain')

    // The thread genuinely is waiting for a human: the interrupt rows stay
    // `'pending'` and the next request resumes them. Terminalizing the record
    // here produced a run that claimed to be finished while
    // `validatePendingResumes` still threw on it.
    const run = await persistence.stores.runs!.get('interrupted-plain')
    expect(run?.status).toBe('interrupted')
    expect(run?.finishedAt).toBeUndefined()
  })

  it('still writes aborted when an explicit cancel lands on an interrupted run', async () => {
    const persistence = await driveInterruptedAbort(
      'interrupted-cancel',
      RUN_CANCEL_REASON,
    )

    // The user gave up on the approval. The cancel band stays authoritative —
    // exempting interrupted runs from it would strand them forever.
    const run = await persistence.stores.runs!.get('interrupted-cancel')
    expect(run?.status).toBe('aborted')
    expect(run?.finishedAt).toBeTypeOf('number')
  })
})
