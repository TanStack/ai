import { setTimeout as sleep } from 'node:timers/promises'
import { EventEmitter, once } from 'node:events'
import { watchBrowserFrames } from '@tanstack/ai-computer-playwright'
import type { Page } from '@playwright/test'
import type { ComputerDriver } from '@tanstack/ai-computer-use'

// A tiny moving region may be unrelated to the click. Check decoded pixels,
// never the DOM. Only tolerate one small patch far from the target.
// ponytail: conservative for the 800 x 480 bench. A video still stops input.
async function sameView(
  page: Page | undefined,
  before: Buffer,
  after: Buffer,
  point?: { x: number; y: number } | false,
) {
  if (before.equals(after)) return true
  if (!page) return false
  const sources = [before, after].map(
    (png) => 'data:image/png;base64,' + png.toString('base64'),
  )
  return page.evaluate(
    async ({ images, click }) => {
      const [a, b] = await Promise.all(
        images.map(async (src) => {
          const image = new Image()
          image.src = src
          await image.decode()
          const canvas = document.createElement('canvas')
          canvas.width = image.width
          canvas.height = image.height
          const ctx = canvas.getContext('2d')!
          ctx.drawImage(image, 0, 0)
          return ctx.getImageData(0, 0, image.width, image.height)
        }),
      )
      if (a.width !== b.width || a.height !== b.height) return false
      const left = new Uint32Array(a.data.buffer)
      const right = new Uint32Array(b.data.buffer)
      let minX = a.width,
        minY = a.height,
        maxX = 0,
        maxY = 0
      for (let i = 0; i < left.length; i++) {
        if (left[i] === right[i]) continue
        if (click === false) return false
        const x = i % a.width
        const y = Math.floor(i / a.width)
        if (click && Math.abs(click.x - x) <= 96 && Math.abs(click.y - y) <= 48)
          return false
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minY = Math.min(minY, y)
        maxY = Math.max(maxY, y)
        if (maxX - minX >= 48 || maxY - minY >= 48) return false
      }
      return true
    },
    { images: sources, click: point },
  )
}

// Sample serially while the model thinks. After an action, take a fresh frame.
export function watchScreen(
  capture: ComputerDriver['screenshot'],
  controller: AbortController,
  page?: Page,
  mode: 'poll' | 'manual' | 'stream' = 'poll',
) {
  const { signal } = controller
  const frames = new EventEmitter()
  const stats = { changes: 0, sent: 0, streamed: 0, timeouts: 0, waits: 0 }
  let latest: Buffer | undefined
  let sent: Buffer | undefined
  let observeOnly = true
  let waitAfterClick = false
  let feedback: Buffer | undefined
  let timer: NodeJS.Timeout | undefined
  let pending: Promise<Buffer | undefined> | undefined

  function update(bytes: Uint8Array) {
    const frame = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    if (!latest?.equals(frame)) {
      stats.changes++
      if (waitAfterClick) feedback ??= frame
    }
    latest = frame
    frames.emit('frame')
    return frame
  }

  if (mode === 'stream' && !page) throw new Error('Missing Chromium page')
  const stream =
    mode === 'stream' && page
      ? watchBrowserFrames({
          page,
          signal,
          onFrame(bytes) {
            stats.streamed++
            update(bytes)
          },
        }).catch((error) => controller.abort(error))
      : undefined

  function sample() {
    clearTimeout(timer)
    pending = capture({ signal })
      .then((bytes) => {
        pending = undefined
        const frame = update(bytes)
        if (!signal.aborted && mode === 'poll') timer = setTimeout(sample, 30)
        return frame
      })
      .catch((error) => {
        controller.abort(error)
        return undefined
      })
    return pending
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  if (mode === 'poll') sample()

  async function fresh() {
    // A capture in progress can predate the action.
    await pending
    signal.throwIfAborted()
    const frame = await sample()
    signal.throwIfAborted()
    return frame!
  }

  return {
    fresh,
    // A quick cross-check while the resolver runs. guard() always captures
    // the live page again before dispatching an input.
    preview: stream ? async () => latest ?? fresh() : fresh,
    stats,
    get done() {
      return Promise.all([pending, stream])
    },
    // Only replace a final wait. A pause inside a batch can be essential
    // for the next action. Preserve the provider's approval metadata.
    waitForChange(args: unknown) {
      waitAfterClick = false
      feedback = undefined
      if (!args || typeof args !== 'object') return
      const actions =
        'actions' in args ? args.actions : 'action' in args ? [args.action] : []
      if (!Array.isArray(actions) || actions.at(-1)?.type !== 'wait') return
      if (actions.length === 1) {
        stats.waits++
        const action = { type: 'screenshot' }
        return {
          type: 'transformArgs' as const,
          args:
            'actions' in args
              ? { ...args, actions: [action] }
              : { ...args, action },
        }
      }
      if (actions.at(-2)?.type !== 'click') return
      waitAfterClick = true
      stats.waits++
      return {
        type: 'transformArgs' as const,
        args: { ...args, actions: actions.slice(0, -1) },
      }
    },
    async guard(args: unknown) {
      if (!args || typeof args !== 'object')
        throw new Error('Invalid computer call')
      const actions =
        'actions' in args ? args.actions : 'action' in args ? [args.action] : []
      observeOnly =
        Array.isArray(actions) &&
        actions.length > 0 &&
        actions.every((a) => a?.type === 'screenshot' || a?.type === 'wait')
      if (observeOnly || !sent) return
      const current = await fresh()
      const click =
        Array.isArray(actions) && actions.length === 1 ? actions[0] : undefined
      // A streamed PNG and a screenshot may encode identical pixels
      // differently. Only a single click can tolerate a small remote change.
      const point =
        click?.type === 'click' &&
        Number.isFinite(click.x) &&
        Number.isFinite(click.y)
          ? { x: click.x, y: click.y }
          : false
      if (await sameView(page, sent, current, point)) {
        feedback = undefined
        return
      }
      controller.abort(new Error('Screen changed during inference'))
      return {
        type: 'abort' as const,
        reason: 'Screen changed during inference',
      }
    },
    async screenshot() {
      if (!observeOnly || mode === 'manual' || (stream && !sent)) await fresh()
      // For click + wait, observe the transition after the click feedback.
      const waitForTransition = waitAfterClick || observeOnly
      const initial = waitAfterClick ? (feedback ?? latest) : sent
      feedback = undefined
      waitAfterClick = false
      // A click can intentionally leave the page unchanged. Only wait
      // for a transition when the caller is explicitly observing.
      const until = performance.now() + (waitForTransition ? 1000 : 100)
      for (;;) {
        signal.throwIfAborted()
        const candidate = latest
        if (candidate) {
          if (!initial || !(await sameView(page, initial, candidate))) {
            sent = candidate
            break
          }
          if (performance.now() >= until) {
            stats.timeouts++
            sent = candidate
            break
          }
        }
        if (mode === 'manual') {
          await sleep(30, undefined, { signal })
          await fresh()
        } else if (stream) {
          // Static pages emit no more frames. Do not miss a repaint that
          // arrived while the previous PNG was being compared.
          if (candidate !== latest) continue
          const wake = setTimeout(
            () => frames.emit('frame'),
            until - performance.now(),
          )
          try {
            await once(frames, 'frame', { signal })
          } finally {
            clearTimeout(wake)
          }
        } else {
          await once(frames, 'frame', { signal })
        }
      }
      signal.throwIfAborted()
      stats.sent++
      return sent
    },
  }
}
