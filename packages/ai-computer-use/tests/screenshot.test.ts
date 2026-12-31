import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { settleScreenshot } from '../src/screenshot'

const delay = { pollMs: 5, quietMs: 10, maxMs: 25 }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => vi.useRealTimers())

it('keeps independent frames when a driver reuses the previous buffer', async () => {
  const seen = new Uint8Array([0])
  let count = 0
  const capture = async () => {
    seen[0] = ++count
    return seen
  }
  const pending = settleScreenshot(capture, { ...delay, seen })
  await vi.advanceTimersByTimeAsync(25)
  const result = await pending
  expect(result.idle).toBe(false)
  expect(result.frame[0]).toBeGreaterThan(3)
  seen[0] = 123
  expect(result.frame[0]).not.toBe(123)
})

const stalled = () => new Promise<Uint8Array>(() => {})
it('times out if the first capture never finishes', async () => {
  const result = expect(settleScreenshot(stalled, delay)).rejects.toThrow(
    /timed out/i,
  )
  await vi.advanceTimersByTimeAsync(25)
  await result
  expect(vi.getTimerCount()).toBe(0)
})

it('returns the last completed frame when a later capture stalls', async () => {
  const frame = new Uint8Array([1])
  const pending = settleScreenshot(
    vi.fn(stalled).mockResolvedValueOnce(frame),
    { ...delay, seen: frame },
  )
  await vi.advanceTimersByTimeAsync(25)
  expect(await pending).toEqual({ frame, idle: true })
  expect(vi.getTimerCount()).toBe(0)
})

it.each([0, 5])('cancels a stalled capture after %i ms', async (ms) => {
  const controller = new AbortController()
  const capture = vi.fn(stalled)
  if (ms) capture.mockResolvedValueOnce(new Uint8Array([1]))
  const pending = settleScreenshot(capture, {
    ...delay,
    signal: controller.signal,
  })
  await vi.advanceTimersByTimeAsync(ms)
  controller.abort(new Error('stopped'))
  await expect(pending).rejects.toThrow('stopped')
  expect(vi.getTimerCount()).toBe(0)
})
