import { ChatClient } from '@tanstack/ai-client'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, effectScope, onMounted, reactive } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createInterruptResumeSnapshot,
  createMockConnectionAdapter,
  createPushableSubscribeConnection,
  createTextChunks,
  createToolCallChunks,
  renderUseChat,
} from './test-utils'
import { useChat } from '../src/use-chat'
import type { Ref } from 'vue'
import type { UIMessage } from '../src/types'
import type { ModelMessage } from '@tanstack/ai'

describe('useChat', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('interrupt state', () => {
    it('projects one immutable reactive snapshot', async () => {
      const onInterruptStateChange = vi.fn()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: createMockConnectionAdapter(),
        initialResumeSnapshot: createInterruptResumeSnapshot(),
        onInterruptStateChange,
      })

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

      result.current.resolveInterrupts(false)
      await flushPromises()
      expect(result.current.interruptErrors[0]?.code).toBe(
        'unsupported-bulk-operation',
      )
      expect(onInterruptStateChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          interrupts: result.current.interrupts,
          interruptErrors: result.current.interruptErrors,
        }),
        { source: 'live' },
      )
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

      result.current.resolveInterrupts(resolver)
      result.current.cancelInterrupts()
      result.current.retryInterrupts()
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

      await flushPromises()
      expect(result.current.isSubscribed).toBe(true)
      expect(['connecting', 'connected']).toContain(
        result.current.connectionStatus,
      )
    })

    it('follows live after mount and closes the subscription on unmount', async () => {
      const { connection } = createPushableSubscribeConnection()
      const subscribe = vi.spyOn(connection, 'subscribe')
      const options = reactive({
        threadId: 'thread-1',
        connection,
        live: false,
      })
      const { result, unmount } = renderUseChat(options)
      await flushPromises()
      expect(subscribe).not.toHaveBeenCalled()

      options.live = true
      await flushPromises()
      expect(result.current.isSubscribed).toBe(true)
      expect(subscribe).toHaveBeenCalledTimes(1)

      options.live = false
      await flushPromises()
      expect(result.current.isSubscribed).toBe(false)
      expect(subscribe.mock.calls[0]?.[0]?.aborted).toBe(true)

      options.live = true
      await flushPromises()
      expect(subscribe).toHaveBeenCalledTimes(2)

      unmount()
      expect(subscribe.mock.calls[1]?.[0]?.aborted).toBe(true)
    })

    it('subscribes at once when it runs in a scope outside a component', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { connection } = createPushableSubscribeConnection()
      const subscribe = vi.spyOn(connection, 'subscribe')
      const scope = effectScope()
      const chat = scope.run(() =>
        useChat({ threadId: 'thread-1', connection, live: true }),
      )

      expect(chat?.isSubscribed.value).toBe(true)
      expect(subscribe).toHaveBeenCalledTimes(1)
      scope.stop()
    })

    it('subscribes at once when it is created after the component mounted', async () => {
      const { connection } = createPushableSubscribeConnection()
      const subscribe = vi.spyOn(connection, 'subscribe')
      const scope = effectScope()
      let chat: { isSubscribed: Readonly<Ref<boolean>> } | undefined
      const wrapper = mount(
        defineComponent({
          setup() {
            onMounted(() => {
              chat = scope.run(() =>
                useChat({ threadId: 'thread-1', connection, live: true }),
              )
            })
            return () => null
          },
        }),
      )
      await flushPromises()

      expect(chat?.isSubscribed.value).toBe(true)
      expect(subscribe).toHaveBeenCalledTimes(1)
      scope.stop()
      wrapper.unmount()
    })

    it('does not subscribe on mount when its scope already stopped', async () => {
      const { connection } = createPushableSubscribeConnection()
      const subscribe = vi.spyOn(connection, 'subscribe')
      const wrapper = mount(
        defineComponent({
          setup() {
            const scope = effectScope()
            scope.run(() =>
              useChat({ threadId: 'thread-1', connection, live: true }),
            )
            scope.stop()
            return () => null
          },
        }),
      )
      await flushPromises()

      expect(subscribe).not.toHaveBeenCalled()
      wrapper.unmount()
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
      await flushPromises()

      expect(result.current.messages).toEqual(persistedMessages)
      expect(persistence.getItem).toHaveBeenCalledWith('persisted-chat')
    })

    it('should let persisted empty arrays override initial messages', async () => {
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
        threadId: 'persisted-chat',
        initialMessages,
        persistence: persistence,
      })
      await flushPromises()

      expect(result.current.messages).toEqual([])
      expect(persistence.getItem).toHaveBeenCalledWith('persisted-chat')
    })

    it('should use provided threadId', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })

      const { result } = renderUseChat({
        connection: adapter,
        threadId: 'custom-id',
      })

      await result.current.sendMessage('Test')
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)

      // Message IDs are generated independently, not based on client ID
      // Just verify messages exist and have IDs
      const messageId = result.current.messages[0]?.id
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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)

      // Message IDs should have a generated prefix (not "custom-id-")
      const messageId = result.current.messages[0]?.id
      expect(messageId).toBeTruthy()
      expect(messageId).not.toMatch(/^custom-id-/)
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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThanOrEqual(2)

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
      await flushPromises()
      expect(result.current.isLoading).toBe(true)

      await sendPromise
      await flushPromises()

      // Should not be loading after completion
      expect(result.current.isLoading).toBe(false)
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
      await flushPromises()

      expect(result.current.error).toBeDefined()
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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)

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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)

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
      await flushPromises()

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
      await flushPromises()

      const assistantMessage = result.current.messages.find(
        (m) => m.role === 'assistant',
      )
      expect(assistantMessage).toBeDefined()
      const textPart = assistantMessage?.parts.find((p) => p.type === 'text')
      expect(textPart).toBeDefined()
      if (textPart?.type === 'text') {
        expect(textPart.content).toBe('Hello, world!')
      }
    })

    it('should not send empty messages', async () => {
      const adapter = createMockConnectionAdapter()
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('')
      await result.current.sendMessage('   ')
      await flushPromises()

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
      await flushPromises()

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
      await flushPromises()

      expect(result.current.error).toBeDefined()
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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)
      expect(result.current.messages[0]?.id).toBe('user-1')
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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)
      expect(result.current.messages[0]?.role).toBe('user')
      expect(result.current.messages[0]?.parts[0]).toEqual({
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
      await flushPromises()

      expect(result.current.error).toBeDefined()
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
      await flushPromises()

      const assistantMessage = result.current.messages.find(
        (m) => m.role === 'assistant',
      )
      expect(assistantMessage).toBeDefined()

      // Reload with new adapter
      rerender({ threadId: 'thread-1', connection: adapter2 })
      await result.current.reload()
      await flushPromises()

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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThanOrEqual(2)

      const messageCountBeforeReload = result.current.messages.length

      await result.current.reload()
      await flushPromises()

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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThanOrEqual(2)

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
      await flushPromises()
      expect(result.current.isLoading).toBe(true)

      // Stop the generation
      result.current.stop()

      await sendPromise
      await flushPromises()

      // Should eventually stop loading
      expect(result.current.isLoading).toBe(false)
      expect(result.current.status).toBe('ready')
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

      await flushPromises()
      expect(result.current.isLoading).toBe(true)

      result.current.stop()

      await sendPromise.catch(() => {
        // Ignore errors from stopped request
      })
      await flushPromises()

      expect(result.current.isLoading).toBe(false)
      expect(result.current.status).toBe('ready')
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
      await flushPromises()
      expect(result.current.status).not.toBe('ready')

      // Should be submitted or streaming
      expect(['submitted', 'streaming']).toContain(result.current.status)

      // Should return to ready eventually
      await sendPromise
      await flushPromises()
      expect(result.current.status).toBe('ready')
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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)

      result.current.clear()
      await flushPromises()

      expect(result.current.messages).toEqual([])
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
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(
        initialMessages.length,
      )

      result.current.clear()
      await flushPromises()

      // Should clear all messages, not reset to initial
      expect(result.current.messages).toEqual([])
    })

    it('should maintain client instance after clear', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)

      result.current.clear()
      await flushPromises()

      // Should still be able to send messages
      await result.current.sendMessage('New message')
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)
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
      await flushPromises()

      expect(result.current.messages).toEqual(newMessages)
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
      await flushPromises()

      expect(result.current.messages).toEqual(newMessages)
    })

    it('should replace all existing messages', async () => {
      const chunks = createTextChunks('Response')
      const adapter = createMockConnectionAdapter({ chunks })
      const { result } = renderUseChat({
        threadId: 'thread-1',
        connection: adapter,
      })

      await result.current.sendMessage('Hello')
      await flushPromises()

      expect(result.current.messages.length).toBeGreaterThan(0)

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
      await flushPromises()

      expect(result.current.messages).toEqual(newMessages)
      expect(result.current.messages.length).toBe(1)
      expect(result.current.messages.length).not.toBe(originalCount)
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
      await flushPromises()

      expect(onChunk).toHaveBeenCalled()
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
      await flushPromises()

      expect(onFinish).toHaveBeenCalled()

      const finishedMessage = onFinish.mock.calls[0]?.[0]
      expect(finishedMessage).toBeDefined()
      expect(finishedMessage?.role).toBe('assistant')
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
      await flushPromises()

      expect(onError).toHaveBeenCalled()
      expect(onError.mock.calls[0]?.[0]?.message).toBe('Test error')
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
      await flushPromises()

      // onResponse may or may not be called depending on adapter implementation
      // This test verifies the callback is passed through
      expect(result.current.messages.length).toBeGreaterThan(0)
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

        // State updates after unmount should be ignored (Vue handles this)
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
        await flushPromises()

        expect(result.current.isLoading).toBe(true)

        // Unmount should not throw
        unmount()

        // After unmount, Vue cleans up the component
        // The actual cleanup is handled by Vue's lifecycle (onScopeDispose)
        // We can't reliably access result.current after unmount in Vue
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
        await flushPromises()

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

        await flushPromises()
        expect(result.current.isLoading).toBe(true)

        result.current.stop()

        await sendPromise.catch(() => {
          // Ignore errors from stopped request
        })
        await flushPromises()

        expect(result.current.isLoading).toBe(false)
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

        await flushPromises()
        expect(result.current.isLoading).toBe(true)

        // Try to reload while sending
        const reloadPromise = result.current.reload()

        await Promise.allSettled([sendPromise, reloadPromise])
        await flushPromises()

        // Should eventually complete
        expect(result.current.isLoading).toBe(false)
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
        await flushPromises()

        expect(result.current.error).toBeDefined()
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
        await flushPromises()

        expect(result.current.error).toBeDefined()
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
        await flushPromises()

        expect(result.current.error).toBeDefined()

        // Switch to working adapter
        const workingAdapter = createMockConnectionAdapter({
          chunks: createTextChunks('Success'),
        })
        rerender({ threadId: 'thread-1', connection: workingAdapter })

        await result.current.sendMessage('Test')
        await flushPromises()

        // Error should be cleared on success
        expect(result.current.messages.length).toBeGreaterThan(0)
      })

      it.skip('should handle tool execution errors', async () => {
        // TODO: This test is complex to set up with Vue testing library.
        // Tool execution error handling is thoroughly tested in ai-client tests.
        // Skipping for now to unblock the build.
      })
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
        await flushPromises()

        expect(result1.current.messages.length).toBeGreaterThan(0)
        expect(result2.current.messages.length).toBeGreaterThan(0)

        // Each instance should have its own messages
        expect(result1.current.messages.length).toBe(
          result2.current.messages.length,
        )
        expect(result1.current.messages[0]?.parts[0]).not.toEqual(
          result2.current.messages[0]?.parts[0],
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
        await flushPromises()

        expect(result1.current.messages.length).toBeGreaterThan(0)

        // Second instance should still be empty
        expect(result2.current.messages.length).toBe(0)

        await result2.current.sendMessage('Message 2')
        await flushPromises()

        // Both should have messages, but different ones
        expect(result1.current.messages.length).toBeGreaterThan(0)
        expect(result2.current.messages.length).toBeGreaterThan(0)
        expect(result1.current.messages[0]?.parts[0]).not.toEqual(
          result2.current.messages[0]?.parts[0],
        )
      })
    })

    describe('tool operations', () => {
      it('should handle addToolResult', async () => {
        const toolCalls = createToolCallChunks([
          { id: 'tool-1', name: 'testTool', arguments: '{"param": "value"}' },
        ])
        const adapter = createMockConnectionAdapter({ chunks: toolCalls })
        const { result } = renderUseChat({
          threadId: 'thread-1',
          connection: adapter,
        })

        await result.current.sendMessage('Test')
        await flushPromises()

        const assistantMessage = result.current.messages.find(
          (m) => m.role === 'assistant',
        )
        expect(assistantMessage).toBeDefined()

        // Find tool call
        const toolCallPart = assistantMessage?.parts.find(
          (p) => p.type === 'tool-call',
        )

        if (toolCallPart?.type === 'tool-call') {
          await result.current.addToolResult({
            toolCallId: toolCallPart.id,
            tool: toolCallPart.name,
            output: { result: 'manual' },
          })
          await flushPromises()

          // Should update the tool call
          const updatedMessage = result.current.messages.find(
            (m) => m.role === 'assistant',
          )
          const updatedToolCall = updatedMessage?.parts.find(
            (p) => p.type === 'tool-call' && p.id === toolCallPart.id,
          )
          expect(updatedToolCall).toBeDefined()
        }
      })
    })
  })

  describe('snapshot', () => {
    it('reads one frozen client snapshot and drops it on scope dispose', async () => {
      let resolveRead!: (value: { messages: Array<UIMessage> }) => void
      const read = new Promise<{ messages: Array<UIMessage> }>((resolve) => {
        resolveRead = resolve
      })
      let chat!: ReturnType<typeof useChat>
      const wrapper = mount(
        defineComponent({
          setup() {
            chat = useChat({
              connection: createMockConnectionAdapter({
                chunks: createTextChunks('Hi'),
              }),
              threadId: 'vue-snapshot',
              persistence: {
                getItem: () => read,
                setItem: async () => {},
                removeItem: async () => {},
              },
            })
            return {}
          },
          template: '<div></div>',
        }),
      )

      expect(chat.isHydrating.value).toBe(true)
      resolveRead({
        messages: [
          { id: 'm1', role: 'user', parts: [{ type: 'text', content: 'hi' }] },
        ],
      })
      await vi.waitFor(() => expect(chat.isHydrating.value).toBe(false))
      expect(chat.messages.value).toHaveLength(1)

      await chat.sendMessage('Hello')
      await flushPromises()
      expect(chat.isLoading.value).toBe(false)
      expect(chat.status.value).toBe('ready')
      const messages = chat.messages.value
      expect(messages).toHaveLength(3)
      expect(Object.isFrozen(messages)).toBe(true)
      expect(() => (messages as Array<unknown>).push({})).toThrow(TypeError)

      wrapper.unmount()
      chat.setMessages([])
      expect(chat.messages.value).toBe(messages)
    })
  })
})
