import { expect, it, vi } from 'vitest'
import { liveControls, stableFrame } from '../src/live-controls'
import type { ComputerControl } from '@tanstack/ai-computer-use'

it('polls while idle and leaves an outstanding observation alone until released', async () => {
  vi.useFakeTimers()
  const observe = vi.fn(async (): Promise<Array<ComputerControl>> => [])
  const perform = vi.fn(async () => true)
  const close = vi.fn()
  const open = vi.fn(() => ({ observe, perform, close }))
  const watch = liveControls(open)
  try {
    watch.start()
    await vi.advanceTimersByTimeAsync(310)
    expect(observe).toHaveBeenCalledTimes(2)
    const session = watch.open()
    const initial = await session.observe()
    const fresh = await session.observe()
    await vi.advanceTimersByTimeAsync(700)
    expect(observe).toHaveBeenCalledTimes(4)
    const step = { type: 'press' as const, id: 1 }
    expect(await session.perform(step, undefined, initial)).toBe(false)
    expect(await session.perform(step, undefined, fresh)).toBe(true)
    expect(perform).toHaveBeenCalledOnce()
    await session.observe()
    session.close()
    await vi.advanceTimersByTimeAsync(310)
    expect(open).toHaveBeenCalledOnce()
    watch.close()
    expect(close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    watch.close()
    vi.useRealTimers()
  }
})

it('polls less often while a session reads nothing', async () => {
  vi.useFakeTimers()
  const observe = vi.fn(async () => undefined)
  const watch = liveControls(() => ({
    observe,
    perform: async () => false,
    close() {},
  }))
  try {
    watch.start()
    // 0, 600 and 1800 ms. At a fixed 300 ms it would be 10 reads.
    await vi.advanceTimersByTimeAsync(3000)
    expect(observe).toHaveBeenCalledTimes(3)
  } finally {
    watch.close()
    vi.useRealTimers()
  }
})

it('waits for two matching stream frames before it returns one', async () => {
  const frames = [[1], [2], [3], [3]].map((f) => new Uint8Array(f))
  const capture = vi.fn(async () => frames.shift()!)
  expect(await stableFrame(capture)).toEqual(new Uint8Array([3]))
  expect(capture).toHaveBeenCalledTimes(4)
})

it('returns the latest frame when the screen keeps moving', async () => {
  let n = 0
  const frame = await stableFrame(
    async () => new Uint8Array([++n]),
    undefined,
    30,
  )
  expect(frame).toEqual(new Uint8Array([n]))
})
