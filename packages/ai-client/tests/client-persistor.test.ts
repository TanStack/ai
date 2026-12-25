import { describe, expect, it, vi } from 'vitest'
import { ChatPersistor } from '../src/client-persistor'
import { createMockPersistence, createUIMessage } from './test-utils'
import type {
  ChatClientPersistence,
  ChatPersistedState,
  UIMessage,
} from '../src/types'

const CHAT_ID = 'chat-1'

/** Resolve after pending micro- and macro-tasks have drained. */
function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** A promise with externally accessible resolve/reject. */
function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * Build a persistor wired to `adapter` with a spy `applyMessages` callback so
 * tests can assert what (if anything) gets re-applied to the client.
 */
function createPersistor(adapter: ChatClientPersistence, id: string = CHAT_ID) {
  const applyMessages = vi.fn<(messages: Array<UIMessage>) => void>()
  const persistor = new ChatPersistor(adapter, id, applyMessages)
  return { persistor, applyMessages }
}

// --- test setup -----------------------------------------------------------

describe('ChatPersistor', () => {
  describe('readInitial', () => {
    it('returns the stored messages from a synchronous getItem', () => {
      const stored = [createUIMessage('m-1')]
      const adapter = createMockPersistence(stored)
      const { persistor } = createPersistor(adapter)

      expect(persistor.readInitial()).toEqual({ messages: stored })
      expect(adapter.getItem).toHaveBeenCalledWith(CHAT_ID)
    })

    it('round-trips a mixed transcript that includes activity', () => {
      let stored: ChatPersistedState | undefined
      const adapter: ChatClientPersistence = {
        getItem: vi.fn(() => stored),
        setItem: vi.fn((_id, state) => {
          stored = state
        }),
        removeItem: vi.fn(),
      }
      const mixed: Array<UIMessage> = [
        { id: 'u1', role: 'user', parts: [{ type: 'text', content: 'hi' }] },
        {
          id: 'act-1',
          role: 'activity',
          parts: [
            {
              type: 'activity',
              activityType: 'SEARCH',
              content: { query: 'tanstack' },
            },
          ],
        },
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'ok' }],
        },
      ]

      const { persistor } = createPersistor(adapter)
      persistor.notifyMessagesChanged(mixed)

      const { persistor: next } = createPersistor(adapter)
      expect(next.readInitial()).toEqual({ messages: mixed })
    })

    it('returns the promise from an asynchronous getItem', () => {
      const stored = [createUIMessage('m-1')]
      const adapter = createMockPersistence()
      adapter.getItem = vi.fn(() => Promise.resolve({ messages: stored }))
      const { persistor } = createPersistor(adapter)

      expect(persistor.readInitial()).toBeInstanceOf(Promise)
    })

    it('logs a 0.x bare-array record and does not overwrite it until a clear', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const adapter = createMockPersistence()
      adapter.getItem = vi.fn(() => [createUIMessage('old-1')] as never)
      const { persistor } = createPersistor(adapter)

      expect(persistor.readInitial()).toBeUndefined()
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(`threadId "${CHAT_ID}" is in the 0.x format`),
      )

      persistor.notifyMessagesChanged([createUIMessage('new-1')])
      persistor.persistResumeSnapshot(null)
      expect(adapter.setItem).not.toHaveBeenCalled()
      expect(adapter.removeItem).not.toHaveBeenCalled()

      persistor.remove()
      persistor.notifyMessagesChanged([createUIMessage('new-2')])
      expect(adapter.removeItem).toHaveBeenCalledWith(CHAT_ID)
      expect(adapter.setItem).toHaveBeenCalledTimes(1)
      error.mockRestore()
    })

    it('swallows a throwing getItem and returns undefined', () => {
      const adapter = createMockPersistence()
      adapter.getItem = vi.fn(() => {
        throw new Error('storage unavailable')
      })
      const { persistor } = createPersistor(adapter)

      expect(persistor.readInitial()).toBeUndefined()
    })
  })

  describe('hydrateAsync', () => {
    it('applies messages once the promise resolves to a record', async () => {
      const stored = [createUIMessage('persisted-1')]
      const { persistor, applyMessages } = createPersistor(
        createMockPersistence(),
      )

      persistor.hydrateAsync(Promise.resolve({ messages: stored }))
      await flushAsync()

      expect(applyMessages).toHaveBeenCalledWith(stored)
    })

    it('does not apply when the promise resolves to undefined', async () => {
      const { persistor, applyMessages } = createPersistor(
        createMockPersistence(),
      )

      persistor.hydrateAsync(Promise.resolve(undefined))
      await flushAsync()

      expect(applyMessages).not.toHaveBeenCalled()
    })

    it('does nothing for a synchronous (non-promise) value', async () => {
      const { persistor, applyMessages } = createPersistor(
        createMockPersistence(),
      )

      persistor.hydrateAsync({ messages: [createUIMessage('m-1')] })
      await flushAsync()

      expect(applyMessages).not.toHaveBeenCalled()
    })

    it('does not apply if messages changed before hydration resolves', async () => {
      const deferred = createDeferred<ChatPersistedState>()
      const { persistor, applyMessages } = createPersistor(
        createMockPersistence(),
      )

      persistor.hydrateAsync(deferred.promise)
      // A local change lands before the slow getItem resolves.
      persistor.notifyMessagesChanged([createUIMessage('local-1')])
      deferred.resolve({ messages: [createUIMessage('persisted-1')] })
      await flushAsync()

      expect(applyMessages).not.toHaveBeenCalled()
    })

    it('swallows a rejected hydration promise', async () => {
      const { persistor, applyMessages } = createPersistor(
        createMockPersistence(),
      )

      persistor.hydrateAsync(Promise.reject(new Error('read failed')))
      await flushAsync()

      expect(applyMessages).not.toHaveBeenCalled()
    })
  })

  describe('notifyMessagesChanged', () => {
    it('persists the messages on change', () => {
      const adapter = createMockPersistence()
      const { persistor } = createPersistor(adapter)
      const messages = [createUIMessage('m-1')]

      persistor.notifyMessagesChanged(messages)

      expect(adapter.setItem).toHaveBeenCalledWith(CHAT_ID, { messages })
    })

    it('persists a snapshot, not the live array reference', () => {
      const adapter = createMockPersistence()
      const { persistor } = createPersistor(adapter)
      const messages = [createUIMessage('m-1')]

      persistor.notifyMessagesChanged(messages)
      messages.push(createUIMessage('m-2'))

      const persisted = vi.mocked(adapter.setItem).mock.calls[0]?.[1]
      expect(persisted?.messages).toHaveLength(1)
    })

    it('skips exactly one write after beginClear, then resumes', () => {
      const adapter = createMockPersistence()
      const { persistor } = createPersistor(adapter)

      persistor.notifyMessagesChanged([createUIMessage('m-1')])
      persistor.beginClear()
      persistor.notifyMessagesChanged([]) // the clear's empty snapshot — skipped
      persistor.notifyMessagesChanged([createUIMessage('m-2')])

      expect(adapter.setItem).toHaveBeenCalledTimes(2)
    })

    it('swallows a synchronous setItem error', () => {
      const adapter = createMockPersistence()
      adapter.setItem = vi.fn(() => {
        throw new Error('quota exceeded')
      })
      const { persistor } = createPersistor(adapter)

      expect(() =>
        persistor.notifyMessagesChanged([createUIMessage('m-1')]),
      ).not.toThrow()
    })

    it('runs async writes sequentially (FIFO, no overlap)', async () => {
      const first = createDeferred<void>()
      const second = createDeferred<void>()
      const adapter = createMockPersistence()
      adapter.setItem = vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
      const { persistor } = createPersistor(adapter)

      persistor.notifyMessagesChanged([createUIMessage('a')])
      persistor.notifyMessagesChanged([createUIMessage('b')])
      // Second write is queued behind the first and must not have started yet.
      expect(adapter.setItem).toHaveBeenCalledTimes(1)

      first.resolve()
      await flushAsync()

      expect(adapter.setItem).toHaveBeenCalledTimes(2)
      expect(vi.mocked(adapter.setItem).mock.calls[1]?.[1]).toEqual({
        messages: [createUIMessage('b')],
      })
    })

    it('keeps writing after an async write rejects', async () => {
      const adapter = createMockPersistence()
      adapter.setItem = vi
        .fn()
        .mockRejectedValueOnce(new Error('transient'))
        .mockResolvedValue(undefined)
      const { persistor } = createPersistor(adapter)

      persistor.notifyMessagesChanged([createUIMessage('a')])
      persistor.notifyMessagesChanged([createUIMessage('b')])
      await flushAsync()

      expect(adapter.setItem).toHaveBeenCalledTimes(2)
    })
  })

  describe('remove', () => {
    it('removes the persisted conversation', () => {
      const adapter = createMockPersistence()
      const { persistor } = createPersistor(adapter)

      persistor.remove()

      expect(adapter.removeItem).toHaveBeenCalledWith(CHAT_ID)
    })

    it('swallows a synchronous removeItem error', () => {
      const adapter = createMockPersistence()
      adapter.removeItem = vi.fn(() => {
        throw new Error('locked')
      })
      const { persistor } = createPersistor(adapter)

      expect(() => persistor.remove()).not.toThrow()
    })

    it('invalidates a queued write that a removal supersedes', async () => {
      const inFlight = createDeferred<void>()
      const adapter = createMockPersistence()
      adapter.setItem = vi
        .fn()
        .mockReturnValueOnce(inFlight.promise) // write A (in flight)
        .mockResolvedValue(undefined) // write B (would run later)
      const { persistor } = createPersistor(adapter)

      persistor.notifyMessagesChanged([createUIMessage('a')]) // starts, in flight
      persistor.notifyMessagesChanged([createUIMessage('b')]) // queued behind A
      persistor.remove() // bumps generation, queued behind B

      inFlight.resolve()
      await flushAsync()

      // B's generation was superseded by remove(), so only A was written.
      expect(adapter.setItem).toHaveBeenCalledTimes(1)
      expect(adapter.removeItem).toHaveBeenCalledTimes(1)
    })
  })

  describe('streaming throttle and coalescing', () => {
    it('coalesces rapid streaming writes and flushes on timer, flush(), or dispose()', async () => {
      vi.useFakeTimers()
      try {
        const adapter = createMockPersistence()
        const persistor = new ChatPersistor(
          adapter,
          CHAT_ID,
          vi.fn(),
          undefined,
          250,
        )

        persistor.setStreaming(true)
        for (let i = 0; i < 50; i++) {
          persistor.notifyMessagesChanged([createUIMessage(`m-${i}`)])
        }
        expect(adapter.setItem).not.toHaveBeenCalled()

        vi.advanceTimersByTime(250)
        expect(adapter.setItem).toHaveBeenCalledTimes(1)
        expect(vi.mocked(adapter.setItem).mock.calls[0]?.[1]).toEqual({
          messages: [createUIMessage('m-49')],
        })

        persistor.notifyMessagesChanged([createUIMessage('m-50')])
        persistor.flush()
        expect(adapter.setItem).toHaveBeenCalledTimes(2)

        persistor.notifyMessagesChanged([createUIMessage('m-51')])
        persistor.dispose()
        expect(adapter.setItem).toHaveBeenCalledTimes(3)
      } finally {
        vi.useRealTimers()
      }
    })

    it('coalesces multiple pending async writes down to the latest state', async () => {
      const first = createDeferred<void>()
      const adapter = createMockPersistence()
      adapter.setItem = vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValue(undefined)
      const { persistor } = createPersistor(adapter)

      persistor.notifyMessagesChanged([createUIMessage('a')])
      persistor.notifyMessagesChanged([createUIMessage('b')])
      persistor.notifyMessagesChanged([createUIMessage('c')])
      persistor.notifyMessagesChanged([createUIMessage('d')])

      expect(adapter.setItem).toHaveBeenCalledTimes(1)
      first.resolve()
      await flushAsync()

      expect(adapter.setItem).toHaveBeenCalledTimes(2)
      expect(vi.mocked(adapter.setItem).mock.calls[1]?.[1]).toEqual({
        messages: [createUIMessage('d')],
      })
    })

    it('skips redundant persistResumeSnapshot(null) when lastResume is already null', () => {
      const adapter = createMockPersistence()
      const { persistor } = createPersistor(adapter)

      persistor.persistResumeSnapshot(null)
      expect(adapter.setItem).not.toHaveBeenCalled()
      expect(adapter.removeItem).not.toHaveBeenCalled()
    })

    it('cancels pending throttled write on remove()', () => {
      vi.useFakeTimers()
      try {
        const adapter = createMockPersistence()
        const persistor = new ChatPersistor(
          adapter,
          CHAT_ID,
          vi.fn(),
          undefined,
          250,
        )

        persistor.setStreaming(true)
        persistor.notifyMessagesChanged([createUIMessage('a')])
        persistor.remove()
        vi.advanceTimersByTime(500)

        expect(adapter.setItem).not.toHaveBeenCalled()
        expect(adapter.removeItem).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
