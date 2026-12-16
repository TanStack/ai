import { sleep } from './actions'

export interface AdaptiveScreenshotDelay {
  /** The page must show the same frame this long before it goes to the model. */
  quietMs: number
  /** The longest wait. The latest frame goes to the model at this time. */
  maxMs: number
  /** The pause between two captures. */
  pollMs: number
}

interface SettleOptions extends AdaptiveScreenshotDelay {
  /** The frame the model saw last. */
  seen?: Uint8Array
  signal?: AbortSignal
}

export function sameFrame(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function checkDelay({
  quietMs,
  maxMs,
  pollMs,
}: AdaptiveScreenshotDelay) {
  if (
    ![quietMs, maxMs, pollMs].every(
      (t) => Number.isSafeInteger(t) && t >= 0 && t <= 2147483647,
    ) ||
    pollMs === 0 ||
    quietMs > maxMs
  )
    throw new RangeError(
      'Use whole milliseconds, a positive pollMs and 0 <= quietMs <= maxMs.',
    )
}

/**
 * Wait for a frame that is different from `seen` and that stays the same for
 * `quietMs`. Stop at `maxMs` or when `signal` aborts. It reads only the
 * pixels, so it knows nothing about the page.
 *
 * ponytail: byte compare of PNG frames. A caret, a spinner or a video keeps
 * the frame moving, so the wait runs to `maxMs`. Compare a diff ratio or mask
 * regions if that gets common.
 */
export async function settleScreenshot(
  capture: () => Promise<Uint8Array>,
  { seen, quietMs, maxMs, pollMs, signal }: SettleOptions,
) {
  checkDelay({ quietMs, maxMs, pollMs })
  signal?.throwIfAborted()
  const start = performance.now()
  const previous = seen && new Uint8Array(seen)
  // A capture can stall even when polling has stopped. Bound each wait by
  // the same deadline, and ignore a late completion.
  function read() {
    let timer: ReturnType<typeof setTimeout>
    let abort: () => void
    return new Promise<Uint8Array | undefined>((resolve, reject) => {
      abort = () => reject(signal?.reason)
      signal?.addEventListener('abort', abort, { once: true })
      timer = setTimeout(
        () => resolve(undefined),
        Math.ceil(maxMs - (performance.now() - start)),
      )
      capture().then(resolve, reject)
    }).finally(() => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    })
  }
  const first = await read()
  signal?.throwIfAborted()
  if (!first) throw new Error('Screenshot timed out before the first frame.')
  let frame = new Uint8Array(first)
  let stableAt = performance.now()
  let changed = !previous || !sameFrame(frame, previous)
  while (performance.now() - start < maxMs) {
    if (changed && performance.now() - stableAt >= quietMs) {
      return { frame, idle: false }
    }
    await sleep(Math.min(pollMs, maxMs - (performance.now() - start)), signal)
    signal?.throwIfAborted()
    if (performance.now() - start >= maxMs) break
    const next = await read()
    signal?.throwIfAborted()
    if (!next) break
    if (sameFrame(next, frame)) continue
    frame = new Uint8Array(next)
    stableAt = performance.now()
    changed ||= !previous || !sameFrame(frame, previous)
  }
  return { frame, idle: !changed }
}
