import { sleep } from './actions'
import type { ScreenRegion } from './types'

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

/**
 * Decode an 8-bit RGB or RGBA PNG without interlacing. Returns `undefined`
 * for any other format.
 */
async function decodePng(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  if (png.length < 33 || view.getUint32(0) !== 0x89504e47) return
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  const [depth, color, , , interlace] = png.subarray(24, 29)
  const channels = color === 2 ? 3 : color === 6 ? 4 : 0
  if (depth !== 8 || !channels || interlace !== 0) return
  const parts: Array<Uint8Array> = []
  for (let at = 8; at + 8 <= png.length;) {
    const length = view.getUint32(at)
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if (type === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + length))
    if (type === 'IEND') break
    at += 12 + length
  }
  const stream = new Blob(parts as Array<BlobPart>)
    .stream()
    .pipeThrough(new DecompressionStream('deflate'))
  const raw = new Uint8Array(await new Response(stream).arrayBuffer())
  const stride = width * channels
  if (raw.length < (stride + 1) * height) return
  const out = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const at = y * stride
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? (out[at + x - channels] ?? 0) : 0
      const up = y > 0 ? (out[at - stride + x] ?? 0) : 0
      const corner =
        y > 0 && x >= channels ? (out[at - stride + x - channels] ?? 0) : 0
      let base = 0
      if (filter === 1) base = left
      else if (filter === 2) base = up
      else if (filter === 3) base = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - corner
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - corner)
        base = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner
      }
      out[at + x] = ((row[x] ?? 0) + base) & 0xff
    }
  }
  return { width, height, channels, pixels: out }
}

/**
 * True when every changed pixel of two PNG frames lies in `regions`.
 * `display` maps the regions from driver coordinates to image pixels.
 * A color change of `NOISE` levels or less per channel is not a change: the
 * compositor can redraw a window edge a little differently.
 */
const NOISE = 2

type Decoded = NonNullable<Awaited<ReturnType<typeof decodePng>>>

/** Visit each pixel that differs between two PNG frames. Stop when `visit` returns `false`. */
async function eachChange(
  a: Uint8Array,
  b: Uint8Array,
  visit: (px: number, py: number, frame: Decoded) => boolean,
) {
  const [x, y] = await Promise.all([decodePng(a), decodePng(b)]).catch(() => [
    undefined,
    undefined,
  ])
  if (!x || !y || x.width !== y.width || x.height !== y.height) return false
  for (let py = 0; py < x.height; py++) {
    for (let px = 0; px < x.width; px++) {
      const p = (py * x.width + px) * x.channels
      const q = (py * y.width + px) * y.channels
      const changed = [0, 1, 2].some(
        (c) =>
          Math.abs((x.pixels[p + c] ?? 0) - (y.pixels[q + c] ?? 0)) > NOISE,
      )
      if (changed && !visit(px, py, x)) return false
    }
  }
  return true
}

export function changedOnlyIn(
  a: Uint8Array,
  b: Uint8Array,
  regions: ReadonlyArray<ScreenRegion>,
  display: { width: number; height: number },
) {
  return eachChange(a, b, (px, py, frame) => {
    const sx = frame.width / display.width
    const sy = frame.height / display.height
    return regions.some(
      (r) =>
        px >= r.x * sx &&
        px < (r.x + r.width) * sx &&
        py >= r.y * sy &&
        py < (r.y + r.height) * sy,
    )
  })
}

/** The side of one compared square, in driver coordinates. */
const CELL = 16

/**
 * The squares of the screen that differ between two PNG frames, in driver
 * coordinates, and their share of the screen. `undefined` when the frames
 * cannot be compared.
 */
export async function changedCells(
  a: Uint8Array,
  b: Uint8Array,
  display: { width: number; height: number },
) {
  const columns = Math.ceil(display.width / CELL)
  const rows = Math.ceil(display.height / CELL)
  const hit = new Uint8Array(columns * rows)
  const comparable = await eachChange(a, b, (px, py, frame) => {
    const column = Math.floor((px * display.width) / frame.width / CELL)
    const row = Math.floor((py * display.height) / frame.height / CELL)
    hit[row * columns + column] = 1
    return true
  })
  if (!comparable) return
  const regions: Array<ScreenRegion> = []
  hit.forEach((changed, i) => {
    if (changed)
      regions.push({
        x: (i % columns) * CELL,
        y: Math.floor(i / columns) * CELL,
        width: CELL,
        height: CELL,
      })
  })
  return { regions, share: regions.length / hit.length }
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
