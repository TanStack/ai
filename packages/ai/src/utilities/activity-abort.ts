/**
 * Shared abort/timeout composition for media (and summarize) activities.
 *
 * Callers pass optional `timeout` and/or `abortSignal` on activity options.
 * Core composes them into one effective signal, races the adapter call so a
 * hung provider still rejects, clears timeout resources on settle, and
 * classifies aborts so lifecycle middleware gets `onAbort` rather than
 * `onError`.
 */

const ABORT_ERROR_NAMES = new Set([
  'AbortError',
  'TimeoutError',
  'APIUserAbortError',
  'RequestAbortedError',
])

export interface CombinedAbortSignal {
  signal: AbortSignal | undefined
  dispose: () => void
}

/**
 * Combine two optional AbortSignals into one that aborts when either does.
 * Returns the other signal directly when one is absent or already aborted.
 * First abort wins and preserves its reason.
 *
 * Manual implementation — `AbortSignal.any` requires Node >= 20.3.
 */
export function combineAbortSignals(
  a: AbortSignal | undefined,
  b: AbortSignal | undefined,
): CombinedAbortSignal {
  const noDispose = () => {}
  if (!a) return { signal: b, dispose: noDispose }
  if (!b) return { signal: a, dispose: noDispose }
  if (a.aborted) return { signal: a, dispose: noDispose }
  if (b.aborted) return { signal: b, dispose: noDispose }

  const controller = new AbortController()
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    a.removeEventListener('abort', onAbortA)
    b.removeEventListener('abort', onAbortB)
  }
  const abort = (source: AbortSignal) => {
    if (!controller.signal.aborted) controller.abort(source.reason)
    dispose()
  }
  const onAbortA = () => abort(a)
  const onAbortB = () => abort(b)
  a.addEventListener('abort', onAbortA, { once: true })
  b.addEventListener('abort', onAbortB, { once: true })

  return { signal: controller.signal, dispose }
}

function createTimeoutReason(ms: number): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(`Activity timed out after ${ms}ms`, 'TimeoutError')
  }
  const err = new Error(`Activity timed out after ${ms}ms`)
  err.name = 'TimeoutError'
  return err
}

/**
 * Every Error that `toAbortError` returned. A caller can abort with its own
 * Error, such as `new Error('call ended')`, which has no abort name. This set
 * keeps the fact that it came from an abort, without changing the Error.
 */
const abortErrors = new WeakSet<Error>()

/** Normalize an abort reason into an Error the activity can reject with. */
export function toAbortError(reason: unknown): Error {
  let err: Error
  if (reason instanceof Error) {
    err = reason
  } else {
    err = new Error(
      typeof reason === 'string' && reason.length > 0
        ? reason
        : 'The operation was aborted',
    )
    err.name = 'AbortError'
  }
  abortErrors.add(err)
  return err
}

/** Whether an activity rejected with this Error because its signal aborted. */
export function isAbortRejection(error: unknown): boolean {
  return error instanceof Error && abortErrors.has(error)
}

export interface ActivityAbortControls {
  /** Effective signal, or `undefined` when neither timeout nor caller signal. */
  signal: AbortSignal | undefined
  /** Timeout-only signal, present only when `timeout` was provided. */
  timeoutSignal: AbortSignal | undefined
  /** Clear the timeout timer if one was set. Idempotent. */
  clear: () => void
}

/** Maximum delay Node.js `setTimeout` accepts without 32-bit signed overflow (~24.8 days). */
const MAX_TIMEOUT_MS = 2_147_483_647

/**
 * Compose an activity-level timeout with a caller AbortSignal.
 *
 * - No SDK-wide default timeout; omit both for unlimited wait.
 * - First of caller cancellation or timeout wins and keeps its reason.
 * - Call `clear()` when the activity settles (success or failure) so timers
 *   do not leak.
 */
