import { expect, it, vi } from 'vitest'
import { liveControls } from '../src/live-controls'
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
