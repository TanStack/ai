import type { ControlSession } from '@tanstack/ai-computer-use'

// Keep a pinned window warm while the model is working. Hand the session
// exclusively to one consumer so polling can never supersede an approval.
export function liveControls(open: () => ControlSession) {
  let idle: ControlSession | undefined
  let pending: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let busy = 0
  function poll() {
    if (!running || busy || pending) return
    const session = (idle ??= open())
    pending = session
      .observe()
      .catch(() => undefined)
      .then((controls) => {
        if (!controls && idle === session) {
          session.close()
          idle = undefined
        }
      })
      .finally(() => {
        pending = undefined
        if (running && !busy) {
          timer = setTimeout(poll, 300)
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
