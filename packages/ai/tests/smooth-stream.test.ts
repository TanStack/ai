import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryStream, smoothStream, toServerSentEventsResponse } from '../src'
import {
  publishRunDetachedSignal,
  wasRunDetached,
} from '../src/delivery-detach'
import { publishRunDisconnectHandler } from '../src/delivery-disconnect'
import { EventType } from '../src/types'
import type { SmoothStreamOptions } from '../src'
import type { StreamChunk } from '../src/types'

const text = (
  delta: string,
  extra: { messageId?: string; metadata?: Record<string, unknown> } = {},
): StreamChunk => ({
  type: EventType.TEXT_MESSAGE_CONTENT,
  messageId: 'message-1',
  delta,
  ...extra,
})

const toolCall: StreamChunk = {
  type: EventType.TOOL_CALL_START,
  toolCallId: 'call-1',
  toolCallName: 'getWeather',
}

const messageEnd: StreamChunk = {
  type: EventType.TEXT_MESSAGE_END,
  messageId: 'message-1',
}

const runFinished: StreamChunk = {
  type: EventType.RUN_FINISHED,
  threadId: 'thread-1',
  runId: 'run-1',
}

async function* streamOf(...chunks: Array<StreamChunk>) {
  yield* chunks
}

/** Text deltas as plain strings, other events by their type. */
function brief(chunk: StreamChunk): string {
  return chunk.type === 'TEXT_MESSAGE_CONTENT' ? chunk.delta : chunk.type
}

/** Collect without pauses. */
async function smoothed(
  chunks: Array<StreamChunk>,
  options: SmoothStreamOptions = {},
): Promise<Array<StreamChunk>> {
  const result: Array<StreamChunk> = []
  for await (const chunk of smoothStream(streamOf(...chunks), {
    delayMs: 0,
    ...options,
  })) {
    result.push(chunk)
  }
  return result
}

