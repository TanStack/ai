import type { ControlSession } from '@tanstack/ai-computer-use'

const POLL_MS = 300

// Keep a pinned window warm while the model is working. Hand the session
// exclusively to one consumer so polling can never supersede an approval.
export function liveControls(open: () => ControlSession) {
  let idle: ControlSession | undefined
  let pending: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let busy = 0
  // ponytail: an empty read doubles the wait, up to 5 s. A helper that cannot
  // start still restarts at that pace: keep the failure if that is too often.
  let delay = POLL_MS
  function poll() {
    if (!running || busy || pending) return
    const session = (idle ??= open())
    pending = session
      .observe()
      .catch(() => undefined)
      .then((controls) => {
        delay = controls ? POLL_MS : Math.min(delay * 2, 5000)
        if (!controls && idle === session) {
          session.close()
          idle = undefined
        }
      })
      .finally(() => {
        pending = undefined
        if (running && !busy) {
          timer = setTimeout(poll, delay)
          timer.unref?.()
        }
      })
  }
  return {
    start() {
      if (!running) {
        running = true
        poll()
      }
    },
    open(): ControlSession {
      clearTimeout(timer)
      busy++
      const warm = idle
      idle = undefined
      let session = warm ?? open()
      const ready = pending
      let first = true
      let latest: Awaited<ReturnType<ControlSession['observe']>>
      let closed = false
      return {
        async observe(signal) {
          if (warm) await ready
          signal?.throwIfAborted()
          if (closed) return
          const retry = first && warm
          first = false
          latest = undefined
          const controls = await session.observe(signal)
          if (!controls && retry && !closed) {
            session.close()
            session = open()
            latest = await session.observe(signal)
            return latest
          }
          latest = controls
          return latest
        },
        async switchTo(target, signal, observation) {
          if (closed || !latest || latest !== observation || !session.switchTo)
            return false
          latest = undefined
          return session.switchTo(target, signal, observation)
        },
        async selectMenu(path, signal, observation) {
          if (
            closed ||
            !latest ||
            latest !== observation ||
            !session.selectMenu
          )
            return false
          latest = undefined
          return session.selectMenu(path, signal, observation)
        },
        async perform(step, signal, observation) {
          if (closed || !latest || observation !== latest) return false
          latest = undefined
          return session.perform(step, signal, observation)
        },
        close() {
          if (closed) return
          closed = true
          busy--
          if (!running || idle || !latest) session.close()
          else idle = session
          poll()
        },
      }
    },
    close() {
      running = false
      clearTimeout(timer)
      idle?.close()
      idle = undefined
    },
  }
}

/**
 * A stream frame can show an animation half done, such as a pressed button.
 * Return the first frame that matches the one before it. The one-shot
 * capture is slower, so it already lands after most animations.
 *
 * ponytail: byte compare, max 1 s. A caret or a video keeps the frames
 * moving, and then the latest frame goes to the model.
 */
export async function stableFrame(
  capture: (signal?: AbortSignal) => Promise<Uint8Array>,
  signal?: AbortSignal,
  maxMs = 1000,
) {
  const end = performance.now() + maxMs
  let frame = await capture(signal)
  while (performance.now() < end) {
    const next = await capture(signal)
    if (Buffer.from(next).equals(Buffer.from(frame))) return next
    frame = next
  }
  return frame
}
