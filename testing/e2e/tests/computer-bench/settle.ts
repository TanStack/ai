import { setTimeout as sleep } from 'node:timers/promises'

export interface SettleOptions {
  /** The frame the model saw last. `undefined` before the first frame. */
  seen: Uint8Array | undefined
  /** The page must show the same frame this long before it goes to the model. */
  quietMs: number
  /** The longest wait. The latest frame goes to the model at this time. */
  maxMs: number
  /** The pause between two captures. */
  pollMs: number
  signal?: AbortSignal
}

const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0

/**
 * Wait for a frame that is different from `seen` and that stays the same for
 * `quietMs`. Stop at `maxMs` or when `signal` aborts. It reads only the
 * pixels, so it knows nothing about the page.
 *
 * ponytail: byte compare of PNG frames. A caret, a spinner or a video keeps
 * the frame moving, so the wait runs to `maxMs`. Compare a diff ratio or mask
 * regions if that gets common.
 */
export async function settle(
  capture: () => Promise<Uint8Array>,
  { seen, quietMs, maxMs, pollMs, signal }: SettleOptions,
) {
  const start = performance.now()
  let frame = await capture()
  let stableAt = performance.now()
  let changed = !seen || !same(frame, seen)
  while (performance.now() - start < maxMs) {
    if (changed && performance.now() - stableAt >= quietMs) {
      return { frame, idle: false }
    }
    await sleep(pollMs, undefined, { signal })
    const next = await capture()
    if (same(next, frame)) continue
    frame = next
    stableAt = performance.now()
    changed ||= !seen || !same(frame, seen)
  }
  return { frame, idle: !changed }
}