describe('smoothStream', () => {
  describe('chunking', () => {
    it.each<
      [string, SmoothStreamOptions['chunking'], Array<string>, Array<string>]
    >([
      [
        'cuts a large delta into words by default',
        undefined,
        ['Hello  big\nworld and more'],
        ['Hello  ', 'big\n', 'world ', 'and ', 'more'],
      ],
      [
        'joins a word that is spread over deltas',
        'word',
        ['Hel', 'lo wo', 'rld', ' !'],
        ['Hello ', 'world ', '!'],
      ],
      [
        'keeps white space at the start of the text',
        'word',
        ['  - one two'],
        ['  - ', 'one ', 'two'],
      ],
      ['keeps text that is only white space', 'word', [' ', '\n'], [' \n']],
      [
        'cuts into lines',
        'line',
        ['# Title\r\n\r\nSome te', 'xt\n- item', '\n\nend'],
        ['# Title\r\n', '\r\n', 'Some text\n', '- item\n\n', 'end'],
      ],
      [
        'cuts text without spaces with an Intl.Segmenter',
        new Intl.Segmenter('ja', { granularity: 'word' }),
        ['こんにちは世', '界です'],
        ['こんにちは', '世界', 'です'],
      ],
      [
        'keeps an emoji that is spread over deltas in one piece',
        new Intl.Segmenter('en', { granularity: 'grapheme' }),
        ['a👨', '\u200d👩', 'b'],
        ['a', '👨\u200d👩', 'b'],
      ],
    ])('%s', async (_name, chunking, deltas, expected) => {
      const result = await smoothed(
        deltas.map((delta) => text(delta)),
        { chunking },
      )
      expect(result.map(brief)).toEqual(expected)
    })

    it('cuts a very large delta without spaces in linear time', async () => {
      const long = 'a'.repeat(1_000_000)
      const started = performance.now()
      const result = await smoothed([text(long)])
      expect(result.map(brief)).toEqual([long])
      expect(performance.now() - started).toBeLessThan(1_000)
    })
  })

  describe('order and boundaries', () => {
    it('sends the rest of the text before any other event', async () => {
      const result = await smoothed([
        text('Let me che'),
        text('ck'),
        toolCall,
        text('Sunny'),
        messageEnd,
        runFinished,
      ])
      expect(result.map(brief)).toEqual([
        'Let ',
        'me ',
        'check',
        'TOOL_CALL_START',
        'Sunny',
        'TEXT_MESSAGE_END',
        'RUN_FINISHED',
      ])
      expect(result[3]).toBe(toolCall)
    })

    it('does not mix the text of two messages', async () => {
      const result = await smoothed([
        text('One tw', { messageId: 'a' }),
        text('Uno do', { messageId: 'b' }),
        text('o three', { messageId: 'a' }),
      ])
      expect(result).toEqual([
        text('One ', { messageId: 'a' }),
        text('tw', { messageId: 'a' }),
        text('Uno ', { messageId: 'b' }),
        text('do', { messageId: 'b' }),
        text('o ', { messageId: 'a' }),
        text('three', { messageId: 'a' }),
      ])
    })

    it('keeps the metadata of a delta that ends inside a word', async () => {
      const result = await smoothed([
        text('Hel', { metadata: { a: 1, tanstack: { x: 1 } } }),
        text('lo you', { metadata: { b: 2, tanstack: { y: 2 } } }),
      ])
      const metadata = { a: 1, b: 2, tanstack: { x: 1, y: 2 } }
      expect(result).toEqual([
        text('Hello ', { metadata }),
        text('you', { metadata }),
      ])
    })

    it('passes an empty delta through', async () => {
      const empty = text('', { metadata: { a: 1 } })
      expect(await smoothed([empty, messageEnd])).toEqual([empty, messageEnd])
    })

    it('sends the rest of the text before it rethrows an error', async () => {
      async function* failing() {
        yield text('Hello wor')
        throw new Error('provider failed')
      }
      const received: Array<string> = []
      await expect(async () => {
        for await (const chunk of smoothStream(failing(), { delayMs: 0 })) {
          received.push(brief(chunk))
        }
      }).rejects.toThrow('provider failed')
      expect(received).toEqual(['Hello ', 'wor'])
    })
  })

  describe('timing', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    /** Start reading. `received` fills while the fake clock moves. */
    function read(stream: AsyncIterable<StreamChunk>) {
      const received: Array<string> = []
      void (async () => {
        for await (const chunk of stream) received.push(brief(chunk))
      })()
      return received
    }

    it.each([
      [undefined, 10],
      [50, 50],
    ])('with delayMs %s, waits %i ms after a piece', async (delayMs, wait) => {
      const received = read(
        smoothStream(streamOf(text('one two three'), runFinished), { delayMs }),
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(received).toEqual(['one '])
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(received).toEqual(['one '])
      await vi.advanceTimersByTimeAsync(1)
      expect(received).toEqual(['one ', 'two '])
      await vi.advanceTimersByTimeAsync(wait)
      expect(received).toEqual(['one ', 'two ', 'three', 'RUN_FINISHED'])
    })

    it('uses no timer when delayMs is 0', async () => {
      const received = read(
        smoothStream(streamOf(text('one two three')), { delayMs: 0 }),
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(received).toEqual(['one ', 'two ', 'three'])
    })

    it('does not read ahead of the reader', async () => {
      let pulled = 0
      async function* source() {
        for (; pulled < 5; pulled++) yield text('word ')
      }
      const iterator = smoothStream(source())[Symbol.asyncIterator]()
      await iterator.next()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(pulled).toBe(0)
    })

    it('stops at once when the reader leaves during a pause', async () => {
      const closed = vi.fn()
      async function* source() {
        try {
          yield text('one two three')
        } finally {
          closed()
        }
      }
      const iterator = smoothStream(source(), { delayMs: 60_000 })[
        Symbol.asyncIterator
      ]()
      await iterator.next()
      const pending = iterator.next()
      const queued = iterator.next()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)

      const done = { done: true, value: undefined }
      expect(await iterator.return?.()).toEqual(done)
      expect(await pending).toEqual(done)
      expect(await queued).toEqual(done)
      expect(await iterator.next()).toEqual(done)
      expect(closed).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('closes a source that is still waiting for the model', async () => {
      let endPull: (() => void) | undefined
      const source: AsyncIterable<StreamChunk> = {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise((resolve) => {
              endPull = () => resolve({ done: true, value: undefined })
            }),
          async return() {
            endPull?.()
            return { done: true, value: undefined }
          },
        }),
      }
      const iterator = smoothStream(source)[Symbol.asyncIterator]()
      const pending = iterator.next()
      await iterator.return?.()
      expect(await pending).toEqual({ done: true, value: undefined })
    })
  })

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    'rejects delayMs %s',
    (delayMs) => {
      expect(() => smoothStream(streamOf(), { delayMs })).toThrow(
        /Invalid delayMs/,
      )
    },
  )

  describe('durable responses', () => {
    it('tells the run when the viewer disconnects', async () => {
      const source = streamOf(text('one two'), runFinished)
      const disconnected = vi.fn()
      publishRunDisconnectHandler(source, disconnected)

      const response = toServerSentEventsResponse(smoothStream(source), {
        durability: { adapter: memoryStream({ runId: 'smooth-disconnect' }) },
      })
      await response.body?.cancel()
      expect(disconnected).toHaveBeenCalledOnce()
    })

    it('reports that the run was detached', () => {
      const source = streamOf()
      let detached = false
      publishRunDetachedSignal(source, () => detached)
      const stream = smoothStream(source)
      expect(wasRunDetached(stream)).toBe(false)
      detached = true
      expect(wasRunDetached(stream)).toBe(true)
    })
  })
})
