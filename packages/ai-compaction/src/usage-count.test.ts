import { describe, expect, it } from 'vitest'
import type { ModelMessage } from '@tanstack/ai'
import { countFromUsage, hashMessages } from './usage-count'

describe('hashMessages', () => {
  it('gives the same hash for a message whose keys come back in another order', async () => {
    const saved: ModelMessage = {
      role: 'assistant',
      content: 'hi',
      metadata: { b: 1, a: { y: 2, x: 3 } },
      id: 'm1',
    }
    const loaded: ModelMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'hi',
      metadata: { a: { x: 3, y: 2 }, b: 1 },
    }

    expect(await hashMessages([loaded])).toBe(await hashMessages([saved]))
  })

  it('still tells a changed message and a reordered list apart', async () => {
    const one: ModelMessage = { role: 'user', content: 'one' }
    const two: ModelMessage = { role: 'user', content: 'two' }

    expect(await hashMessages([one])).not.toBe(await hashMessages([two]))
    expect(await hashMessages([one, two])).not.toBe(
      await hashMessages([two, one]),
    )
  })
})

describe('countFromUsage', () => {
  it('ignores a saved usage whose token count is not finite and non-negative', async () => {
    const messages: Array<ModelMessage> = [{ role: 'user', content: 'one' }]
    const saved = {
      schemaVersion: 1,
      coveredCount: 1,
      lastCoveredHash: await hashMessages(messages),
      compacted: false,
    }

    for (const tokens of [Number.NaN, Infinity, -Infinity, -1]) {
      expect(
        await countFromUsage({ ...saved, tokens }, messages, () => 10, false),
      ).toBeUndefined()
    }
  })

  it('still counts a saved usage with zero or positive tokens', async () => {
    const messages: Array<ModelMessage> = [{ role: 'user', content: 'one' }]
    const saved = {
      schemaVersion: 1,
      coveredCount: 1,
      lastCoveredHash: await hashMessages(messages),
      compacted: false,
    }

    expect(
      await countFromUsage({ ...saved, tokens: 0 }, messages, () => 10, false),
    ).toBe(0)
    expect(
      await countFromUsage(
        { ...saved, tokens: 100 },
        messages,
        () => 10,
        false,
      ),
    ).toBe(100)
  })
})
