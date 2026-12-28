import { describe, expect, it } from 'vitest'
import { mergeStreams } from '../src/utilities/merge-streams'

describe('mergeStreams', () => {
  it('merges 10k chunks across fast and slow streams without losing items', async () => {
    const fastTotal = 9_950
    const slowTotal = 50

    async function* fastStream(): AsyncGenerator<string> {
      for (let i = 0; i < fastTotal; i++) {
        yield `fast:${i}`
      }
    }

    async function* slowStream(): AsyncGenerator<string> {
      for (let i = 0; i < slowTotal; i++) {
        if (i % 10 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 1))
        }
        yield `slow:${i}`
      }
    }

    const received: Array<string> = []
    for await (const item of mergeStreams([fastStream(), slowStream()])) {
      received.push(item)
    }

    expect(received).toHaveLength(fastTotal + slowTotal)
    expect(received.filter((v) => v.startsWith('fast:'))).toHaveLength(
      fastTotal,
    )
    expect(received.filter((v) => v.startsWith('slow:'))).toHaveLength(
      slowTotal,
    )
  })

  it('closes all unfinished source iterators on early consumer break', async () => {
    let closedA = false
    let closedB = false

    const makeStream = (
      tag: string,
      onClose: () => void,
    ): AsyncIterable<string> => ({
      [Symbol.asyncIterator]() {
        let count = 0
        return {
          async next() {
            await new Promise((resolve) => setTimeout(resolve, 5))
            return { value: `${tag}:${count++}`, done: false }
          },
          async return() {
            onClose()
            return { value: undefined, done: true }
          },
        }
      },
    })

    const received: Array<string> = []
    for await (const item of mergeStreams([
      makeStream('a', () => {
        closedA = true
      }),
      makeStream('b', () => {
        closedB = true
      }),
    ])) {
      received.push(item)
      if (received.length >= 2) break
    }

    expect(received).toHaveLength(2)
    expect(closedA).toBe(true)
    expect(closedB).toBe(true)
  })

  it('propagates errors and closes remaining source iterators', async () => {
    let closedOther = false

    async function* failingStream(): AsyncGenerator<string> {
      yield 'ok-0'
      throw new Error('stream failure')
    }

    const slowOther: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            await new Promise((resolve) => setTimeout(resolve, 20))
            return { value: 'other', done: false }
          },
          async return() {
            closedOther = true
            return { value: undefined, done: true }
          },
        }
      },
    }

    await expect(async () => {
      for await (const _chunk of mergeStreams([failingStream(), slowOther])) {
        // drain until error
      }
    }).rejects.toThrow('stream failure')

    expect(closedOther).toBe(true)
  })
})
