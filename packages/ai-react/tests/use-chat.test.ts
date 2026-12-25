import { EventType, toolDefinition } from '@tanstack/ai'
import { hashSchemaInput } from '@tanstack/ai/client'
import { ChatClient } from '@tanstack/ai-client'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import {
  Activity,
  StrictMode,
  Suspense,
  createElement,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useChat } from '../src/use-chat'
import {
  createInterruptResumeSnapshot,
  createMockConnectionAdapter,
  createTextChunks,
  createToolCallChunks,
  renderUseChat,
} from './test-utils'
import type {
  ChatClientPersistence,
  ConnectConnectionAdapter,
  ConnectionAdapter,
  ResumableConnectConnectionAdapter,
  RunAgentInputContext,
  SubscribeConnectionAdapter,
} from '@tanstack/ai-client'
import type { UIMessage, UseChatOptions } from '../src/types'
import type { ModelMessage, StreamChunk } from '@tanstack/ai'

describe('useChat', () => {
  afterEach(() => {
    vi.doUnmock('react')
    vi.unstubAllGlobals()
  })

  function createDeferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((promiseResolve) => {
      resolve = promiseResolve
    })
    return { promise, resolve }
  }

  describe('interrupt state', () => {
    it('projects one immutable snapshot', async () => {
      const onInterruptStateChange = vi.fn()
      const { result } = renderHook(
        () =>
          useChat({
            threadId: 'thread-1',
            connection: createMockConnectionAdapter(),
            initialResumeSnapshot: createInterruptResumeSnapshot(),
            onInterruptStateChange,
          }),
        { wrapper: StrictMode },
      )

      expect(onInterruptStateChange).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ interrupts: result.current.interrupts }),
        { source: 'hydrate' },
      )
      expect(Object.isFrozen(result.current.interrupts)).toBe(true)
      expect(result.current.interrupts[0]).toMatchObject({
        id: 'staged-interrupt',
        status: 'pending',
      })
      expect(result.current.interrupts[1]).toMatchObject({
        id: 'invalid-interrupt',
        status: 'pending',
      })
      expect(result.current.interruptErrors).toEqual([])
      expect(result.current.resuming).toBe(false)
      expect(result.current.interrupts[0]).toEqual(
        expect.objectContaining({
          resolveInterrupt: expect.any(Function),
          cancel: expect.any(Function),
          clearResolution: expect.any(Function),
        }),
      )

      act(() => result.current.resolveInterrupts(false))
      await waitFor(() => {
        expect(result.current.interruptErrors[0]?.code).toBe(
          'unsupported-bulk-operation',
        )
      })
      expect(onInterruptStateChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          interrupts: result.current.interrupts,
          interruptErrors: result.current.interruptErrors,
        }),
        { source: 'live' },
      )
    })

    it('awaits onResponse when hydration resumes during activation', async () => {
      const response = createDeferred<void>()
      const onResponse = vi.fn(() => response.promise)
      const onConnect = vi.fn()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: createMockConnectionAdapter({
          chunks: createTextChunks('resumed'),
          onConnect,
        }),
        initialResumeSnapshot: createInterruptResumeSnapshot(),
        live: true,
        onResponse,
        onInterruptStateChange: (state, context) => {
          if (context.source !== 'hydrate') return
          for (const interrupt of state.interrupts) {
            if (interrupt.kind === 'unbound') continue
            interrupt.cancel()
          }
        },
      })

      await waitFor(() => {
        expect(onResponse).toHaveBeenCalledOnce()
      })
      expect(onConnect).not.toHaveBeenCalled()

      await act(async () => {
        response.resolve()
        await response.promise
      })

      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledOnce()
        expect(result.current.resuming).toBe(false)
      })
    })

    it('delegates every root interrupt control to ChatClient', async () => {
      const resolve = vi
        .spyOn(ChatClient.prototype, 'resolveInterrupts')
        .mockImplementation(() => {})
      const cancel = vi
        .spyOn(ChatClient.prototype, 'cancelInterrupts')
        .mockImplementation(() => {})
      const retry = vi
        .spyOn(ChatClient.prototype, 'retryInterrupts')
        .mockImplementation(() => {})
      const unsafe = vi
        .spyOn(ChatClient.prototype, 'resumeInterruptsUnsafe')
        .mockResolvedValue(true)
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: createMockConnectionAdapter(),
      })
      const resolver = () => undefined
      const resume = [{ interruptId: 'one', status: 'cancelled' as const }]

      act(() => {
        result.current.resolveInterrupts(resolver)
        result.current.cancelInterrupts()
        result.current.retryInterrupts()
      })
      await expect(result.current.resumeInterruptsUnsafe(resume)).resolves.toBe(
        true,
      )

      expect(resolve).toHaveBeenCalledWith(resolver)
      expect(cancel).toHaveBeenCalledOnce()
      expect(retry).toHaveBeenCalledOnce()
      expect(unsafe).toHaveBeenCalledWith(resume, undefined)
    })
  })

  describe('initialization', () => {
    it('should initialize with default state', () => {
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      expect(result.current.messages).toEqual([])
      expect(result.current.isLoading).toBe(false)
      expect(result.current.error).toBeUndefined()
      expect(result.current.status).toBe('ready')
      expect(result.current.isSubscribed).toBe(false)
      expect(result.current.connectionStatus).toBe('disconnected')
      expect(result.current.sessionGenerating).toBe(false)
    })

    it('should subscribe immediately when live is true', async () => {
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        live: true,
      })

      await waitFor(() => {
        expect(result.current.isSubscribed).toBe(true)
      })
      expect(['connecting', 'connected']).toContain(
        result.current.connectionStatus,
      )
    })

    it('should initialize with provided messages', () => {
      const adapter = createMockConnectionAdapter()
      const initialMessages: Array<UIMessage> = [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Hello' }],
          createdAt: new Date(),
        },
      ]

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        initialMessages,
      })

      expect(result.current.messages).toEqual(initialMessages)
    })

    it('throws on in-place messages.push and accepts setMessages', () => {
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: createMockConnectionAdapter(),
        initialMessages: [
          {
            id: 'msg-1',
            role: 'user',
            parts: [{ type: 'text', content: 'Hello' }],
            createdAt: new Date(),
          },
        ],
      })

      expect(Object.isFrozen(result.current.messages)).toBe(true)
      expect(() => {
        Array.prototype.push.call(result.current.messages, {
          id: 'x',
          role: 'user',
          parts: [{ type: 'text', content: 'nope' }],
          createdAt: new Date(),
        })
      }).toThrow(TypeError)

      act(() => {
        result.current.setMessages([
          ...result.current.messages,
          {
            id: 'ok',
            role: 'user',
            parts: [{ type: 'text', content: 'ok' }],
            createdAt: new Date(),
          },
        ])
      })
      expect(result.current.messages).toHaveLength(2)
    })

    it('should initialize with persisted messages', async () => {
      const adapter = createMockConnectionAdapter()
      const persistedMessages: Array<UIMessage> = [
        {
          id: 'persisted-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Persisted' }],
          createdAt: new Date(),
        },
      ]
      const persistence = {
        getItem: vi.fn(() => ({ messages: persistedMessages })),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }

      const { result } = renderUseChat({
        connection: adapter,
        threadId: 'persisted-chat',
        persistence: persistence,
      })

      await waitFor(() => {
        expect(result.current.messages).toEqual(persistedMessages)
      })
      expect(persistence.getItem).toHaveBeenCalledWith('persisted-chat')
    })

    it('forwards persisted interrupt hydration from a synchronous store', async () => {
      const onInterruptStateChange = vi.fn()
      const persistence = {
        getItem: vi.fn(() => ({
          messages: [],
          resume: createInterruptResumeSnapshot(),
        })),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }

      const { result } = renderHook(
        () =>
          useChat({
            connection: createMockConnectionAdapter(),
            threadId: 'persisted-interrupt-chat',
            persistence,
            onInterruptStateChange,
          }),
        { wrapper: StrictMode },
      )

      await waitFor(() => {
        expect(result.current.interrupts).toHaveLength(2)
      })
      expect(onInterruptStateChange).toHaveBeenCalledOnce()
      expect(onInterruptStateChange).toHaveBeenCalledWith(
        expect.objectContaining({ interrupts: result.current.interrupts }),
        { source: 'hydrate' },
      )
    })

    it('keeps the server message count for the first hydration render', async () => {
      const initialMessages: Array<UIMessage> = [
        {
          id: 'server-message',
          role: 'user',
          parts: [{ type: 'text', content: 'Server message' }],
          createdAt: new Date(),
        },
      ]
      const persistedMessages: Array<UIMessage> = [
        ...initialMessages,
        {
          id: 'persisted-message',
          role: 'assistant',
          parts: [{ type: 'text', content: 'Persisted message' }],
          createdAt: new Date(),
        },
      ]
      const persistence = {
        getItem: vi.fn(() => ({ messages: persistedMessages })),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }
      const renderCounts: Array<number> = []
      const onRecoverableError = vi.fn()
      const container = document.createElement('div')
      container.innerHTML = '<div data-testid="message-count">1</div>'
      document.body.append(container)

      function HydratedChat() {
        const chat = useChat({
          connection: createMockConnectionAdapter(),
          threadId: 'hydrated-message-chat',
          initialMessages,
          persistence,
        })
        renderCounts.push(chat.messages.length)
        return createElement(
          'div',
          { 'data-testid': 'message-count' },
          chat.messages.length,
        )
      }

      const view = render(
        createElement(StrictMode, null, createElement(HydratedChat)),
        { container, hydrate: true, onRecoverableError },
      )

      expect(renderCounts[0]).toBe(1)
      await waitFor(() => {
        expect(view.getByTestId('message-count').textContent).toBe('2')
      })
      expect(persistence.getItem).toHaveBeenCalledOnce()
      expect(onRecoverableError).not.toHaveBeenCalled()
    })

    it('keeps server interrupts empty until persistence hydration starts after commit', async () => {
      const persistence = {
        getItem: vi.fn(() => ({
          messages: [],
          resume: createInterruptResumeSnapshot(),
        })),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }
      const renderCounts: Array<number> = []
      const hydrationCommitStates: Array<boolean> = []
      const onRecoverableError = vi.fn()
      const container = document.createElement('div')
      container.innerHTML = '<div data-testid="interrupt-count">0</div>'
      document.body.append(container)

      function HydratedInterrupts() {
        let committed = false
        useLayoutEffect(() => {
          committed = true
        }, [])
        const chat = useChat({
          connection: createMockConnectionAdapter(),
          threadId: 'hydrated-interrupt-chat',
          persistence,
          onInterruptStateChange: (_state, context) => {
            if (context.source === 'hydrate') {
              hydrationCommitStates.push(committed)
            }
          },
        })
        renderCounts.push(chat.interrupts.length)
        return createElement(
          'div',
          { 'data-testid': 'interrupt-count' },
          chat.interrupts.length,
        )
      }

      const view = render(
        createElement(StrictMode, null, createElement(HydratedInterrupts)),
        { container, hydrate: true, onRecoverableError },
      )

      expect(renderCounts[0]).toBe(0)
      await waitFor(() => {
        expect(view.getByTestId('interrupt-count').textContent).toBe('2')
      })
      expect(hydrationCommitStates).toEqual([true])
      expect(persistence.getItem).toHaveBeenCalledOnce()
      expect(onRecoverableError).not.toHaveBeenCalled()
    })

    it('keeps the initial resume snapshot through hydration before rejoining the stored run', async () => {
      const initialResumeSnapshot = createInterruptResumeSnapshot()
      const persistence = {
        getItem: vi.fn(() => ({
          messages: [],
          resume: {
            schemaVersion: 2,
            resumeState: {
              threadId: 'hydrated-resume-chat',
              runId: 'stored-run',
            },
          },
        })),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }
      const joinRun = vi.fn(async function* (_runId: string) {})
      const connection: ResumableConnectConnectionAdapter = {
        connect: async function* () {},
        joinRun,
      }
      const renderCounts: Array<number> = []
      const onRecoverableError = vi.fn()
      const container = document.createElement('div')
      container.innerHTML = '<div data-testid="interrupt-count">2</div>'
      document.body.append(container)

      function HydratedResume() {
        const chat = useChat({
          connection,
          threadId: 'hydrated-resume-chat',
          initialResumeSnapshot,
          persistence,
        })
        renderCounts.push(chat.interrupts.length)
        return createElement(
          'div',
          { 'data-testid': 'interrupt-count' },
          chat.interrupts.length,
        )
      }

      const view = render(createElement(HydratedResume), {
        container,
        hydrate: true,
        onRecoverableError,
      })

      expect(renderCounts[0]).toBe(2)
      expect(joinRun).not.toHaveBeenCalled()
      await waitFor(() => {
        expect(view.getByTestId('interrupt-count').textContent).toBe('0')
        expect(joinRun).toHaveBeenCalledOnce()
      })
      expect(joinRun).toHaveBeenCalledWith(
        'stored-run',
        expect.anything(),
        expect.objectContaining({ tools: expect.any(Array) }),
      )
      expect(persistence.getItem).toHaveBeenCalledOnce()
      expect(onRecoverableError).not.toHaveBeenCalled()
    })

    it('preserves the persistence adapter receiver for reads, writes, and removal', async () => {
      class ReceiverSensitivePersistence implements ChatClientPersistence {
        calls: Array<string> = []

        getItem(id: string) {
          this.calls.push(`get:${id}`)
          return { messages: [] }
        }

        setItem(id: string) {
          this.calls.push(`set:${id}`)
        }

        removeItem(id: string) {
          this.calls.push(`remove:${id}`)
        }
      }

      const persistence = new ReceiverSensitivePersistence()
      const { result } = renderUseChat({
        connection: createMockConnectionAdapter({
          chunks: createTextChunks('Persisted reply'),
        }),
        threadId: 'receiver-chat',
        persistence,
      })

      await waitFor(() => {
        expect(persistence.calls).toContain('get:receiver-chat')
      })
      await act(async () => {
        await result.current.sendMessage('Persist me')
      })
      await waitFor(() => {
        expect(persistence.calls).toContain('set:receiver-chat')
      })
      const removalsBeforeClear = persistence.calls.filter(
        (call) => call === 'remove:receiver-chat',
      ).length
      act(() => result.current.clear())
      await waitFor(() => {
        const removalsAfterClear = persistence.calls.filter(
          (call) => call === 'remove:receiver-chat',
        ).length
        expect(removalsAfterClear).toBeGreaterThan(removalsBeforeClear)
      })
    })

    it('keeps initial state when a synchronous persistence read throws during hydration', async () => {
      const initialMessages: Array<UIMessage> = [
        {
          id: 'initial-message',
          role: 'user',
          parts: [{ type: 'text', content: 'Initial' }],
          createdAt: new Date(),
        },
      ]
      const persistence = {
        getItem: vi.fn(() => {
          throw new Error('storage unavailable')
        }),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }
      const onInterruptStateChange = vi.fn()
      const onRecoverableError = vi.fn()
      const container = document.createElement('div')
      container.innerHTML = '<div data-testid="message-count">1</div>'
      document.body.append(container)

      function HydratedChat() {
        const chat = useChat({
          connection: createMockConnectionAdapter(),
          threadId: 'throwing-sync-chat',
          initialMessages,
          persistence,
          onInterruptStateChange,
        })
        return createElement(
          'div',
          { 'data-testid': 'message-count' },
          chat.messages.length,
        )
      }

      const view = render(createElement(HydratedChat), {
        container,
        hydrate: true,
        onRecoverableError,
      })

      await waitFor(() => {
        expect(persistence.getItem).toHaveBeenCalledOnce()
      })
      expect(view.getByTestId('message-count').textContent).toBe('1')
      expect(onInterruptStateChange).not.toHaveBeenCalled()
      expect(onRecoverableError).not.toHaveBeenCalled()
    })

    it('keeps initial state when an asynchronous persistence read rejects', async () => {
      const initialMessages: Array<UIMessage> = [
        {
          id: 'initial-message',
          role: 'user',
          parts: [{ type: 'text', content: 'Initial' }],
          createdAt: new Date(),
        },
      ]
      const persistence = {
        getItem: vi.fn(async () => {
          throw new Error('storage unavailable')
        }),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }
      const onInterruptStateChange = vi.fn()
      const { result } = renderUseChat({
        connection: createMockConnectionAdapter(),
        threadId: 'throwing-async-chat',
        initialMessages,
        persistence,
        onInterruptStateChange,
      })

      await waitFor(() => {
        expect(persistence.getItem).toHaveBeenCalledOnce()
      })
      expect(result.current.messages).toEqual(initialMessages)
      expect(onInterruptStateChange).not.toHaveBeenCalled()
    })

    it('applies asynchronous persistence only after attach and commit', async () => {
      const hydration = createDeferred<{
        messages: Array<UIMessage>
        resume: ReturnType<typeof createInterruptResumeSnapshot>
      }>()
      let committed = false
      const readCommitStates: Array<boolean> = []
      const hydrationCommitStates: Array<boolean> = []
      const persistence = {
        getItem: vi.fn(() => {
          readCommitStates.push(committed)
          return hydration.promise
        }),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }

      function useHydratedChat() {
        useLayoutEffect(() => {
          committed = true
        }, [])
        const chat = useChat({
          connection: createMockConnectionAdapter(),
          threadId: 'async-hydration-chat',
          persistence,
          onInterruptStateChange: (_state, context) => {
            if (context.source === 'hydrate') {
              hydrationCommitStates.push(committed)
            }
          },
        })
        return chat.interrupts.length
      }

      const { result } = renderHook(() => useHydratedChat())

      expect(result.current).toBe(0)
      await waitFor(() => {
        expect(persistence.getItem).toHaveBeenCalledOnce()
      })
      expect(readCommitStates).toEqual([true])
      await act(async () => {
        hydration.resolve({
          messages: [],
          resume: createInterruptResumeSnapshot(),
        })
        await hydration.promise
      })
      await waitFor(() => {
        expect(result.current).toBe(2)
      })
      expect(hydrationCommitStates).toEqual([true])
    })

    it('does not publish async hydration from an abandoned render', async () => {
      const hydration = createDeferred<{
        messages: Array<UIMessage>
        resume: ReturnType<typeof createInterruptResumeSnapshot>
      }>()
      const onInterruptStateChange = vi.fn()
      const persistence = {
        getItem: vi.fn(() => hydration.promise),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }
      const suspended = new Promise<never>(() => {})

      function AbandonedChat(): never {
        useChat({
          connection: createMockConnectionAdapter(),
          threadId: 'abandoned-chat',
          persistence,
          onInterruptStateChange,
        })
        throw suspended
      }

      const view = render(
        createElement(
          Suspense,
          { fallback: null },
          createElement(AbandonedChat),
        ),
      )
      view.unmount()

      await act(async () => {
        hydration.resolve({
          messages: [],
          resume: createInterruptResumeSnapshot(),
        })
        await hydration.promise
      })

      expect(persistence.getItem).not.toHaveBeenCalled()
      expect(onInterruptStateChange).not.toHaveBeenCalled()
    })

    it('should preserve persisted empty messages over provided initial messages', async () => {
      const adapter = createMockConnectionAdapter()
      const initialMessages: Array<UIMessage> = [
        {
          id: 'initial-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Initial' }],
          createdAt: new Date(),
        },
      ]
      const persistence = {
        getItem: vi.fn(() => ({ messages: [] })),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }

      const { result } = renderUseChat({
        connection: adapter,
        threadId: 'persisted-empty-chat',
        initialMessages,
        persistence: persistence,
      })

      await waitFor(() => {
        expect(persistence.getItem).toHaveBeenCalledWith('persisted-empty-chat')
        expect(result.current.messages).toEqual([])
      })
    })

    it('should ignore async persisted messages from a previous id', async () => {
      const oldHydration = createDeferred<{ messages: Array<UIMessage> }>()
      const oldMessages: Array<UIMessage> = [
        {
          id: 'old-persisted',
          role: 'user',
          parts: [{ type: 'text', content: 'Old persisted' }],
          createdAt: new Date(),
        },
      ]
      const newMessages: Array<UIMessage> = [
        {
          id: 'new-persisted',
          role: 'user',
          parts: [{ type: 'text', content: 'New persisted' }],
          createdAt: new Date(),
        },
      ]
      const persistence = {
        getItem: vi.fn((id: string) =>
          id === 'old-chat' ? oldHydration.promise : { messages: newMessages },
        ),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      }

      function useChangingChat() {
        const [threadId, setId] = useState('old-chat')
        const chat = useChat({
          connection: createMockConnectionAdapter(),
          threadId,
          persistence: persistence,
        })

        return { ...chat, setId }
      }

      const { result } = renderHook(() => useChangingChat())

      act(() => {
        result.current.setId('new-chat')
      })

      await waitFor(() => {
        expect(result.current.messages).toEqual(newMessages)
      })

      await act(async () => {
        oldHydration.resolve({ messages: oldMessages })
        await oldHydration.promise
      })

      expect(result.current.messages).toEqual(newMessages)
    })

    it('should use provided threadId', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })

      const { result } = renderUseChat({
        connection: adapter,
        threadId: 'custom-id',
      })

      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      // Message IDs are generated independently, not based on client ID
      // Just verify messages exist and have IDs
      const messageId = result.current.messages[0]!.id
      expect(messageId).toBeDefined()
      expect(typeof messageId).toBe('string')
    })

    it('should generate id if not provided', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      // Message IDs should have a generated prefix (not "custom-id-")
      const messageId = result.current.messages[0]!.id
      expect(messageId).toBeTruthy()
      expect(messageId).not.toMatch(/^custom-id-/)
    })

    it('does not call crypto.randomUUID while rendering useChat', () => {
      const randomUUID = vi.fn(() => {
        throw new Error('crypto.randomUUID during render')
      })
      vi.stubGlobal('crypto', { randomUUID })

      expect(() => {
        renderUseChat({
          threadId: 'thread-1',
          connection: createMockConnectionAdapter(),
        })
      }).not.toThrow()

      expect(randomUUID).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })

    it('sends the threadId on the wire', async () => {
      const threadIds: Array<string> = []
      const adapter: ConnectConnectionAdapter = {
        async *connect(_messages, _data, abortSignal, runContext) {
          if (runContext) {
            threadIds.push(runContext.threadId)
          }
          for (const chunk of createTextChunks('Response')) {
            if (abortSignal?.aborted) {
              return
            }
            yield chunk
          }
        },
      }

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })
      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(threadIds).toHaveLength(1)
      })
      expect(threadIds[0]).toBe('thread-1')
    })

    it('should maintain client instance across re-renders', () => {
      const adapter = createMockConnectionAdapter()
      const { result, rerender } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const initialMessages = result.current.messages

      rerender()

      // Client should be the same instance, state should persist
      expect(result.current.messages).toBe(initialMessages)
    })

    it('does not expose delivery-cursor resume/autoResume machinery', () => {
      // Delivery-durability resume is now transparent (the resumable SSE
      // connection adapter reattaches via native Last-EventID). useChat only
      // keeps interrupt (state) resume: `resumeInterruptsUnsafe` + `runId`.
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      expect(result.current).not.toHaveProperty('resume')
      expect(result.current).not.toHaveProperty('resumeState')
      expect(typeof result.current.resumeInterruptsUnsafe).toBe('function')
      expect(result.current.runId).toBeNull()
    })

    it('exposes the run id while a send is in flight and clears it after', async () => {
      // Hold the stream open after RUN_STARTED so the in-flight value can be
      // observed, then release it and check the id is cleared on settle.
      let release: (() => void) | undefined
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const adapter: ConnectConnectionAdapter = {
        async *connect(_messages, _data, _signal, runContext) {
          yield {
            type: EventType.RUN_STARTED,
            runId: runContext?.runId ?? 'r1',
            threadId: runContext?.threadId ?? 't1',
            timestamp: 1,
          }
          await held
          yield {
            type: EventType.RUN_FINISHED,
            runId: runContext?.runId ?? 'r1',
            threadId: runContext?.threadId ?? 't1',
            finishReason: 'stop',
            timestamp: 2,
          }
        },
      }
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const send = result.current.sendMessage('hi')
      await waitFor(() => {
        expect(result.current.runId).toMatch(/^run-/)
      })

      await act(async () => {
        release?.()
        await send
      })
      expect(result.current.runId).toBeNull()
    })

    it('rejoins an in-flight run on mount without aborting it (live off)', async () => {
      // Regression: the mount effect used to call `client.unsubscribe()` when
      // `live` was false, which aborted the delivery resume the constructor had
      // just kicked off — so a reload dropped the rejoin before it delivered a
      // chunk. The rejoined run must stream through to the message list.
      const runChunks: Array<StreamChunk> = [
        {
          type: EventType.RUN_STARTED,
          runId: 'r1',
          threadId: 't1',
          timestamp: 1,
        },
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: 'a1',
          role: 'assistant',
          timestamp: 2,
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'a1',
          delta: 'resumed reply',
          timestamp: 3,
        },
        { type: EventType.TEXT_MESSAGE_END, messageId: 'a1', timestamp: 4 },
        {
          type: EventType.RUN_FINISHED,
          runId: 'r1',
          threadId: 't1',
          finishReason: 'stop',
          timestamp: 5,
        },
      ]
      const joinRun = vi.fn(async function* (_runId: string) {
        for (const chunk of runChunks) yield chunk
      })
      const connection: ResumableConnectConnectionAdapter = {
        connect: async function* () {},
        joinRun,
      }
      // Server-authoritative store: no cached messages, only a resume pointer.
      const persistence: ChatClientPersistence = {
        getItem: () => ({
          messages: [],
          resume: {
            schemaVersion: 2,
            resumeState: { threadId: 't1', runId: 'r1' },
          },
        }),
        setItem: () => {},
        removeItem: () => {},
      }

      const { result } = renderUseChat({
        connection,
        threadId: 't1',
        persistence,
      })

      await waitFor(() => {
        const assistant = result.current.messages.find(
          (m) => m.role === 'assistant',
        )
        const text = assistant?.parts.find((p) => p.type === 'text')
        expect(text && 'content' in text && text.content).toBe('resumed reply')
      })
    })

    it('rejoins under StrictMode remount without aborting the constructor rejoin', async () => {
      // Soft-dispose cleanup must not call stop() — Strict Mode remount reuses
      // the same client one tick later, and stop() would abort rejoin + wipe
      // the resume pointer before the first chunk.
      let releaseFirstChunk!: () => void
      const firstChunkGate = new Promise<void>((resolve) => {
        releaseFirstChunk = resolve
      })
      const joinRun = vi.fn(async function* (_runId: string) {
        await firstChunkGate
        const chunks: Array<StreamChunk> = [
          {
            type: EventType.RUN_STARTED,
            runId: 'r1',
            threadId: 't1',
            timestamp: 1,
          },
          {
            type: EventType.TEXT_MESSAGE_START,
            messageId: 'a1',
            role: 'assistant',
            timestamp: 2,
          },
          {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'a1',
            delta: 'strict-ok',
            timestamp: 3,
          },
          { type: EventType.TEXT_MESSAGE_END, messageId: 'a1', timestamp: 4 },
          {
            type: EventType.RUN_FINISHED,
            runId: 'r1',
            threadId: 't1',
            finishReason: 'stop',
            timestamp: 5,
          },
        ]
        for (const chunk of chunks) yield chunk
      })
      const connection: ResumableConnectConnectionAdapter = {
        connect: async function* () {},
        joinRun,
      }
      const persistence: ChatClientPersistence = {
        getItem: () => ({
          messages: [],
          resume: {
            schemaVersion: 2,
            resumeState: { threadId: 't1', runId: 'r1' },
          },
        }),
        setItem: () => {},
        removeItem: () => {},
      }

      const { result } = renderHook(
        () =>
          useChat({
            connection,
            threadId: 't1',
            persistence,
          }),
        { wrapper: StrictMode },
      )

      // Let Strict Mode mount → cleanup → remount complete before chunks flow.
      await act(async () => {
        await Promise.resolve()
        releaseFirstChunk()
      })

      await waitFor(() => {
        const assistant = result.current.messages.find(
          (m) => m.role === 'assistant',
        )
        const text = assistant?.parts.find((p) => p.type === 'text')
        expect(text && 'content' in text && text.content).toBe('strict-ok')
      })
      // Strict Mode may construct more than one client in dev; what matters is
      // rejoin completed (content above) and was not aborted before attach.
      expect(joinRun).toHaveBeenCalled()
      expect(joinRun).toHaveBeenCalledWith(
        'r1',
        expect.anything(),
        expect.objectContaining({ tools: expect.any(Array) }),
      )
    })
  })

  describe('state synchronization', () => {
    it('should update messages via onMessagesChange callback', async () => {
      const chunks = createTextChunks('Hello, world!')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThanOrEqual(2)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage).toBeDefined()
      if (userMessage) {
        expect(userMessage.parts[0]).toEqual({
          type: 'text',
          content: 'Hello',
        })
      }
    })

    it('should update loading state via onLoadingChange callback', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({
        chunks,
        chunkDelay: 50,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      expect(result.current.isLoading).toBe(false)

      const sendPromise = result.current.sendMessage('Test')

      // Should be loading during send
      await waitFor(() => {
        expect(result.current.isLoading).toBe(true)
      })

      await sendPromise

      // Should not be loading after completion
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })
    })

    it('should update error state via onErrorChange callback', async () => {
      const error = new Error('Connection failed')
      const adapter = createMockConnectionAdapter({
        shouldError: true,
        error,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(result.current.error).toBeDefined()
      })

      expect(result.current.error?.message).toBe('Connection failed')
    })

    it('should persist state across re-renders', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result, rerender } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const messageCount = result.current.messages.length

      rerender()

      // State should persist after re-render
      expect(result.current.messages.length).toBe(messageCount)
    })
  })

  describe('sendMessage', () => {
    it('should send a message and append it', async () => {
      const chunks = createTextChunks('Hello, world!')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage).toBeDefined()
      if (userMessage) {
        expect(userMessage.parts[0]).toEqual({
          type: 'text',
          content: 'Hello',
        })
      }
    })

    it('should merge sendMessage options.body into the request', async () => {
      const chunks = createTextChunks('Response')
      let capturedData: Record<string, unknown> | undefined
      const adapter = createMockConnectionAdapter({
        chunks,
        onConnect: (_messages, data) => {
          capturedData = data
        },
      })

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        forwardedProps: { provider: 'openai' },
      })

      await result.current.sendMessage('Test', {
        whenBusy: 'queue',
        body: { provider: 'anthropic', attachmentIds: ['a1', 'a2'] },
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      expect(capturedData?.['provider']).toBe('anthropic')
      expect(capturedData?.['attachmentIds']).toEqual(['a1', 'a2'])
      expect(capturedData?.['whenBusy']).toBeUndefined()
    })

    it('should create assistant message from stream chunks', async () => {
      const chunks = createTextChunks('Hello, world!')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')

      // The chunks stream in over several ticks. Wait for the full text, not
      // for the first chunk, or a slow runner sees 'Hello, ' here.
      await waitFor(() => {
        const assistantMessage = result.current.messages.find(
          (m) => m.role === 'assistant',
        )
        const textPart = assistantMessage?.parts.find((p) => p.type === 'text')
        expect(textPart?.type === 'text' ? textPart.content : undefined).toBe(
          'Hello, world!',
        )
      })
    })

    it('should not send empty messages', async () => {
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('')
      await result.current.sendMessage('   ')

      expect(result.current.messages.length).toBe(0)
    })

    it('should queue a message sent while loading and send it after', async () => {
      const adapter = createMockConnectionAdapter({
        chunks: createTextChunks('Response'),
        chunkDelay: 100,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const promise1 = result.current.sendMessage('First')
      const promise2 = result.current.sendMessage('Second')

      await Promise.all([promise1, promise2])

      // The second send is queued (default `whenBusy: 'queue'`) while the
      // first stream is in flight, then auto-drains once it settles — both
      // end up sent, in order.
      const userMessages = result.current.messages.filter(
        (m) => m.role === 'user',
      )
      expect(userMessages.map((m) => m.parts[0])).toEqual([
        { type: 'text', content: 'First' },
        { type: 'text', content: 'Second' },
      ])
    })

    it('should handle errors during sendMessage', async () => {
      const error = new Error('Network error')
      const adapter = createMockConnectionAdapter({
        shouldError: true,
        error,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(result.current.error).toBeDefined()
      })

      expect(result.current.error?.message).toBe('Network error')
      expect(result.current.isLoading).toBe(false)
    })
  })

  describe('append', () => {
    it('should append a UIMessage', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const message: UIMessage = {
        id: 'user-1',
        role: 'user',
        parts: [{ type: 'text', content: 'Hello' }],
        createdAt: new Date(),
      }

      await result.current.append(message)

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      expect(result.current.messages[0]!.id).toBe('user-1')
    })

    it('should convert and append a ModelMessage', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const modelMessage: ModelMessage = {
        role: 'user',
        content: 'Hello from model',
      }

      await result.current.append(modelMessage)

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      expect(result.current.messages[0]!.role).toBe('user')
      expect(result.current.messages[0]!.parts[0]).toEqual({
        type: 'text',
        content: 'Hello from model',
      })
    })

    it('should handle errors during append', async () => {
      const error = new Error('Append failed')
      const adapter = createMockConnectionAdapter({
        shouldError: true,
        error,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const message: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [{ type: 'text', content: 'Hello' }],
        createdAt: new Date(),
      }

      await result.current.append(message)

      await waitFor(() => {
        expect(result.current.error).toBeDefined()
      })

      expect(result.current.error?.message).toBe('Append failed')
    })
  })

  describe('reload', () => {
    it('should reload the last assistant message', async () => {
      const chunks1 = createTextChunks('First response')
      const chunks2 = createTextChunks('Second response')
      let callCount = 0

      const adapter = createMockConnectionAdapter({
        chunks: chunks1,
        onConnect: () => {
          callCount++
          // Return different chunks on second call
          if (callCount === 2) {
            return chunks2
          }
          return undefined
        },
      })

      // Create a new adapter for the second call
      const adapter2 = createMockConnectionAdapter({ chunks: chunks2 })
      const { result, rerender } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')

      await waitFor(() => {
        const assistantMessage = result.current.messages.find(
          (m) => m.role === 'assistant',
        )
        expect(assistantMessage).toBeDefined()
      })

      // Reload with new adapter
      rerender({ threadId: 'thread-1', connection: adapter2 })
      await result.current.reload()

      await waitFor(() => {
        const assistantMessage = result.current.messages.find(
          (m) => m.role === 'assistant',
        )
        expect(assistantMessage).toBeDefined()
      })

      // Should have reloaded (though content might be same if adapter doesn't change)
      const messagesAfterReload = result.current.messages
      expect(messagesAfterReload.length).toBeGreaterThan(0)
    })

    it('should maintain conversation history after reload', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('First')
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThanOrEqual(2)
      })

      const messageCountBeforeReload = result.current.messages.length

      await result.current.reload()

      await waitFor(() => {
        // Should still have the same number of messages (user + assistant)
        expect(result.current.messages.length).toBeGreaterThanOrEqual(2)
      })

      // History should be maintained
      expect(result.current.messages.length).toBeGreaterThanOrEqual(
        messageCountBeforeReload,
      )
    })

    it('should handle errors during reload', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThanOrEqual(2)
      })

      // Note: We can't easily change the adapter after creation,
      // so this test verifies error handling in general
      // The actual error would come from the connection adapter
      expect(result.current.reload).toBeDefined()
    })
  })

  describe('stop', () => {
    it('should stop current generation', async () => {
      const chunks = createTextChunks('Long response that will be stopped')
      const adapter = createMockConnectionAdapter({
        chunks,
        chunkDelay: 50,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const sendPromise = result.current.sendMessage('Test')

      // Wait for loading to start
      await waitFor(() => {
        expect(result.current.isLoading).toBe(true)
      })

      // Stop the generation
      result.current.stop()

      await sendPromise

      // Should eventually stop loading
      await waitFor(
        () => {
          expect(result.current.isLoading).toBe(false)
          expect(result.current.status).toBe('ready')
        },
        { timeout: 1000 },
      )
    })

    it('should be safe to call multiple times', () => {
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      // Should not throw
      result.current.stop()
      result.current.stop()
      result.current.stop()

      expect(result.current.isLoading).toBe(false)
      expect(result.current.status).toBe('ready')
    })

    it('should clear loading state when stopped', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({
        chunks,
        chunkDelay: 50,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const sendPromise = result.current.sendMessage('Test')

      await waitFor(() => {
        expect(result.current.isLoading).toBe(true)
      })

      result.current.stop()

      await waitFor(
        () => {
          expect(result.current.isLoading).toBe(false)
          expect(result.current.status).toBe('ready')
        },
        { timeout: 1000 },
      )

      await sendPromise.catch(() => {
        // Ignore errors from stopped request
      })
    })
  })

  describe('status', () => {
    it('should transition through states during generation', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({
        chunks,
        chunkDelay: 50,
      })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const sendPromise = result.current.sendMessage('Test')

      // Should leave ready state
      await waitFor(() => {
        expect(result.current.status).not.toBe('ready')
      })

      // Should be submitted or streaming
      expect(['submitted', 'streaming']).toContain(result.current.status)

      // Should eventually match streaming
      await waitFor(() => {
        expect(result.current.status).toBe('streaming')
      })

      await sendPromise

      // Should return to ready
      await waitFor(() => {
        expect(result.current.status).toBe('ready')
      })
    })
  })

  describe('clear', () => {
    it('should clear all messages', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      result.current.clear()

      await waitFor(() => {
        expect(result.current.messages).toEqual([])
      })
    })

    it('should reset to initial state', async () => {
      const initialMessages: Array<UIMessage> = [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Initial' }],
          createdAt: new Date(),
        },
      ]

      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        initialMessages,
      })

      await result.current.sendMessage('Hello')
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(
          initialMessages.length,
        )
      })

      result.current.clear()

      // Should clear all messages, not reset to initial
      await waitFor(() => {
        expect(result.current.messages).toEqual([])
      })
    })

    it('should maintain client instance after clear', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      result.current.clear()

      // Should still be able to send messages
      await result.current.sendMessage('New message')
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })
    })
  })

  describe('setMessages', () => {
    it('should manually set messages', async () => {
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      const newMessages: Array<UIMessage> = [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Manual' }],
          createdAt: new Date(),
        },
      ]

      result.current.setMessages(newMessages)

      await waitFor(() => {
        expect(result.current.messages).toEqual(newMessages)
      })
    })

    it('should update state immediately', async () => {
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      expect(result.current.messages).toEqual([])

      const newMessages: Array<UIMessage> = [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Immediate' }],
          createdAt: new Date(),
        },
      ]

      result.current.setMessages(newMessages)

      // Wait for state to update
      await waitFor(() => {
        expect(result.current.messages).toEqual(newMessages)
      })
    })

    it('should replace all existing messages', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const originalCount = result.current.messages.length

      const newMessages: Array<UIMessage> = [
        {
          id: 'msg-new',
          role: 'user',
          parts: [{ type: 'text', content: 'Replaced' }],
          createdAt: new Date(),
        },
      ]

      result.current.setMessages(newMessages)

      await waitFor(() => {
        expect(result.current.messages).toEqual(newMessages)
        expect(result.current.messages.length).toBe(1)
        expect(result.current.messages.length).not.toBe(originalCount)
      })
    })
  })

  describe('callbacks', () => {
    it('should call onChunk callback when chunks are received', async () => {
      const chunks = createTextChunks('Hello')
      const adapter = createMockConnectionAdapter({ chunks })
      const onChunk = vi.fn()

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        onChunk,
      })

      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(onChunk).toHaveBeenCalled()
      })

      // Should have been called for each chunk
      expect(onChunk.mock.calls.length).toBeGreaterThan(0)
    })

    it('should call onFinish callback when response finishes', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const onFinish = vi.fn()

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        onFinish,
      })

      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(onFinish).toHaveBeenCalled()
      })

      const finishedMessage = onFinish.mock.calls[0]![0]
      expect(finishedMessage).toBeDefined()
      expect(finishedMessage.role).toBe('assistant')
    })

    it('should call onError callback when error occurs', async () => {
      const error = new Error('Test error')
      const adapter = createMockConnectionAdapter({
        shouldError: true,
        error,
      })
      const onError = vi.fn()

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        onError,
      })

      await result.current.sendMessage('Test')

      await waitFor(() => {
        expect(onError).toHaveBeenCalled()
      })

      expect(onError.mock.calls[0]![0].message).toBe('Test error')
    })

    it('should call onResponse callback when response is received', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const onResponse = vi.fn()

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        onResponse,
      })

      await result.current.sendMessage('Test')

      // onResponse may or may not be called depending on adapter implementation
      // This test verifies the callback is passed through
      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })
    })

    it('should use the latest onChunk after the parent rerenders with a new callback', async () => {
      const first = vi.fn()
      const second = vi.fn()
      const adapter = createMockConnectionAdapter({
        chunks: createTextChunks('Hello'),
      })

      const { result, rerender } = renderHook(
        (opts: UseChatOptions) => useChat(opts),
        {
          initialProps: {
            threadId: 'thread-1',
            connection: adapter,
            onChunk: first,
          },
        },
      )

      // Swap in a new callback before the next sendMessage
      rerender({ threadId: 'thread-1', connection: adapter, onChunk: second })

      await result.current.sendMessage('Test')

      // Only the newer callback should have seen this stream
      await waitFor(() => {
        expect(second).toHaveBeenCalled()
      })
      expect(first).not.toHaveBeenCalled()
    })

    it('should ignore user callbacks from an old client after id changes', async () => {
      const releaseOldStream = createDeferred<void>()
      const oldOnChunk = vi.fn()
      const newOnChunk = vi.fn()
      const adapter = {
        async *connect() {
          await releaseOldStream.promise
          yield* createTextChunks('stale old client')
        },
      }

      const { result, rerender } = renderHook(
        (opts: UseChatOptions) => useChat(opts),
        {
          initialProps: {
            connection: adapter,
            threadId: 'old-client',
            onChunk: oldOnChunk,
          },
        },
      )

      const sendPromise = result.current.sendMessage('Test')
      await waitFor(() => {
        expect(result.current.isLoading).toBe(true)
      })

      rerender({
        connection: adapter,
        threadId: 'new-client',
        onChunk: newOnChunk,
      })

      releaseOldStream.resolve()
      await sendPromise

      expect(oldOnChunk).not.toHaveBeenCalled()
      expect(newOnChunk).not.toHaveBeenCalled()
    })

    it('should keep callbacks live across StrictMode effect replay for the same client', async () => {
      const onChunk = vi.fn()
      const adapter = createMockConnectionAdapter({
        chunks: createTextChunks('strict response'),
      })

      const { result } = renderHook(
        () =>
          useChat({
            threadId: 'thread-1',
            connection: adapter,
            onChunk,
          }),
        { wrapper: StrictMode },
      )

      await act(async () => {
        await result.current.sendMessage('Test')
      })

      expect(onChunk).toHaveBeenCalledWith(
        expect.objectContaining({ type: EventType.TEXT_MESSAGE_CONTENT }),
      )
    })
  })

  describe('edge cases and error handling', () => {
    describe('options changes', () => {
      it('should maintain client instance when options change', () => {
        const adapter1 = createMockConnectionAdapter()
        const { result, rerender } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter1,
        })

        const initialMessages = result.current.messages

        const adapter2 = createMockConnectionAdapter()
        rerender({ threadId: 'thread-1', connection: adapter2 })

        // Client instance should persist (current implementation doesn't update)
        // This documents current behavior - options changes don't update client
        expect(result.current.messages).toBe(initialMessages)
      })

      it('should handle forwardedProps changes', () => {
        const adapter = createMockConnectionAdapter()
        const { result, rerender } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
          forwardedProps: { userId: '123' },
        })

        rerender({
          threadId: 'thread-1',
          connection: adapter,
          forwardedProps: { userId: '456' },
        })

        // Should not throw
        expect(result.current).toBeDefined()
      })

      it('should handle callback changes', () => {
        const adapter = createMockConnectionAdapter()
        const onChunk1 = vi.fn()
        const { result, rerender } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
          onChunk: onChunk1,
        })

        const onChunk2 = vi.fn()
        rerender({
          threadId: 'thread-1',
          connection: adapter,
          onChunk: onChunk2,
        })

        // Should not throw
        expect(result.current).toBeDefined()
      })
    })

    describe('client recreation', () => {
      it('should not pass previous id messages to a new client id without persisted messages', async () => {
        const connectSpy = vi.fn()
        const chunks = createTextChunks('Reply')
        const adapter = createMockConnectionAdapter({
          chunks,
          onConnect: connectSpy,
        })

        // Control id via state so setMessages and setId are both React
        // state updates that get batched into a single render.
        const { result } = renderHook(() => {
          const [threadId, setId] = useState('client-A')
          const chat = useChat({ connection: adapter, threadId })
          return { ...chat, switchId: setId }
        })

        const messages: Array<UIMessage> = [
          {
            id: 'msg-1',
            role: 'user',
            parts: [{ type: 'text', content: 'Hello' }],
            createdAt: new Date(),
          },
          {
            id: 'msg-2',
            role: 'assistant',
            parts: [{ type: 'text', content: 'Hi there!' }],
            createdAt: new Date(),
          },
        ]

        // Batch: set messages AND change id in one render cycle.
        // With the useEffect ref pattern, the new ChatClient is created
        // with stale (empty) initialMessages because messagesRef hasn't
        // been updated yet.
        act(() => {
          result.current.setMessages(messages)
          result.current.switchId('client-B')
        })

        await act(async () => {
          await result.current.sendMessage('Follow-up')
        })

        await waitFor(() => {
          expect(connectSpy).toHaveBeenCalled()
        })

        const sentMessages = connectSpy.mock.calls[0]![0] as Array<
          ModelMessage | UIMessage
        >
        const sentText = sentMessages
          .flatMap((message) => ('parts' in message ? message.parts : []))
          .filter((part) => part.type === 'text')
          .map((part) => part.content)
          .join('')

        expect(sentText).toContain('Follow-up')
        expect(sentText).not.toContain('Hello')
        expect(result.current.messages).not.toEqual(messages)
      })

      it('should return new client messages during the id change render', () => {
        const adapter = createMockConnectionAdapter()
        const oldMessages: Array<UIMessage> = [
          {
            id: 'old-message',
            role: 'user',
            parts: [{ type: 'text', content: 'Old client message' }],
            createdAt: new Date(),
          },
        ]

        const { result } = renderHook(() => {
          const [threadId, setId] = useState('client-A')
          const chat = useChat({ connection: adapter, threadId })
          return { ...chat, switchId: setId }
        })

        act(() => {
          result.current.setMessages(oldMessages)
        })

        expect(result.current.messages).toEqual(oldMessages)

        act(() => {
          result.current.switchId('client-B')
        })

        expect(result.current.messages).toEqual([])
      })
    })

    describe('unmount behavior', () => {
      it('should not update state after unmount', async () => {
        const chunks = createTextChunks('Response')
        const adapter = createMockConnectionAdapter({
          chunks,
          chunkDelay: 100,
        })
        const { result, unmount } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        const sendPromise = result.current.sendMessage('Test')

        // Unmount before completion
        unmount()

        await sendPromise.catch(() => {
          // Ignore errors
        })

        // State updates after unmount should be ignored (React handles this)
        // This test documents the expected behavior
        expect(result.current).toBeDefined()
      })

      it('should stop loading on unmount if active', async () => {
        const chunks = createTextChunks('Response')
        const adapter = createMockConnectionAdapter({
          chunks,
          chunkDelay: 100,
        })
        const { result, unmount } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        result.current.sendMessage('Test')

        await waitFor(() => {
          expect(result.current.isLoading).toBe(true)
        })

        unmount()

        // After unmount, React will clean up
        // The actual cleanup is handled by React's lifecycle
        expect(result.current.isLoading).toBe(true) // Still true in test, but component is unmounted
      })
    })

    describe('concurrent operations', () => {
      it('should queue and then deliver multiple sendMessage calls in order', async () => {
        const adapter = createMockConnectionAdapter({
          chunks: createTextChunks('Response'),
          chunkDelay: 50,
        })
        const { result } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        const promise1 = result.current.sendMessage('First')
        const promise2 = result.current.sendMessage('Second')

        await Promise.all([promise1, promise2])

        // The second call is queued while the first stream is in flight,
        // then auto-sent once it settles — both land, in order.
        const userMessages = result.current.messages.filter(
          (m) => m.role === 'user',
        )
        expect(userMessages.map((m) => m.parts[0])).toEqual([
          { type: 'text', content: 'First' },
          { type: 'text', content: 'Second' },
        ])
      })

      it('should handle stop during sendMessage', async () => {
        const chunks = createTextChunks('Long response')
        const adapter = createMockConnectionAdapter({
          chunks,
          chunkDelay: 50,
        })
        const { result } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        const sendPromise = result.current.sendMessage('Test')

        await waitFor(() => {
          expect(result.current.isLoading).toBe(true)
        })

        result.current.stop()

        await waitFor(
          () => {
            expect(result.current.isLoading).toBe(false)
          },
          { timeout: 1000 },
        )

        await sendPromise.catch(() => {
          // Ignore errors from stopped request
        })
      })

      it('should handle reload during active stream', async () => {
        const chunks = createTextChunks('Response')
        const adapter = createMockConnectionAdapter({
          chunks,
          chunkDelay: 50,
        })
        const { result } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        const sendPromise = result.current.sendMessage('Test')

        await waitFor(() => {
          expect(result.current.isLoading).toBe(true)
        })

        // Try to reload while sending
        const reloadPromise = result.current.reload()

        await Promise.allSettled([sendPromise, reloadPromise])

        // Should eventually complete
        await waitFor(() => {
          expect(result.current.isLoading).toBe(false)
        })
      })
    })

    describe('error scenarios', () => {
      it('should handle network errors', async () => {
        const error = new Error('Network request failed')
        const adapter = createMockConnectionAdapter({
          shouldError: true,
          error,
        })
        const { result } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        await result.current.sendMessage('Test')

        await waitFor(() => {
          expect(result.current.error).toBeDefined()
        })

        expect(result.current.error?.message).toBe('Network request failed')
        expect(result.current.isLoading).toBe(false)
      })

      it('should handle stream errors', async () => {
        const error = new Error('Stream error')
        const adapter = createMockConnectionAdapter({
          shouldError: true,
          error,
        })
        const { result } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        await result.current.sendMessage('Test')

        await waitFor(() => {
          expect(result.current.error).toBeDefined()
        })

        expect(result.current.error?.message).toBe('Stream error')
      })

      it('should clear error on successful operation', async () => {
        const errorAdapter = createMockConnectionAdapter({
          shouldError: true,
          error: new Error('Initial error'),
        })
        const { result, rerender } = renderUseChat({
          threadId: 'thread-1',
          connection: errorAdapter,
        })

        await result.current.sendMessage('Test')

        await waitFor(() => {
          expect(result.current.error).toBeDefined()
        })

        // Switch to working adapter
        const workingAdapter = createMockConnectionAdapter({
          chunks: createTextChunks('Success'),
        })
        rerender({ threadId: 'thread-1', connection: workingAdapter })

        await result.current.sendMessage('Test')

        await waitFor(() => {
          // Error should be cleared on success
          expect(result.current.messages.length).toBeGreaterThan(0)
        })
      })

      // NOTE: A previous "should handle tool execution errors" test was deleted
      // because it passed `onToolCall` as a useChat option. `onToolCall` is NOT
      // part of the public `UseChatOptions` / `ChatClientOptions` surface — it
      // is installed internally on the StreamProcessor by ChatClient (see
      // packages/ai-client/src/chat-client.ts) and routes through
      // the `tools` array (`AnyClientTool.execute`). The same is true of the
      // deleted "should handle addToolResult" test below. Tool-execution error
      // behavior is exercised in ai-client's own tests against the real
      // public surface (`tools: [...]`).
    })

    describe('multiple hook instances', () => {
      it('should maintain independent state per instance', async () => {
        const adapter1 = createMockConnectionAdapter({
          chunks: createTextChunks('Response 1'),
        })
        const adapter2 = createMockConnectionAdapter({
          chunks: createTextChunks('Response 2'),
        })

        const { result: result1 } = renderUseChat({
          connection: adapter1,
          threadId: 'chat-1',
        })
        const { result: result2 } = renderUseChat({
          connection: adapter2,
          threadId: 'chat-2',
        })

        await result1.current.sendMessage('Hello 1')
        await result2.current.sendMessage('Hello 2')

        await waitFor(() => {
          expect(result1.current.messages.length).toBeGreaterThan(0)
          expect(result2.current.messages.length).toBeGreaterThan(0)
        })

        // Each instance should have its own messages
        expect(result1.current.messages.length).toBe(
          result2.current.messages.length,
        )
        expect(result1.current.messages[0]!.parts[0]).not.toEqual(
          result2.current.messages[0]!.parts[0],
        )
      })

      it('should handle different IDs correctly', () => {
        const adapter = createMockConnectionAdapter()
        const { result: result1 } = renderUseChat({
          connection: adapter,
          threadId: 'chat-1',
        })
        const { result: result2 } = renderUseChat({
          connection: adapter,
          threadId: 'chat-2',
        })

        // Should not interfere with each other
        expect(result1.current.messages).toEqual([])
        expect(result2.current.messages).toEqual([])
      })

      it('should not have cross-contamination', async () => {
        const adapter1 = createMockConnectionAdapter({
          chunks: createTextChunks('One'),
        })
        const adapter2 = createMockConnectionAdapter({
          chunks: createTextChunks('Two'),
        })

        const { result: result1 } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter1,
        })
        const { result: result2 } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter2,
        })

        await result1.current.sendMessage('Message 1')
        await waitFor(() => {
          expect(result1.current.messages.length).toBeGreaterThan(0)
        })

        // Second instance should still be empty
        expect(result2.current.messages.length).toBe(0)

        await result2.current.sendMessage('Message 2')
        await waitFor(() => {
          expect(result2.current.messages.length).toBeGreaterThan(0)
        })

        // Both should have messages, but different ones
        expect(result1.current.messages.length).toBeGreaterThan(0)
        expect(result2.current.messages.length).toBeGreaterThan(0)
        expect(result1.current.messages[0]!.parts[0]).not.toEqual(
          result2.current.messages[0]!.parts[0],
        )
      })
    })

    describe('tool operations', () => {
      it('should handle addToolResult', async () => {
        const toolCalls = createToolCallChunks([
          { id: 'tool-1', name: 'testTool', arguments: '{"param": "value"}' },
        ])
        const adapter = createMockConnectionAdapter({ chunks: toolCalls })
        // `onToolCall` is intentionally NOT passed here: it is not part of the
        // public `UseChatOptions` surface (it's wired internally by ChatClient
        // through the `tools` array). The previous version of this test set it
        // via `as any` and then never exercised its result — `addToolResult`
        // itself is the public API under test.
        const { result } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        await result.current.sendMessage('Test')

        await waitFor(() => {
          const assistantMessage = result.current.messages.find(
            (m) => m.role === 'assistant',
          )
          expect(assistantMessage).toBeDefined()
        })

        // Find tool call
        const assistantMessage = result.current.messages.find(
          (m) => m.role === 'assistant',
        )
        const toolCallPart = assistantMessage?.parts.find(
          (p) => p.type === 'tool-call',
        )

        if (toolCallPart && toolCallPart.type === 'tool-call') {
          await result.current.addToolResult({
            toolCallId: toolCallPart.id,
            tool: toolCallPart.name,
            output: { result: 'manual' },
          })

          // Should update the tool call
          await waitFor(() => {
            const updatedMessage = result.current.messages.find(
              (m) => m.role === 'assistant',
            )
            const updatedToolCall = updatedMessage?.parts.find(
              (p) => p.type === 'tool-call' && p.id === toolCallPart.id,
            )
            expect(updatedToolCall).toBeDefined()
          })
        }
      })
    })
  })

  describe('multimodal sendMessage', () => {
    it('should send a multimodal message with image URL', async () => {
      const chunks = createTextChunks('I see a cat in the image')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'What is in this image?' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/cat.jpg' },
          },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage).toBeDefined()
      expect(userMessage?.parts.length).toBe(2)
      expect(userMessage?.parts[0]).toEqual({
        type: 'text',
        content: 'What is in this image?',
      })
      expect(userMessage?.parts[1]).toEqual({
        type: 'image',
        source: { type: 'url', value: 'https://example.com/cat.jpg' },
      })
    })

    it('should send a multimodal message with image data and required mimeType', async () => {
      const chunks = createTextChunks('I see a cat in the image')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'What is in this image?' },
          {
            type: 'image',
            source: {
              type: 'data',
              value: 'base64ImageData',
              mimeType: 'image/png',
            },
          },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts[1]).toEqual({
        type: 'image',
        source: {
          type: 'data',
          value: 'base64ImageData',
          mimeType: 'image/png',
        },
      })
    })

    it('should send a multimodal message with audio data and required mimeType', async () => {
      const chunks = createTextChunks('The audio says hello')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'Transcribe this audio' },
          {
            type: 'audio',
            source: {
              type: 'data',
              value: 'base64AudioData',
              mimeType: 'audio/mp3',
            },
          },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts[1]).toEqual({
        type: 'audio',
        source: {
          type: 'data',
          value: 'base64AudioData',
          mimeType: 'audio/mp3',
        },
      })
    })

    it('should send a multimodal message with video URL', async () => {
      const chunks = createTextChunks('The video shows a sunset')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'Describe this video' },
          {
            type: 'video',
            source: { type: 'url', value: 'https://example.com/video.mp4' },
          },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts[1]).toEqual({
        type: 'video',
        source: { type: 'url', value: 'https://example.com/video.mp4' },
      })
    })

    it('should send a multimodal message with video data and required mimeType', async () => {
      const chunks = createTextChunks('The video shows a sunset')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'Describe this video' },
          {
            type: 'video',
            source: {
              type: 'data',
              value: 'base64VideoData',
              mimeType: 'video/mp4',
            },
          },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts[1]).toEqual({
        type: 'video',
        source: {
          type: 'data',
          value: 'base64VideoData',
          mimeType: 'video/mp4',
        },
      })
    })

    it('should send a multimodal message with document data and required mimeType', async () => {
      const chunks = createTextChunks('The document discusses AI')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'Summarize this PDF' },
          {
            type: 'document',
            source: {
              type: 'data',
              value: 'base64PdfData',
              mimeType: 'application/pdf',
            },
          },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts[1]).toEqual({
        type: 'document',
        source: {
          type: 'data',
          value: 'base64PdfData',
          mimeType: 'application/pdf',
        },
      })
    })

    it('should send a multimodal message with document URL', async () => {
      const chunks = createTextChunks('The document discusses AI')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'Summarize this document' },
          {
            type: 'document',
            source: {
              type: 'url',
              value: 'https://example.com/doc.pdf',
            },
          },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts[1]).toEqual({
        type: 'document',
        source: {
          type: 'url',
          value: 'https://example.com/doc.pdf',
        },
      })
    })

    it('should send complex multimodal message with multiple content parts', async () => {
      const chunks = createTextChunks('I see multiple items')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [
          { type: 'text', content: 'Compare these items' },
          {
            type: 'image',
            source: {
              type: 'data',
              value: 'base64Image1',
              mimeType: 'image/jpeg',
            },
          },
          {
            type: 'image',
            source: {
              type: 'url',
              value: 'https://example.com/image2.png',
            },
          },
          { type: 'text', content: 'Which one is better?' },
        ],
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts.length).toBe(4)
      expect(userMessage?.parts[0]).toEqual({
        type: 'text',
        content: 'Compare these items',
      })
      expect(userMessage?.parts[1]).toEqual({
        type: 'image',
        source: {
          type: 'data',
          value: 'base64Image1',
          mimeType: 'image/jpeg',
        },
      })
      expect(userMessage?.parts[2]).toEqual({
        type: 'image',
        source: {
          type: 'url',
          value: 'https://example.com/image2.png',
        },
      })
      expect(userMessage?.parts[3]).toEqual({
        type: 'text',
        content: 'Which one is better?',
      })
    })

    it('should use custom message id when provided in multimodal message', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: [{ type: 'text', content: 'Hello' }],
        id: 'custom-multimodal-id-123',
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      expect(result.current.messages[0]?.id).toBe('custom-multimodal-id-123')
    })

    it('should send string content as simple text message via multimodal interface', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage({
        content: 'Hello world',
      })

      await waitFor(() => {
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      const userMessage = result.current.messages.find((m) => m.role === 'user')
      expect(userMessage?.parts).toEqual([
        { type: 'text', content: 'Hello world' },
      ])
    })
  })

  describe('isHydrating', () => {
    it('is true on the first render and false once the server transcript is in', async () => {
      const hydration = createDeferred<{
        messages: Array<UIMessage>
        activeRun: null
        interrupts: null
      }>()
      const connection: ResumableConnectConnectionAdapter = {
        connect: async function* () {},
        joinRun: async function* () {},
        hydrate: () => hydration.promise,
      }
      const renders: Array<{ isHydrating: boolean; messages: number }> = []
      const { result } = renderHook(() => {
        const chat = useChat({ connection, threadId: 't1', persistence: true })
        renders.push({
          isHydrating: chat.isHydrating,
          messages: chat.messages.length,
        })
        return chat
      })

      expect(renders[0]).toEqual({ isHydrating: true, messages: 0 })

      await act(async () => {
        hydration.resolve({
          messages: [
            {
              id: 'm1',
              role: 'user',
              parts: [{ type: 'text', content: 'hi' }],
            },
          ],
          activeRun: null,
          interrupts: null,
        })
      })

      await waitFor(() => expect(result.current.isHydrating).toBe(false))
      expect(result.current.messages).toHaveLength(1)
      // No render shows "done hydrating" with an empty thread.
      expect(renders.some((r) => !r.isHydrating && r.messages === 0)).toBe(
        false,
      )
    })

    it('is true on the first render after a thread switch', async () => {
      const pending = createDeferred<{
        messages: Array<UIMessage>
        activeRun: null
        interrupts: null
      }>()
      const connection: ResumableConnectConnectionAdapter = {
        connect: async function* () {},
        joinRun: async function* () {},
        hydrate: (threadId) =>
          threadId === 't1'
            ? Promise.resolve({
                messages: [],
                activeRun: null,
                interrupts: null,
              })
            : pending.promise,
      }
      const renders: Array<{ threadId: string; isHydrating: boolean }> = []
      const { result, rerender } = renderHook(
        ({ threadId }: { threadId: string }) => {
          const chat = useChat({ connection, threadId, persistence: true })
          renders.push({ threadId, isHydrating: chat.isHydrating })
          return chat
        },
        { initialProps: { threadId: 't1' } },
      )
      await waitFor(() => expect(result.current.isHydrating).toBe(false))

      rerender({ threadId: 't2' })
      expect(renders.find((r) => r.threadId === 't2')).toEqual({
        threadId: 't2',
        isHydrating: true,
      })
    })

    it('is false without persistence', () => {
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: createMockConnectionAdapter({ chunks: [] }),
      })
      expect(result.current.isHydrating).toBe(false)
    })
  })

  describe('sessionGenerating', () => {
    it('updates resume state from live interrupt chunks without a wrapper call', async () => {
      const chunks: Array<StreamChunk> = [
        {
          type: EventType.RUN_STARTED,
          runId: 'run-live-interrupt',
          threadId: 'thread-live',
          timestamp: Date.now(),
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'msg-live-interrupt',
          timestamp: Date.now(),
          delta: 'needs input',
        },
        {
          type: EventType.RUN_FINISHED,
          runId: 'run-live-interrupt',
          threadId: 'thread-live',
          timestamp: Date.now(),
          outcome: {
            type: 'interrupt',
            interrupts: [
              {
                id: 'interrupt-live',
                reason: 'client_tool_input',
              },
            ],
          },
        },
      ]
      const adapter: SubscribeConnectionAdapter = {
        subscribe: async function* () {
          for (const chunk of chunks) yield chunk
        },
        send: vi.fn(async () => {}),
      }

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        live: true,
      })

      await waitFor(() => {
        expect(result.current.interrupts).toEqual([
          expect.objectContaining({ id: 'interrupt-live' }),
        ])
      })
      // A run this client never started (it arrived over the subscription) is
      // not this client's to cancel, and a paused run is not in flight either.
      expect(result.current.runId).toBeNull()
    })

    it('should expose sessionGenerating and update from stream run events', async () => {
      // Build chunks as a typed StreamChunk array so each yielded event is
      // checked against the AGUI discriminated union — no inline `as any`.
      const chunks: Array<StreamChunk> = [
        {
          type: EventType.RUN_STARTED,
          runId: 'run-1',
          threadId: 'thread-1',
          timestamp: Date.now(),
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'msg-1',
          timestamp: Date.now(),
          delta: 'Hi',
        },
        {
          type: EventType.RUN_FINISHED,
          runId: 'run-1',
          threadId: 'thread-1',
          timestamp: Date.now(),
        },
      ]
      // Emit the run only after send(), as a server would. Yielding it at
      // subscribe time races sendMessage's wait and can hang under load.
      let sent!: () => void
      const sendCalled = new Promise<void>((resolve) => (sent = resolve))
      const adapter: SubscribeConnectionAdapter = {
        subscribe: async function* (_signal?: AbortSignal) {
          await sendCalled
          for (const chunk of chunks) yield chunk
        },
        send: vi.fn(async () => sent()),
      }

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        live: true,
      })

      await waitFor(() => {
        expect(result.current.isSubscribed).toBe(true)
      })

      await result.current.sendMessage('Hello')

      await waitFor(() => {
        expect(result.current.sessionGenerating).toBe(false)
      })
    })

    it('should integrate correctly with live subscription lifecycle', async () => {
      const chunks: Array<StreamChunk> = [
        {
          type: EventType.RUN_STARTED,
          runId: 'run-1',
          threadId: 'thread-1',
          timestamp: Date.now(),
        },
        {
          type: EventType.RUN_FINISHED,
          runId: 'run-1',
          threadId: 'thread-1',
          timestamp: Date.now(),
        },
      ]
      let sent!: () => void
      const sendCalled = new Promise<void>((resolve) => (sent = resolve))
      const adapter: SubscribeConnectionAdapter = {
        subscribe: async function* () {
          await sendCalled
          for (const chunk of chunks) yield chunk
        },
        send: vi.fn(async () => sent()),
      }

      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
        live: true,
      })

      await waitFor(() => {
        expect(result.current.isSubscribed).toBe(true)
      })

      await result.current.sendMessage('Hello')

      await waitFor(() => {
        expect(result.current.sessionGenerating).toBe(false)
        expect(result.current.isLoading).toBe(false)
      })
    })

    it('should keep receiving live updates and callbacks after live toggles for the same client', async () => {
      const onChunk = vi.fn()
      const chunks: Array<StreamChunk> = []
      // Wrapped in an object so the assignment inside the generator closure
      // is visible to TS control-flow analysis. A bare `let` would narrow to
      // `null` at the call site, and `?.()` would then strip it to `never`.
      const subscriberControl: { wake: (() => void) | null } = { wake: null }
      const adapter: SubscribeConnectionAdapter = {
        subscribe: async function* (_signal?: AbortSignal) {
          while (true) {
            if (chunks.length === 0) {
              await new Promise<void>((resolve) => {
                subscriberControl.wake = resolve
              })
            }
            const chunk = chunks.shift()
            if (chunk) yield chunk
          }
        },
        send: vi.fn(async () => {}),
      }

      const { result, rerender } = renderHook(
        ({ live }) =>
          useChat({
            threadId: 'thread-1',
            connection: adapter,
            live,
            onChunk,
          }),
        { initialProps: { live: true } },
      )

      await waitFor(() => {
        expect(result.current.isSubscribed).toBe(true)
      })

      rerender({ live: false })
      await waitFor(() => {
        expect(result.current.isSubscribed).toBe(false)
      })

      rerender({ live: true })
      await waitFor(() => {
        expect(result.current.isSubscribed).toBe(true)
      })

      chunks.push(
        {
          type: EventType.RUN_STARTED,
          runId: 'run-after-toggle',
          threadId: 'thread-1',
          timestamp: Date.now(),
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'msg-after-toggle',
          timestamp: Date.now(),
          delta: 'after toggle',
        },
        {
          type: EventType.RUN_FINISHED,
          runId: 'run-after-toggle',
          threadId: 'thread-1',
          timestamp: Date.now(),
        },
      )
      subscriberControl.wake?.()
      subscriberControl.wake = null

      await waitFor(() => {
        expect(
          result.current.messages.some((message) =>
            message.parts.some(
              (part) => part.type === 'text' && part.content === 'after toggle',
            ),
          ),
        ).toBe(true)
      })
      expect(onChunk).toHaveBeenCalledWith(
        expect.objectContaining({ type: EventType.TEXT_MESSAGE_CONTENT }),
      )
    })
  })

  describe('inside a hidden <Activity>', () => {
    // React keeps a hidden Activity's state and memos but runs its effect
    // cleanups, then runs the effects again when it shows. A view hidden for
    // longer than a tick must come back with a working client.
    function createRunServer() {
      const chunks: Array<StreamChunk> = []
      const waiters = new Set<() => void>()
      let done = false
      const push = (...next: Array<StreamChunk>) => {
        chunks.push(...next)
        for (const wake of waiters) wake()
        waiters.clear()
      }
      // The run's durable log: from the start, then live until it ends.
      async function* tail(signal?: AbortSignal) {
        let read = 0
        for (;;) {
          if (signal?.aborted) return
          if (read < chunks.length) {
            yield chunks[read++]!
            continue
          }
          if (done) return
          await new Promise<void>((resolve) => {
            waiters.add(resolve)
            signal?.addEventListener('abort', () => resolve(), { once: true })
          })
        }
      }
      const hydrate = vi.fn(async (_threadId: string) => ({
        messages: [],
        activeRun: chunks.length > 0 && !done ? { runId: 'r1' } : null,
        interrupts: null,
      }))
      const joinRun = vi.fn((_runId: string, signal?: AbortSignal) =>
        tail(signal),
      )
      const connection: ResumableConnectConnectionAdapter = {
        connect: (_messages, _data, signal) => {
          push(
            {
              type: EventType.RUN_STARTED,
              runId: 'r1',
              threadId: 't1',
              timestamp: 1,
            },
            {
              type: EventType.TEXT_MESSAGE_START,
              messageId: 'a1',
              role: 'assistant',
              timestamp: 2,
            },
          )
          return tail(signal)
        },
        joinRun,
        hydrate,
      }
      return {
        connection,
        hydrate,
        joinRun,
        say: (delta: string) =>
          push({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'a1',
            delta,
            timestamp: 3,
          }),
        finish: () => {
          push(
            { type: EventType.TEXT_MESSAGE_END, messageId: 'a1', timestamp: 4 },
            {
              type: EventType.RUN_FINISHED,
              runId: 'r1',
              threadId: 't1',
              finishReason: 'stop',
              timestamp: 5,
            },
          )
          done = true
        },
      }
    }

    function renderInActivity(connection: ResumableConnectConnectionAdapter) {
      let mode: 'visible' | 'hidden' = 'visible'
      const rendered = renderHook(
        ({ threadId }: { threadId: string }) =>
          useChat({ connection, threadId, persistence: true }),
        {
          initialProps: { threadId: 't1' },
          wrapper: ({ children }) =>
            createElement(Activity, { mode, children }),
        },
      )
      const show = (shown: boolean, threadId = 't1') => {
        mode = shown ? 'visible' : 'hidden'
        rendered.rerender({ threadId })
      }
      return { ...rendered, show }
    }

    const assistantText = (messages: ReadonlyArray<UIMessage>) => {
      const part = messages
        .find((m) => m.role === 'assistant')
        ?.parts.find((p) => p.type === 'text')
      return part && 'content' in part ? part.content : undefined
    }
    // Longer than the tick the hook waits before it disposes a client whose
    // effects did not run again.
    const outlastDisposal = () =>
      act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)))

    it('rejoins the run a hidden view left when it shows again', async () => {
      const server = createRunServer()
      const { result, show } = renderInActivity(server.connection)
      await waitFor(() => expect(result.current.isHydrating).toBe(false))

      act(() => {
        void result.current.sendMessage('hi')
      })
      server.say('Hel')
      await waitFor(() =>
        expect(assistantText(result.current.messages)).toBe('Hel'),
      )

      act(() => show(false))
      await outlastDisposal()
      server.say('lo')
      act(() => show(true))
      server.finish()

      await waitFor(() =>
        expect(assistantText(result.current.messages)).toBe('Hello'),
      )
      expect(server.joinRun).toHaveBeenCalledWith('r1', expect.anything(), {
        threadId: 't1',
        tools: [],
      })
      expect(result.current.status).toBe('ready')
    })

    it('shows again with the new client, never the disposed one', async () => {
      const server = createRunServer()
      // What the view's own effects read, as they run on each commit.
      const loadingInEffects: Array<boolean> = []
      let mode: 'visible' | 'hidden' = 'visible'
      const { result, rerender } = renderHook(
        () => {
          const chat = useChat({
            connection: server.connection,
            threadId: 't1',
            persistence: true,
          })
          useEffect(() => {
            loadingInEffects.push(chat.isHydrating)
          })
          return chat
        },
        {
          wrapper: ({ children }) =>
            createElement(Activity, { mode, children }),
        },
      )
      await waitFor(() => expect(result.current.isHydrating).toBe(false))

      mode = 'hidden'
      rerender()
      await outlastDisposal()
      const shownAt = loadingInEffects.length
      mode = 'visible'
      rerender()

      // The effects that run as the view shows read a client that loads the
      // thread, not the idle snapshot of the client the teardown disposed.
      expect(loadingInEffects[shownAt]).toBe(true)
      await waitFor(() => expect(result.current.isHydrating).toBe(false))
    })

    it('runs a pending client tool again after a hide disposes the client', async () => {
      const outputSchemaHash = hashSchemaInput(undefined)
      const connectContexts: Array<RunAgentInputContext | undefined> = []
      let firstRunId = ''
      const connection: ConnectConnectionAdapter = {
        async *connect(_messages, _data, _signal, context) {
          connectContexts.push(context)
          const runId = context?.runId ?? 'run'
          if (connectContexts.length === 1) {
            firstRunId = runId
            yield {
              type: EventType.RUN_STARTED,
              runId,
              threadId: 't1',
              timestamp: 1,
            }
            yield {
              type: EventType.TOOL_CALL_START,
              toolCallId: 'call-1',
              toolCallName: 'lookup',
              timestamp: 2,
            }
            yield {
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: 'call-1',
              delta: '{}',
              timestamp: 3,
            }
            yield {
              type: EventType.RUN_FINISHED,
              runId,
              threadId: 't1',
              timestamp: 4,
              outcome: {
                type: 'interrupt',
                interrupts: [
                  {
                    id: 'client-1',
                    reason: 'tanstack:client_tool_execution',
                    toolCallId: 'call-1',
                    metadata: {
                      kind: 'client_tool',
                      toolName: 'lookup',
                      input: {},
                      'tanstack:interruptBinding': {
                        kind: 'client-tool-execution',
                        interruptId: 'client-1',
                        interruptedRunId: runId,
                        generation: 0,
                        toolName: 'lookup',
                        toolCallId: 'call-1',
                        outputSchemaHash,
                        responseSchemaHash: outputSchemaHash,
                      },
                    },
                  },
                ],
              },
            } as StreamChunk
            return
          }
          yield {
            type: EventType.RUN_STARTED,
            runId,
            threadId: 't1',
            timestamp: 5,
          }
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId: 't1',
            timestamp: 6,
            finishReason: 'stop',
          }
        },
      }
      let calls = 0
      const lookup = toolDefinition({
        name: 'lookup',
        description: 'Look up',
      }).client(() => {
        calls++
        // The first run never ends: the hide disposes the client under it.
        return calls === 1 ? new Promise(() => {}) : { found: true }
      })
      let mode: 'visible' | 'hidden' = 'visible'
      const { result, rerender } = renderHook(
        () => useChat({ connection, threadId: 't1', tools: [lookup] }),
        {
          wrapper: ({ children }) =>
            createElement(Activity, { mode, children }),
        },
      )
      act(() => {
        void result.current.sendMessage('hi')
      })
      await waitFor(() => expect(calls).toBe(1))

      mode = 'hidden'
      rerender()
      await outlastDisposal()
      mode = 'visible'
      rerender()

      await waitFor(() => expect(connectContexts).toHaveLength(2))
      expect(calls).toBe(2)
      expect(connectContexts[1]).toMatchObject({
        parentRunId: firstRunId,
        resume: [
          {
            interruptId: 'client-1',
            status: 'resolved',
            payload: { found: true },
          },
        ],
      })
    })

    it('keeps the transcript on screen after an idle hide', async () => {
      const server = createRunServer()
      const { result, show } = renderInActivity(server.connection)
      await waitFor(() => expect(result.current.isHydrating).toBe(false))
      act(() => {
        void result.current.sendMessage('hi')
      })
      server.say('Hello')
      server.finish()
      await waitFor(() => expect(result.current.status).toBe('ready'))

      act(() => show(false))
      await outlastDisposal()
      const loads = server.hydrate.mock.calls.length
      act(() => show(true))

      // The new client loads the thread, and the server sends no messages.
      await waitFor(() => {
        expect(server.hydrate.mock.calls.length).toBeGreaterThan(loads)
        expect(result.current.isHydrating).toBe(false)
      })
      expect(assistantText(result.current.messages)).toBe('Hello')
    })

    it('keeps the client of a new thread, and disposes only the old one', async () => {
      const server = createRunServer()
      const { result, show } = renderInActivity(server.connection)
      await waitFor(() => expect(result.current.isHydrating).toBe(false))

      act(() => show(true, 't2'))
      await waitFor(() => expect(result.current.isHydrating).toBe(false))
      await outlastDisposal()
      await outlastDisposal()

      // The old thread's teardown disposes its own client, not the new one:
      // the new thread loads once and stays loaded.
      const loadsOfT2 = server.hydrate.mock.calls.filter(
        ([threadId]) => threadId === 't2',
      )
      expect(loadsOfT2).toHaveLength(1)
      expect(result.current.isHydrating).toBe(false)
    })

    it('starts another thread empty when it shows on a new threadId', async () => {
      const server = createRunServer()
      const { result, show } = renderInActivity(server.connection)
      await waitFor(() => expect(result.current.isHydrating).toBe(false))
      act(() => {
        void result.current.sendMessage('hi')
      })
      server.say('Hello')
      server.finish()
      await waitFor(() => expect(result.current.status).toBe('ready'))

      act(() => show(false))
      await outlastDisposal()
      act(() => show(true, 't2'))

      await waitFor(() => expect(result.current.isHydrating).toBe(false))
      expect(result.current.messages).toEqual([])
    })

    it('preserves pending interrupts in client persistence when unmounting or switching threadId', async () => {
      const storage = new Map<string, any>()
      const persistence = {
        getItem: (key: string) => storage.get(key),
        setItem: (key: string, value: any) => {
          storage.set(key, structuredClone(value))
        },
        removeItem: (key: string) => {
          storage.delete(key)
        },
      }
      const adapter: ConnectionAdapter = {
        async *connect(_messages, _data, _abortSignal, context) {
          yield {
            type: 'RUN_STARTED',
            runId: context?.runId ?? 'r-int',
            threadId: context?.threadId ?? 't-int-1',
            timestamp: Date.now(),
          } as StreamChunk
          yield {
            type: 'RUN_FINISHED',
            runId: context?.runId ?? 'r-int',
            threadId: context?.threadId ?? 't-int-1',
            timestamp: Date.now(),
            outcome: {
              type: 'interrupt',
              interrupts: [
                {
                  id: 'intr-keep-1',
                  reason: 'confirm',
                  message: 'Keep me?',
                  metadata: {
                    'tanstack:interruptBinding': {
                      v: 1,
                      kind: 'generic',
                      interruptId: 'intr-keep-1',
                      interruptedRunId: context?.runId ?? 'r-int',
                      generation: 0,
                    },
                  },
                },
              ],
            },
          } as StreamChunk
        },
      }

      const first = renderHook(
        ({ threadId }) =>
          useChat({
            threadId,
            connection: adapter,
            persistence,
          }),
        { initialProps: { threadId: 't-int-1' } },
      )
      await act(async () => {
        await first.result.current.sendMessage('pause please')
      })
      await waitFor(() =>
        expect(first.result.current.interrupts).toHaveLength(1),
      )

      // Switch threadId and wait for deferred disposal of the first client.
      first.rerender({ threadId: 't-int-2' })
      await outlastDisposal()
      first.unmount()
      await outlastDisposal()

      // Remounting the original thread must restore the pending interrupt.
      const second = renderHook(() =>
        useChat({
          threadId: 't-int-1',
          connection: adapter,
          persistence,
        }),
      )
      await waitFor(() =>
        expect(second.result.current.interrupts).toHaveLength(1),
      )
      expect(second.result.current.interrupts[0]?.id).toBe('intr-keep-1')
      second.unmount()
    })
  })
})