export function createActivityAbortControls(options: {
  abortSignal?: AbortSignal
  timeout?: number
}): ActivityAbortControls {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  let timeoutSignal: AbortSignal | undefined

  if (options.timeout !== undefined) {
    if (!Number.isFinite(options.timeout) || options.timeout < 0) {
      throw new Error(
        `Invalid activity timeout: expected a non-negative finite number, got ${String(options.timeout)}`,
      )
    }
    const controller = new AbortController()
    timeoutSignal = controller.signal
    const ms = options.timeout
    let remaining = ms
    const schedule = () => {
      const delay = Math.min(remaining, MAX_TIMEOUT_MS)
      remaining -= delay
      timeoutId = setTimeout(() => {
        timeoutId = undefined
        if (remaining > 0) {
          schedule()
        } else {
          controller.abort(createTimeoutReason(ms))
        }
      }, delay)
    }
    schedule()
  }

  const combined = combineAbortSignals(options.abortSignal, timeoutSignal)

  return {
    signal: combined.signal,
    timeoutSignal,
    clear: () => {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId)
        timeoutId = undefined
      }
      combined.dispose()
    },
  }
}

/**
 * Reject when `signal` aborts, even if the underlying promise ignores it.
 * Ensures activity-level timeouts work for adapters that do not yet forward
 * the signal to the provider SDK.
 *
 * When the signal wins, the adapter promise is observed with an empty handler
 * so a later settle cannot surface as an unhandled rejection.
 */
export function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise

  const swallow = () => {
    // Observe the adapter promise without acting on its outcome so a late
    // reject after we already aborted cannot become an unhandled rejection.
    promise.then(
      () => undefined,
      () => undefined,
    )
  }

  if (signal.aborted) {
    swallow()
    return Promise.reject(toAbortError(signal.reason))
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      swallow()
      reject(toAbortError(signal.reason))
    }
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      },
    )
  })
}

/**
 * Yield items from `iterable`, racing each `next()` against `signal` so a
 * stalled provider still unblocks on abort/timeout. Always invokes
 * `iterator.return()` on early exit; when exiting because `signal` aborted
 * while a `next()` call is still pending, triggers `iterator.return()` without
 * awaiting it (a stalled generator queues `return()` behind its pending `next()`).
 */
export async function* raceAsyncIterableWithAbort<T>(
  iterable: AsyncIterable<T>,
  signal: AbortSignal | undefined,
): AsyncIterable<T> {
  if (!signal) {
    yield* iterable
    return
  }

  const iterator = iterable[Symbol.asyncIterator]()
  let done = false
  let pendingNext = false

  try {
    while (true) {
      if (signal.aborted) {
        throw toAbortError(signal.reason)
      }
      pendingNext = true
      const nextPromise = iterator.next()
      let result: IteratorResult<T>
      try {
        result = await raceWithAbort(nextPromise, signal)
      } catch (error) {
        if (!signal.aborted) {
          pendingNext = false
          done = true
        }
        throw error
      }
      pendingNext = false
      if (result.done) {
        done = true
        return
      }
      yield result.value
    }
  } finally {
    if (!done && typeof iterator.return === 'function') {
      if (pendingNext || signal.aborted) {
        try {
          Promise.resolve(iterator.return()).then(
            () => undefined,
            () => undefined,
          )
        } catch {
          // Ignore synchronous cleanup errors while unwinding an abort.
        }
      } else {
        await raceWithAbort(Promise.resolve(iterator.return()), signal)
      }
    }
  }
}

/**
 * Whether a thrown value (and optional effective signal) should route to
 * middleware `onAbort` instead of `onError`.
 */
export function isActivityAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted) return true
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: unknown }).name
  return typeof name === 'string' && ABORT_ERROR_NAMES.has(name)
}

/** Best-effort string reason for {@link GenerationAbortInfo}. */
export function abortReasonMessage(
  error: unknown,
  signal?: AbortSignal,
): string | undefined {
  if (signal?.reason !== undefined) {
    if (typeof signal.reason === 'string') return signal.reason
    if (signal.reason instanceof Error) return signal.reason.message
  }
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return undefined
}

/**
 * Wait `ms` milliseconds. Rejects with an abort error as soon as `signal`
 * aborts, so a polling loop stops at once.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
  if (signal.aborted) {
    return Promise.reject(toAbortError(signal.reason))
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(toAbortError(signal.reason))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
