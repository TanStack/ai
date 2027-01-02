import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventType, toolDefinition } from '@tanstack/ai'
import { aiEventClient } from '@tanstack/ai-event-client'
import { z } from 'zod'
import { ChatClient } from '../src/chat-client'
import {
  createMockConnectionAdapter,
  createTextChunks,
  createToolCallChunks,
} from './test-utils'
import type { AnyClientTool, StreamChunk } from '@tanstack/ai'
import type { MCPServerSnapshot } from '@tanstack/ai-event-client'
import type {
  ConnectConnectionAdapter,
  RunAgentInputContext,
} from '../src/connection-adapters'
import type { AIDevtoolsToolFixture } from '../src/devtools'
import type { MessagePart, UIMessage } from '../src/types'

interface DevtoolsEvent<TPayload = unknown> {
  type: string
  payload: TPayload
  pluginId?: string
}

type DevtoolsEventCallback = (event: DevtoolsEvent) => void

const eventClientMock = vi.hoisted(() => {
  const listeners = new Map<string, Array<DevtoolsEventCallback>>()
  const unsubscribe = vi.fn()

  return {
    emit: vi.fn(),
    emitAIDevtoolsEvent: vi.fn((eventName: string, payload: unknown) => {
      eventClientMock.emit(eventName, payload)
    }),
    unsubscribe,
    on: vi.fn((eventName: string, callback: DevtoolsEventCallback) => {
      const currentListeners = listeners.get(eventName) ?? []
      currentListeners.push(callback)
      listeners.set(eventName, currentListeners)

      return () => {
        unsubscribe()
        const nextListeners = (listeners.get(eventName) ?? []).filter(
          (listener) => listener !== callback,
        )
        listeners.set(eventName, nextListeners)
      }
    }),
    dispatch(eventName: string, payload: unknown) {
      for (const listener of listeners.get(eventName) ?? []) {
        listener({
          type: `tanstack-ai-devtools:${eventName}`,
          payload,
          pluginId: 'tanstack-ai-devtools',
        })
      }
    },
    emitted(eventName: string) {
      return eventClientMock.emit.mock.calls.filter(
        ([name]) => name === eventName,
      )
    },
    reset() {
      listeners.clear()
      unsubscribe.mockClear()
      eventClientMock.emitAIDevtoolsEvent.mockClear()
    },
  }
})

vi.mock('@tanstack/ai-event-client', () => ({
  aiEventClient: {
    emit: eventClientMock.emit,
    on: eventClientMock.on,
  },
  emitAIDevtoolsEvent: eventClientMock.emitAIDevtoolsEvent,
  createAIDevtoolsEventEnvelope: (input: {
    eventType: string
    timestamp: number
  }) => ({
    ...input,
    eventId: `event:${input.eventType}:${input.timestamp}`,
  }),
}))

describe('ChatClient devtools bridge', () => {
  const userMessage: UIMessage = {
    id: 'msg-user',
    role: 'user',
    parts: [{ type: 'text', content: 'Hello' }],
  }

  const assistantMessage: UIMessage = {
    id: 'msg-assistant',
    role: 'assistant',
    parts: [{ type: 'text', content: 'Hi' }],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    eventClientMock.reset()
  })

  function createClient(options?: {
    threadId?: string
    connection?: ConnectConnectionAdapter
    tools?: ReadonlyArray<AnyClientTool>
    initialMessages?: Array<UIMessage>
    mountDevtools?: boolean
    devtoolsName?: string
    onCustomEvent?: (eventType: string) => void
  }) {
    const client = new ChatClient({
      threadId: options?.threadId ?? 'thread-1',
      connection: options?.connection ?? createMockConnectionAdapter(),
      ...(options?.tools ? { tools: options.tools } : {}),
      ...(options?.initialMessages
        ? { initialMessages: options.initialMessages }
        : {}),
      ...(options?.onCustomEvent
        ? { onCustomEvent: options.onCustomEvent }
        : {}),
      devtools: {
        ...(options?.devtoolsName ? { name: options.devtoolsName } : {}),
        framework: 'react',
        hookName: 'useChat',
      },
    })
    if (options?.mountDevtools ?? true) {
      client.mountDevtools()
    }
    return client
  }

  function createRunTrackingAdapter(
    chunkSets: Array<Array<StreamChunk>>,
    runContexts: Array<RunAgentInputContext>,
  ): ConnectConnectionAdapter {
    let connectCount = 0
    return {
      async *connect(_messages, _data, abortSignal, runContext) {
        if (runContext) {
          runContexts.push(runContext)
        }
        const chunks = chunkSets[connectCount] ?? []
        connectCount++
        for (const chunk of chunks) {
          if (abortSignal?.aborted) {
            return
          }
          yield chunk
        }
      },
    }
  }

  function textContentChunk(args: { messageId: string; delta: string }) {
    return {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: args.messageId,
      timestamp: Date.now(),
      delta: args.delta,
    } satisfies StreamChunk
  }

  function dispatchToolFixture(overrides: Partial<AIDevtoolsToolFixture> = {}) {
    const fixture: AIDevtoolsToolFixture = {
      hookId: 'thread-1',
      threadId: 'thread-1',
      runId: 'run-fixture',
      toolName: 'weather',
      input: { city: 'Paris' },
      output: { temperature: 21 },
      toolCallId: 'fixture-call',
      messageId: 'fixture-message',
      ...overrides,
    }

    eventClientMock.dispatch('devtools:tool-fixture:apply', fixture)
    return fixture
  }

  function latestSnapshotMessages(): Array<UIMessage> {
    const latestSnapshot = eventClientMock
      .emitted('hook:state-snapshot')
      .at(-1)?.[1] as { state?: { messages?: Array<UIMessage> } } | undefined
    return latestSnapshot?.state?.messages ?? []
  }

  function findStructuredOutputPart(
    messages: Array<UIMessage>,
    messageId: string,
  ) {
    return messages
      .find((message) => message.id === messageId)
      ?.parts.find(
        (part): part is Extract<MessagePart, { type: 'structured-output' }> =>
          part.type === 'structured-output',
      )
  }

  function runStartedChunk(args: { threadId: string; runId: string }) {
    return {
      type: EventType.RUN_STARTED,
      threadId: args.threadId,
      runId: args.runId,
      timestamp: Date.now(),
    } satisfies StreamChunk
  }

  function runFinishedChunk(args: { threadId: string; runId: string }) {
    return {
      type: EventType.RUN_FINISHED,
      threadId: args.threadId,
      runId: args.runId,
      timestamp: Date.now(),
      metadata: { tanstack: { finishReason: 'stop' } },
    } satisfies StreamChunk
  }

  async function waitForCondition(assertion: () => boolean) {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (assertion()) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    throw new Error('Timed out waiting for condition')
  }

  it('does not emit hook lifecycle events before devtools is mounted', () => {
    const client = createClient({ mountDevtools: false })

    expect(eventClientMock.emitted('hook:registered')).toEqual([])
    expect(eventClientMock.emitted('hook:state-snapshot')).toEqual([])

    client.dispose()

    expect(eventClientMock.emitted('hook:unregistered')).toEqual([])
  })

  it('registers the threadId as the hookId', () => {
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: createMockConnectionAdapter(),
      devtools: {
        framework: 'react',
        hookName: 'useChat',
        name: 'Skills',
      },
    })
    client.mountDevtools()

    expect(eventClientMock.emitted('hook:registered')).toEqual([
      [
        'hook:registered',
        expect.objectContaining({
          hookId: 'thread-1',
          displayName: 'Skills',
          lifecycle: 'mounted',
        }),
      ],
    ])
    expect(eventClientMock.emitted('client:created')).toEqual([
      [
        'client:created',
        expect.objectContaining({
          clientId: 'thread-1',
          hookId: 'thread-1',
        }),
      ],
    ])

    client.dispose()
  })

  it('can register again after a mount cleanup cycle', () => {
    const client = createClient({ mountDevtools: false })

    client.mountDevtools()
    client.dispose()
    vi.clearAllMocks()

    client.mountDevtools()

    expect(eventClientMock.emitted('hook:registered')).toEqual([
      [
        'hook:registered',
        expect.objectContaining({
          hookId: 'thread-1',
          lifecycle: 'mounted',
        }),
      ],
    ])

    client.dispose()
  })

  it('binds hook identity to threadId', () => {
    const client = createClient({
      threadId: 'support-42',
    })

    expect(eventClientMock.emitted('hook:registered')).toEqual([
      [
        'hook:registered',
        expect.objectContaining({
          hookId: 'support-42',
          clientId: 'support-42',
          threadId: 'support-42',
        }),
      ],
    ])
    const payload = eventClientMock.emitted('hook:registered')[0]?.[1]
    expect(payload).toEqual(
      expect.not.objectContaining({ correlationId: expect.anything() }),
    )

    client.dispose()
  })

  it('does not unregister a superseded client that shares a threadId', () => {
    const first = createClient({
      threadId: 'support-42',
    })
    const second = createClient({
      threadId: 'support-42',
    })

    eventClientMock.emit.mockClear()
    first.dispose()

    expect(eventClientMock.emitted('hook:unregistered')).toEqual([])

    second.dispose()

    expect(eventClientMock.emitted('hook:unregistered')).toEqual([
      [
        'hook:unregistered',
        expect.objectContaining({
          hookId: 'support-42',
          threadId: 'support-42',
        }),
      ],
    ])
  })

  it('registers the chat hook and emits the initial state snapshot', () => {
    const client = createClient()

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:registered',
      expect.objectContaining({
        eventId: expect.any(String),
        eventType: 'hook:registered',
        timestamp: expect.any(Number),
        source: 'client',
        visibility: 'client-state',
        hookId: 'thread-1',
        clientId: 'thread-1',
        threadId: 'thread-1',
        hookName: 'useChat',
        framework: 'react',
        outputKind: 'chat',
        lifecycle: 'mounted',
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        eventId: expect.any(String),
        eventType: 'hook:state-snapshot',
        source: 'client',
        visibility: 'client-state',
        hookId: 'thread-1',
        clientId: 'thread-1',
        threadId: 'thread-1',
        hookName: 'useChat',
        framework: 'react',
        outputKind: 'chat',
        state: expect.objectContaining({
          messages: [],
          status: 'ready',
          isLoading: false,
          activeRunIds: [],
        }),
      }),
    )

    client.dispose()
  })

  it('emits the configured devtools display name', () => {
    const client = createClient({ devtoolsName: 'Recipe Assistant' })

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:registered',
      expect.objectContaining({
        hookId: 'thread-1',
        hookName: 'useChat',
        displayName: 'Recipe Assistant',
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        hookId: 'thread-1',
        hookName: 'useChat',
        displayName: 'Recipe Assistant',
      }),
    )

    client.dispose()
  })

  it('registers client tool metadata for devtools discovery', () => {
    const weather = toolDefinition({
      name: 'weather',
      description: 'Lookup weather',
      needsApproval: true,
      metadata: { fixture: true },
      inputSchema: z.object({ city: z.string() }),
      outputSchema: z.object({ temperature: z.number() }),
    }).client()

    const client = createClient({ tools: [weather] })

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'tools:registered',
      expect.objectContaining({
        hookId: 'thread-1',
        hookName: 'useChat',
        framework: 'react',
        outputKind: 'chat',
        tools: [
          expect.objectContaining({
            name: 'weather',
            description: 'Lookup weather',
            inputSchema: expect.objectContaining({ type: 'object' }),
            outputSchema: expect.objectContaining({ type: 'object' }),
            needsApproval: true,
            metadata: { fixture: true },
          }),
        ],
      }),
    )

    client.dispose()
  })

  it('responds to devtools state requests for its hook', () => {
    const client = createClient()
    vi.clearAllMocks()

    eventClientMock.dispatch('devtools:request-state', {
      targetHookId: 'thread-1',
    })

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:registered',
      expect.objectContaining({
        hookId: 'thread-1',
        clientId: 'thread-1',
        threadId: 'thread-1',
        hookName: 'useChat',
        outputKind: 'chat',
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'tools:registered',
      expect.objectContaining({
        hookId: 'thread-1',
        tools: [],
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        hookId: 'thread-1',
        clientId: 'thread-1',
        threadId: 'thread-1',
        state: expect.objectContaining({
          messages: [],
          status: 'ready',
          isLoading: false,
          activeRunIds: [],
        }),
      }),
    )

    client.dispose()
  })

  it('uses the resilient devtools emitter for hook registration sync', () => {
    const client = createClient()

    expect(eventClientMock.emitAIDevtoolsEvent).toHaveBeenCalledWith(
      'hook:registered',
      expect.objectContaining({
        hookId: 'thread-1',
        threadId: 'thread-1',
        hookName: 'useChat',
        lifecycle: 'mounted',
      }),
    )

    eventClientMock.emitAIDevtoolsEvent.mockClear()
    eventClientMock.dispatch('devtools:request-state', {
      targetHookId: 'thread-1',
    })

    expect(eventClientMock.emitAIDevtoolsEvent).toHaveBeenCalledWith(
      'hook:registered',
      expect.objectContaining({
        hookId: 'thread-1',
        threadId: 'thread-1',
        hookName: 'useChat',
        lifecycle: 'mounted',
      }),
    )
    expect(eventClientMock.emitAIDevtoolsEvent).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        hookId: 'thread-1',
        threadId: 'thread-1',
        state: expect.objectContaining({
          messages: [],
        }),
      }),
    )

    client.dispose()
  })

  it('does not respond to devtools state requests for another hook', () => {
    const client = createClient()
    vi.clearAllMocks()

    eventClientMock.dispatch('devtools:request-state', {
      targetHookId: 'other-hook',
    })

    expect(aiEventClient.emit).not.toHaveBeenCalledWith(
      'hook:registered',
      expect.anything(),
    )
    expect(aiEventClient.emit).not.toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.anything(),
    )

    client.dispose()
  })

  it('applies a devtools tool fixture as a normal assistant message', async () => {
    const client = createClient()
    vi.clearAllMocks()

    const fixture = dispatchToolFixture()

    await waitForCondition(() => client.getMessages().length === 1)
    const messages = client.getMessages()

    expect(messages).toEqual([
      expect.objectContaining({
        id: 'fixture-message',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'fixture-call',
            name: 'weather',
            arguments: '{"city":"Paris"}',
            input: { city: 'Paris' },
            state: 'input-complete',
            output: { temperature: 21 },
          },
          {
            type: 'tool-result',
            toolCallId: 'fixture-call',
            content: '{"temperature":21}',
            state: 'complete',
          },
        ],
        createdAt: expect.any(Date),
      }),
    ])
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'devtools:tool-fixture:applied',
      expect.objectContaining({
        hookId: 'thread-1',
        threadId: 'thread-1',
        runId: 'run-fixture',
        toolName: fixture.toolName,
        input: fixture.input,
        output: fixture.output,
        messageId: 'fixture-message',
        toolCallId: 'fixture-call',
        visibility: 'user-visible',
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'text:message:created',
      expect.objectContaining({
        hookId: 'thread-1',
        threadId: 'thread-1',
        runId: 'run-fixture',
        toolCallId: 'fixture-call',
        messageId: 'fixture-message',
        role: 'assistant',
        parts: messages[0]?.parts,
        visibility: 'user-visible',
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        state: expect.objectContaining({
          messages,
        }),
      }),
    )

    client.dispose()
  })

  it('generates fresh ids when replaying a fixture from an existing tool call', async () => {
    const existingMessage: UIMessage = {
      id: 'fixture-message',
      role: 'assistant',
      parts: [
        {
          type: 'tool-call',
          id: 'fixture-call',
          name: 'weather',
          arguments: '{"city":"Paris"}',
          input: { city: 'Paris' },
          state: 'input-complete',
          output: { temperature: 21 },
        },
        {
          type: 'tool-result',
          toolCallId: 'fixture-call',
          content: '{"temperature":21}',
          state: 'complete',
        },
      ],
    }
    const client = createClient({ initialMessages: [existingMessage] })
    vi.clearAllMocks()

    dispatchToolFixture()

    await waitForCondition(() => client.getMessages().length === 2)
    const replayedMessage = client.getMessages()[1]
    const replayedToolCall = replayedMessage?.parts?.[0]
    const replayedToolResult = replayedMessage?.parts?.[1]

    expect(replayedMessage?.id).not.toBe('fixture-message')
    expect(replayedToolCall).toEqual(
      expect.objectContaining({
        type: 'tool-call',
        name: 'weather',
        input: { city: 'Paris' },
      }),
    )
    expect(replayedToolCall).toEqual(
      expect.objectContaining({
        id: expect.not.stringMatching(/^fixture-call$/),
      }),
    )
    expect(replayedToolResult).toEqual(
      expect.objectContaining({
        type: 'tool-result',
        toolCallId: (replayedToolCall as { id: string }).id,
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'text:message:created',
      expect.objectContaining({
        messageId: replayedMessage?.id,
        toolCallId: (replayedToolCall as { id: string }).id,
      }),
    )

    client.dispose()
  })

  it('replays the full source message when a fixture includes one', async () => {
    const existingMessage: UIMessage = {
      id: 'source-message',
      role: 'assistant',
      parts: [
        { type: 'thinking', content: 'Need to inspect the catalog.' },
        {
          type: 'tool-call',
          id: 'source-tool-call',
          name: 'weather',
          arguments: '{"city":"Paris"}',
          input: { city: 'Paris' },
          state: 'input-complete',
        },
        {
          type: 'tool-result',
          toolCallId: 'source-tool-call',
          content: '{"temperature":21}',
          state: 'complete',
        },
        { type: 'text', content: 'Paris is mild today.' },
      ],
    }
    const client = createClient({ initialMessages: [existingMessage] })
    vi.clearAllMocks()

    dispatchToolFixture({
      messageId: existingMessage.id,
      toolCallId: 'source-tool-call',
      message: {
        id: existingMessage.id,
        role: existingMessage.role,
        parts: existingMessage.parts,
      },
    })

    await waitForCondition(() => client.getMessages().length === 2)
    const replayedMessage = client.getMessages()[1]
    const replayedToolCall = replayedMessage?.parts.find(
      (part) => part.type === 'tool-call',
    )
    const replayedToolResult = replayedMessage?.parts.find(
      (part) => part.type === 'tool-result',
    )

    expect(replayedMessage?.id).not.toBe(existingMessage.id)
    expect(replayedMessage?.role).toBe(existingMessage.role)
    expect(replayedMessage?.parts).toEqual([
      { type: 'thinking', content: 'Need to inspect the catalog.' },
      expect.objectContaining({
        type: 'tool-call',
        id: expect.not.stringMatching(/^source-tool-call$/),
        name: 'weather',
        input: { city: 'Paris' },
        output: { temperature: 21 },
      }),
      expect.objectContaining({
        type: 'tool-result',
        toolCallId: (replayedToolCall as { id: string }).id,
        content: '{"temperature":21}',
      }),
      { type: 'text', content: 'Paris is mild today.' },
    ])
    expect(replayedToolResult).toEqual(
      expect.objectContaining({
        toolCallId: (replayedToolCall as { id: string }).id,
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'text:message:created',
      expect.objectContaining({
        messageId: replayedMessage?.id,
        toolCallId: (replayedToolCall as { id: string }).id,
        parts: replayedMessage?.parts,
      }),
    )

    client.dispose()
  })

  it('executes the registered client tool when firing a fixture', async () => {
    const execute = vi.fn((input: { city: string }) => ({
      city: input.city,
      temperature: 23,
    }))
    const weatherTool = toolDefinition({
      name: 'weather',
      description: 'Get the weather for a city',
      inputSchema: z.object({ city: z.string() }),
      outputSchema: z.object({
        city: z.string(),
        temperature: z.number(),
      }),
    }).client(execute)
    const client = createClient({ tools: [weatherTool] })
    vi.clearAllMocks()

    dispatchToolFixture({
      input: { city: 'Berlin' },
      output: null,
      execute: true,
    })

    await waitForCondition(
      () =>
        client
          .getMessages()[0]
          ?.parts.some(
            (part) =>
              part.type === 'tool-call' &&
              part.name === 'weather' &&
              part.output !== undefined,
          ) ?? false,
    )

    const message = client.getMessages()[0]
    const toolCall = message?.parts.find((part) => part.type === 'tool-call')
    const toolResult = message?.parts.find(
      (part) => part.type === 'tool-result',
    )

    expect(execute).toHaveBeenCalledWith({ city: 'Berlin' })
    expect(toolCall).toEqual(
      expect.objectContaining({
        type: 'tool-call',
        name: 'weather',
        input: { city: 'Berlin' },
        output: { city: 'Berlin', temperature: 23 },
      }),
    )
    expect(toolResult).toEqual(
      expect.objectContaining({
        type: 'tool-result',
        content: '{"city":"Berlin","temperature":23}',
      }),
    )

    client.dispose()
  })

  it('routes hook-scoped fixture events to the latest bridge for a hook id', async () => {
    const staleClient = createClient({
      threadId: 'shared-thread',
    })
    const activeClient = createClient({
      threadId: 'shared-thread',
    })
    vi.clearAllMocks()

    eventClientMock.dispatch('devtools:tool-fixture:apply', {
      hookId: 'shared-thread',
      threadId: 'shared-thread',
      toolName: 'weather',
      input: { city: 'Paris' },
      output: { temperature: 21 },
      toolCallId: 'fixture-call',
      messageId: 'fixture-message',
    } satisfies AIDevtoolsToolFixture)

    await waitForCondition(() => activeClient.getMessages().length === 1)

    expect(staleClient.getMessages()).toEqual([])
    expect(activeClient.getMessages()).toEqual([
      expect.objectContaining({
        id: 'fixture-message',
        parts: [
          expect.objectContaining({
            type: 'tool-call',
            name: 'weather',
            output: { temperature: 21 },
          }),
          expect.objectContaining({
            type: 'tool-result',
            content: '{"temperature":21}',
          }),
        ],
      }),
    ])

    staleClient.dispose()
    activeClient.dispose()
  })

  it('keeps superseded duplicate hook bridges silent when they emit later', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const firstClient = createClient({
      threadId: 'shared-thread',
      connection: createRunTrackingAdapter(
        [createTextChunks('from first', 'msg-first')],
        runContexts,
      ),
    })
    const duplicateClient = createClient({
      threadId: 'shared-thread',
    })
    vi.clearAllMocks()

    await firstClient.sendMessage('start')

    expect(runContexts[0]).toBeDefined()
    expect(eventClientMock.emitted('run:created')).toEqual([])
    expect(eventClientMock.emitted('hook:updated')).toEqual([])
    expect(eventClientMock.emitted('hook:state-snapshot')).toEqual([])

    firstClient.dispose()
    expect(eventClientMock.emitted('hook:unregistered')).toEqual([])

    duplicateClient.dispose()
    expect(eventClientMock.emitted('hook:unregistered')).toEqual([
      [
        'hook:unregistered',
        expect.objectContaining({
          hookId: 'shared-thread',
          threadId: 'shared-thread',
        }),
      ],
    ])
  })

  it('includes thread and tool call context when applying a fixture without a run id', async () => {
    const client = createClient()
    vi.clearAllMocks()

    const fixture: AIDevtoolsToolFixture = {
      hookId: 'thread-1',
      threadId: 'thread-1',
      toolName: 'weather',
      input: { city: 'Rome' },
      output: { temperature: 24 },
      toolCallId: 'thread-only-call',
      messageId: 'thread-only-message',
    }
    eventClientMock.dispatch('devtools:tool-fixture:apply', fixture)

    await waitForCondition(() => client.getMessages().length === 1)

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'text:message:created',
      expect.objectContaining({
        threadId: 'thread-1',
        toolCallId: 'thread-only-call',
        messageId: 'thread-only-message',
        visibility: 'user-visible',
      }),
    )

    client.dispose()
  })

  it('marks fixture tool results as errored when devtools provides error text', async () => {
    const client = createClient()
    vi.clearAllMocks()

    dispatchToolFixture({
      output: null,
      errorText: 'Tool failed',
    })

    await waitForCondition(() => client.getMessages().length === 1)

    expect(client.getMessages()).toEqual([
      expect.objectContaining({
        parts: [
          expect.objectContaining({
            type: 'tool-call',
            output: null,
          }),
          {
            type: 'tool-result',
            toolCallId: 'fixture-call',
            content: 'null',
            state: 'error',
            error: 'Tool failed',
          },
        ],
      }),
    ])
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'devtools:tool-fixture:applied',
      expect.objectContaining({
        errorText: 'Tool failed',
      }),
    )

    client.dispose()
  })

  it('ignores devtools tool fixtures for another thread', async () => {
    const client = createClient()
    vi.clearAllMocks()

    const fixture: AIDevtoolsToolFixture = {
      threadId: 'other-thread',
      toolName: 'weather',
      input: { city: 'Paris' },
      output: { temperature: 21 },
      toolCallId: 'fixture-call',
      messageId: 'fixture-message',
    }
    eventClientMock.dispatch('devtools:tool-fixture:apply', fixture)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(client.getMessages()).toEqual([])
    expect(aiEventClient.emit).not.toHaveBeenCalledWith(
      'devtools:tool-fixture:applied',
      expect.anything(),
    )

    client.dispose()
  })

  it('ignores unscoped devtools tool fixtures', async () => {
    const client = createClient()
    vi.clearAllMocks()

    const fixture: AIDevtoolsToolFixture = {
      toolName: 'weather',
      input: { city: 'Paris' },
      output: { temperature: 21 },
      toolCallId: 'fixture-call',
      messageId: 'fixture-message',
    }
    eventClientMock.dispatch('devtools:tool-fixture:apply', fixture)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(client.getMessages()).toEqual([])
    expect(aiEventClient.emit).not.toHaveBeenCalledWith(
      'devtools:tool-fixture:applied',
      expect.anything(),
    )

    client.dispose()
  })

  it('ignores devtools tool fixtures for another hook', async () => {
    const client = createClient()
    vi.clearAllMocks()

    dispatchToolFixture({ hookId: 'other-hook' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(client.getMessages()).toEqual([])
    expect(aiEventClient.emit).not.toHaveBeenCalledWith(
      'devtools:tool-fixture:applied',
      expect.anything(),
    )

    client.dispose()
  })

  it('disposes the hook bridge idempotently', () => {
    const client = createClient()
    vi.clearAllMocks()

    client.dispose()
    client.dispose()

    expect(eventClientMock.emitted('hook:unregistered')).toHaveLength(1)
    expect(eventClientMock.unsubscribe).toHaveBeenCalledTimes(2)
  })

  it('emits a snapshot when messages are set manually', () => {
    const client = createClient()
    vi.clearAllMocks()

    client.setMessagesManually([userMessage])

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        state: expect.objectContaining({
          messages: [userMessage],
        }),
      }),
    )

    client.dispose()
  })

  it('emits a snapshot when messages are cleared', () => {
    const client = createClient()
    client.setMessagesManually([userMessage])
    vi.clearAllMocks()

    client.clear()

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        state: expect.objectContaining({
          messages: [],
        }),
      }),
    )

    client.dispose()
  })

  it('emits a snapshot after reload removes messages after the last user message', async () => {
    const client = createClient({
      connection: createMockConnectionAdapter({
        chunks: createTextChunks('regenerated', 'msg-reload'),
      }),
    })
    client.setMessagesManually([userMessage, assistantMessage])
    vi.clearAllMocks()

    await client.reload()

    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'hook:state-snapshot',
      expect.objectContaining({
        state: expect.objectContaining({
          messages: [userMessage],
        }),
      }),
    )

    client.dispose()
  })

  it('sends live snapshots of a child agent, not the live handle', async () => {
    const at = () => Date.now()
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const connection: ConnectConnectionAdapter = {
      async *connect() {
        yield {
          type: EventType.RUN_STARTED,
          runId: 'run-1',
          threadId: 'thread-1',
          timestamp: at(),
        }
        yield {
          type: EventType.SUBAGENT_STARTED,
          subagentRunId: 'sub-1',
          name: 'researcher',
          timestamp: at(),
        }
        yield {
          type: EventType.TEXT_MESSAGE_START,
          messageId: 'child-msg',
          role: 'assistant',
          timestamp: at(),
          subagentRunId: 'sub-1',
        }
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'child-msg',
          delta: 'notes',
          timestamp: at(),
          subagentRunId: 'sub-1',
        }
        await gate
        yield {
          type: EventType.SUBAGENT_FINISHED,
          subagentRunId: 'sub-1',
          timestamp: at(),
        }
        yield {
          type: EventType.RUN_FINISHED,
          runId: 'run-1',
          threadId: 'thread-1',
          timestamp: at(),
        }
      },
    }
    const client = createClient({ connection })
    vi.clearAllMocks()

    const subagentOf = (call: Array<unknown> | undefined) => {
      const payload = call?.[1]
      const state =
        payload && typeof payload === 'object' && 'state' in payload
          ? payload.state
          : undefined
      const messages =
        state && typeof state === 'object' && 'messages' in state
          ? state.messages
          : undefined
      if (!Array.isArray(messages)) return undefined
      for (const message of messages as Array<UIMessage>) {
        for (const part of message.parts) {
          if (part.type === 'subagent') return part.subagent
        }
      }
      return undefined
    }

    const sending = client.sendMessage('research')
    // The child is still running. Its text already reached the devtools.
    await vi.waitFor(() => {
      const child = subagentOf(
        eventClientMock.emitted('hook:state-snapshot').at(-1),
      )
      expect(child?.status).toBe('running')
      expect(child?.messages[0]?.parts).toEqual([
        { type: 'text', content: 'notes' },
      ])
    })
    const running = subagentOf(
      eventClientMock.emitted('hook:state-snapshot').at(-1),
    )

    release()
    await sending
    await vi.waitFor(() => {
      const child = subagentOf(
        eventClientMock.emitted('hook:state-snapshot').at(-1),
      )
      expect(child?.status).toBe('finished')
    })
    // A copy, not the live handle: the earlier snapshot keeps its status.
    expect(running?.status).toBe('running')
    expect(running).not.toBe(client.getSubagents()[0])

    client.dispose()
  })

  it('emits chat run lifecycle events for hook run tracking', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const client = createClient({
      connection: createRunTrackingAdapter(
        [createTextChunks('tracked', 'msg-run')],
        runContexts,
      ),
    })
    vi.clearAllMocks()

    await client.sendMessage('start')

    const runContext = runContexts[0]
    expect(runContext).toBeDefined()
    expect(eventClientMock.emitted('run:created')).toEqual([
      [
        'run:created',
        expect.objectContaining({
          hookId: 'thread-1',
          threadId: 'thread-1',
          runId: runContext?.runId,
          status: 'created',
        }),
      ],
    ])
    expect(eventClientMock.emitted('run:started')).toEqual([
      [
        'run:started',
        expect.objectContaining({
          hookId: 'thread-1',
          threadId: 'thread-1',
          runId: runContext?.runId,
          status: 'started',
        }),
      ],
    ])
    expect(eventClientMock.emitted('run:completed')).toEqual([
      [
        'run:completed',
        expect.objectContaining({
          hookId: 'thread-1',
          threadId: 'thread-1',
          runId: runContext?.runId,
          status: 'completed',
        }),
      ],
    ])

    client.dispose()
  })

  it('links streamed text and tool events to the current run context', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const adapter = createRunTrackingAdapter(
      [
        [
          textContentChunk({
            messageId: 'msg-text',
            delta: 'h',
          }),
          textContentChunk({
            messageId: 'msg-text',
            delta: 'i',
          }),
          ...createToolCallChunks(
            [{ id: 'call-1', name: 'weather', arguments: '{"city":"Paris"}' }],
            'msg-tool',
          ),
        ],
      ],
      runContexts,
    )
    const client = createClient({ connection: adapter })
    vi.clearAllMocks()

    await client.sendMessage('start')

    const runContext = runContexts[0]
    expect(runContext).toBeDefined()
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'text:chunk:content',
      expect.objectContaining({
        threadId: runContext?.threadId,
        runId: runContext?.runId,
      }),
    )
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'tools:call:updated',
      expect.objectContaining({
        threadId: runContext?.threadId,
        runId: runContext?.runId,
        toolCallId: 'call-1',
      }),
    )

    client.dispose()
  })

  it('uses stream lifecycle run ids when the server emits them', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const adapter = createRunTrackingAdapter(
      [
        [
          runStartedChunk({
            threadId: 'server-thread',
            runId: 'server-run',
          }),
          textContentChunk({
            messageId: 'msg-server',
            delta: 's',
          }),
          runFinishedChunk({
            threadId: 'server-thread',
            runId: 'server-run',
          }),
        ],
      ],
      runContexts,
    )
    const client = createClient({ connection: adapter })
    vi.clearAllMocks()

    await client.sendMessage('start')

    expect(runContexts[0]?.runId).not.toBe('server-run')
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'text:chunk:content',
      expect.objectContaining({
        threadId: 'server-thread',
        runId: 'server-run',
        messageId: 'msg-server',
      }),
    )

    client.dispose()
  })

  it('emits structured output updates and snapshots streamed structured parts', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const finalObject = { title: 'Pasta', servings: 2 }
    const chunks: Array<StreamChunk> = [
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'structured-output.start',
        value: { messageId: 'msg-structured' },
      },
      textContentChunk({
        messageId: 'msg-structured',
        delta: '{"title":"Pasta"',
      }),
      textContentChunk({
        messageId: 'msg-structured',
        delta: ',"servings":2}',
      }),
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'structured-output.complete',
        value: {
          object: finalObject,
          raw: '{"title":"Pasta","servings":2}',
          messageId: 'msg-structured',
        },
      },
    ]
    const client = createClient({
      connection: createRunTrackingAdapter([chunks], runContexts),
    })
    vi.clearAllMocks()

    await client.sendMessage('make recipe')

    expect(eventClientMock.emitted('structured-output:started')).toEqual([
      [
        'structured-output:started',
        expect.objectContaining({
          hookId: 'thread-1',
          clientId: 'thread-1',
          threadId: runContexts[0]?.threadId,
          runId: runContexts[0]?.runId,
          messageId: 'msg-structured',
          status: 'streaming',
        }),
      ],
    ])
    expect(eventClientMock.emitted('structured-output:updated')).toEqual(
      expect.arrayContaining([
        [
          'structured-output:updated',
          expect.objectContaining({
            hookId: 'thread-1',
            clientId: 'thread-1',
            threadId: runContexts[0]?.threadId,
            runId: runContexts[0]?.runId,
            messageId: 'msg-structured',
            status: 'streaming',
            raw: '{"title":"Pasta","servings":2}',
            partial: finalObject,
          }),
        ],
      ]),
    )
    expect(eventClientMock.emitted('structured-output:completed')).toEqual([
      [
        'structured-output:completed',
        expect.objectContaining({
          hookId: 'thread-1',
          clientId: 'thread-1',
          threadId: runContexts[0]?.threadId,
          runId: runContexts[0]?.runId,
          messageId: 'msg-structured',
          status: 'complete',
          raw: '{"title":"Pasta","servings":2}',
          data: finalObject,
        }),
      ],
    ])

    const structuredPart = findStructuredOutputPart(
      latestSnapshotMessages(),
      'msg-structured',
    )
    expect(structuredPart).toEqual(
      expect.objectContaining({
        type: 'structured-output',
        status: 'complete',
        raw: '{"title":"Pasta","servings":2}',
        data: finalObject,
        partial: finalObject,
      }),
    )

    client.dispose()
  })

  it('re-emits memory:* devtools events from a transported memory:state CUSTOM chunk', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const chunks: Array<StreamChunk> = [
      runStartedChunk({ threadId: 'thread-1', runId: 'run-mem' }),
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'memory:state',
        value: {
          scope: { threadId: 'sess-1' },
          adapter: 'in-memory',
          query: 'what is my name?',
          recall: {
            fragmentCount: 2,
            hasTools: false,
            systemPromptChars: 96,
            durationMs: 4,
          },
          snapshot: {
            takenAt: '2026-07-22T00:00:00.000Z',
            data: {
              records: [{ id: 'r1', text: 'name is Jack', kind: 'message' }],
            },
            facts: [{ id: 'r1', text: 'name is Jack', source: 'user' }],
          },
        },
      },
      textContentChunk({
        messageId: 'msg-mem',
        delta: 'Your name is Jack',
      }),
      runFinishedChunk({ threadId: 'thread-1', runId: 'run-mem' }),
    ]
    const client = createClient({
      connection: createRunTrackingAdapter([chunks], runContexts),
    })
    vi.clearAllMocks()

    await client.sendMessage('what is my name?')
    await waitForCondition(
      () => eventClientMock.emitted('memory:snapshot').length > 0,
    )

    expect(eventClientMock.emitted('memory:retrieve:started')).toEqual([
      [
        'memory:retrieve:started',
        expect.objectContaining({
          scope: { threadId: 'sess-1' },
          adapter: 'in-memory',
          query: 'what is my name?',
        }),
      ],
    ])
    expect(eventClientMock.emitted('memory:retrieve:completed')).toEqual([
      [
        'memory:retrieve:completed',
        expect.objectContaining({
          adapter: 'in-memory',
          fragmentCount: 2,
          hasTools: false,
          systemPromptChars: 96,
          durationMs: 4,
        }),
      ],
    ])
    expect(eventClientMock.emitted('memory:snapshot')).toEqual([
      [
        'memory:snapshot',
        expect.objectContaining({
          adapter: 'in-memory',
          takenAt: '2026-07-22T00:00:00.000Z',
          facts: [{ id: 'r1', text: 'name is Jack', source: 'user' }],
        }),
      ],
    ])

    // Replay: a devtools panel opening AFTER the turn requests state; the bridge
    // re-emits the last memory:state so a late-opened panel isn't empty.
    vi.clearAllMocks()
    eventClientMock.dispatch('devtools:request-state', {})
    await waitForCondition(
      () => eventClientMock.emitted('memory:snapshot').length > 0,
    )
    expect(eventClientMock.emitted('memory:retrieve:completed')).toEqual([
      [
        'memory:retrieve:completed',
        expect.objectContaining({ adapter: 'in-memory', fragmentCount: 2 }),
      ],
    ])

    client.dispose()
  })

  it('re-emits compaction started, state, and ended from transported CUSTOM chunks', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const chunks: Array<StreamChunk> = [
      runStartedChunk({ threadId: 'thread-1', runId: 'run-cmp' }),
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'compaction:started',
        value: {
          before: 400,
          messagesBefore: 8,
          reusedCheckpoint: false,
          maxTokens: 400,
          strategyKey: 'evict-oldest:half:maxTokens=400',
        },
      },
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'compaction:state',
        value: {
          before: 400,
          after: 180,
          messagesBefore: 8,
          messagesAfter: 3,
          reusedCheckpoint: false,
          maxTokens: 400,
          strategyKey: 'evict-oldest:half:maxTokens=400',
          dropped: [{ role: 'user', tokens: 40, text: 'old turn' }],
          result: [{ role: 'user', tokens: 10, text: 'omitted' }],
        },
      },
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'compaction:ended',
        value: {
          after: 180,
          messagesAfter: 3,
          reusedCheckpoint: false,
          maxTokens: 400,
          durationMs: 12,
          strategyKey: 'evict-oldest:half:maxTokens=400',
        },
      },
      textContentChunk({
        messageId: 'msg-cmp',
        delta: 'ok',
      }),
      runFinishedChunk({ threadId: 'thread-1', runId: 'run-cmp' }),
    ]
    const client = createClient({
      connection: createRunTrackingAdapter([chunks], runContexts),
    })
    vi.clearAllMocks()

    await client.sendMessage('keep going')
    await waitForCondition(
      () => eventClientMock.emitted('compaction:ended').length > 0,
    )

    expect(eventClientMock.emitted('compaction:started')).toEqual([
      [
        'compaction:started',
        expect.objectContaining({
          before: 400,
          messagesBefore: 8,
          reusedCheckpoint: false,
          maxTokens: 400,
        }),
      ],
    ])
    expect(eventClientMock.emitted('compaction:state')).toEqual([
      [
        'compaction:state',
        expect.objectContaining({
          before: 400,
          after: 180,
          messagesBefore: 8,
          messagesAfter: 3,
          reusedCheckpoint: false,
          maxTokens: 400,
          strategyKey: 'evict-oldest:half:maxTokens=400',
          dropped: [{ role: 'user', tokens: 40, text: 'old turn' }],
          result: [{ role: 'user', tokens: 10, text: 'omitted' }],
        }),
      ],
    ])
    expect(eventClientMock.emitted('compaction:ended')).toEqual([
      [
        'compaction:ended',
        expect.objectContaining({
          after: 180,
          messagesAfter: 3,
          durationMs: 12,
        }),
      ],
    ])

    vi.clearAllMocks()
    eventClientMock.dispatch('devtools:request-state', {})
    await waitForCondition(
      () => eventClientMock.emitted('compaction:ended').length > 0,
    )
    expect(eventClientMock.emitted('compaction:started')).toEqual([
      ['compaction:started', expect.objectContaining({ before: 400 })],
    ])
    expect(eventClientMock.emitted('compaction:state')).toEqual([
      ['compaction:state', expect.objectContaining({ after: 180 })],
    ])
    expect(eventClientMock.emitted('compaction:ended')).toEqual([
      ['compaction:ended', expect.objectContaining({ durationMs: 12 })],
    ])

    client.dispose()
  })

  it('re-emits skills:snapshot from a transported skills:state CUSTOM chunk', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const chunks: Array<StreamChunk> = [
      runStartedChunk({ threadId: 'thread-1', runId: 'run-skills' }),
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'skills:state',
        value: {
          catalog: [
            { name: 'pirate-speak', description: 'talk like a pirate' },
          ],
          activated: [],
        },
      },
      textContentChunk({
        messageId: 'msg-skills',
        delta: 'Ahoy',
      }),
      runFinishedChunk({ threadId: 'thread-1', runId: 'run-skills' }),
    ]
    const client = createClient({
      connection: createRunTrackingAdapter([chunks], runContexts),
    })
    vi.clearAllMocks()

    await client.sendMessage('talk like a pirate')
    await waitForCondition(
      () => eventClientMock.emitted('skills:snapshot').length > 0,
    )

    expect(eventClientMock.emitted('skills:snapshot')).toEqual([
      [
        'skills:snapshot',
        expect.objectContaining({
          catalog: [
            { name: 'pirate-speak', description: 'talk like a pirate' },
          ],
          activated: [],
        }),
      ],
    ])

    vi.clearAllMocks()
    eventClientMock.dispatch('devtools:request-state', {})
    await waitForCondition(
      () => eventClientMock.emitted('skills:snapshot').length > 0,
    )
    expect(eventClientMock.emitted('skills:snapshot')).toEqual([
      [
        'skills:snapshot',
        expect.objectContaining({
          catalog: [
            { name: 'pirate-speak', description: 'talk like a pirate' },
          ],
        }),
      ],
    ])

    client.dispose()
  })

  describe('mcp:state', () => {
    function mcpStateChunk(
      runId: string,
      ...servers: Array<MCPServerSnapshot>
    ): Extract<StreamChunk, { type: 'CUSTOM' }> {
      return {
        type: EventType.CUSTOM,
        timestamp: Date.now(),
        name: 'mcp:state',
        value: { type: 'tanstack.ai.mcp', runId, servers },
      }
    }

    function latestServers() {
      const payload = eventClientMock.emitted('mcp:snapshot').at(-1)?.[1] as
        | { servers: Array<MCPServerSnapshot> }
        | undefined
      return payload?.servers
    }

    const docs = { prefix: 'docs', tools: [{ name: 'docs_search' }] }

    it('passes app-defined mcp:state events through even when they contain servers', async () => {
      const onCustomEvent = vi.fn()
      const value = { servers: [docs] }
      const client = createClient({
        onCustomEvent,
        connection: createRunTrackingAdapter(
          [
            [
              runStartedChunk({ threadId: 'thread-1', runId: 'run-1' }),
              {
                type: EventType.CUSTOM,
                name: 'mcp:state',
                value,
                timestamp: Date.now(),
              },
              runFinishedChunk({ threadId: 'thread-1', runId: 'run-1' }),
            ],
          ],
          [],
        ),
      })
      await client.sendMessage('hi')
      expect(onCustomEvent).toHaveBeenCalledWith(
        'mcp:state',
        value,
        expect.anything(),
      )
      expect(latestServers()).toEqual([])
      client.dispose()
    })

    it('re-emits it as mcp:snapshot, replays it, and hides it from the app', async () => {
      const onCustomEvent = vi.fn()
      const client = createClient({
        onCustomEvent,
        connection: createRunTrackingAdapter(
          [
            [
              runStartedChunk({ threadId: 'thread-1', runId: 'run-1' }),
              mcpStateChunk('run-1', docs),
              textContentChunk({ messageId: 'msg-1', delta: 'Hi' }),
              runFinishedChunk({ threadId: 'thread-1', runId: 'run-1' }),
            ],
          ],
          [],
        ),
      })

      await client.sendMessage('hi')
      expect(eventClientMock.emitted('mcp:snapshot').at(-1)).toEqual([
        'mcp:snapshot',
        expect.objectContaining({ hookId: 'thread-1', servers: [docs] }),
      ])
      expect(onCustomEvent).not.toHaveBeenCalled()

      vi.clearAllMocks()
      eventClientMock.dispatch('devtools:request-state', {})
      await waitForCondition(() => latestServers() !== undefined)
      expect(latestServers()).toEqual([docs])
      expect(eventClientMock.emitted('mcp:snapshot').at(-1)?.[1]).toMatchObject(
        { runId: 'run-1' },
      )

      client.dispose()
    })

    it('shows the servers of every agent of the last run', async () => {
      const files = { prefix: 'files', agent: 'coder', tools: [] }
      const web = { prefix: 'web', agent: 'researcher', tools: [] }
      // Two nested subagents can have the same name.
      const git = { prefix: 'git', agent: 'coder', tools: [] }
      const client = createClient({
        connection: createRunTrackingAdapter(
          [
            [
              runStartedChunk({ threadId: 'thread-1', runId: 'run-1' }),
              {
                type: EventType.SUBAGENT_STARTED,
                subagentRunId: 'child-1',
                name: 'coder',
                timestamp: Date.now(),
              },
              { ...mcpStateChunk('one', files), subagentRunId: 'child-1' },
              {
                type: EventType.SUBAGENT_STARTED,
                subagentRunId: 'child-2',
                name: 'coder',
                timestamp: Date.now(),
              },
              { ...mcpStateChunk('two', git), subagentRunId: 'child-2' },
              {
                type: EventType.SUBAGENT_STARTED,
                subagentRunId: 'child-3',
                name: 'researcher',
                timestamp: Date.now(),
              },
              { ...mcpStateChunk('three', web), subagentRunId: 'child-3' },
              // The agent loop sends one of these after each tool step.
              runFinishedChunk({ threadId: 'thread-1', runId: 'run-1' }),
              {
                ...mcpStateChunk('three', { ...web, error: 'fetch failed' }),
                subagentRunId: 'child-3',
              },
              // A handoff to the main agent starts the same run again.
              runStartedChunk({ threadId: 'thread-1', runId: 'run-1' }),
              mcpStateChunk('run-1', docs),
            ],
            [
              runStartedChunk({ threadId: 'thread-1', runId: 'run-2' }),
              mcpStateChunk('run-2', docs),
              mcpStateChunk('run-1', files),
              { ...mcpStateChunk('three', web), subagentRunId: 'child-3' },
              runFinishedChunk({ threadId: 'thread-1', runId: 'run-2' }),
            ],
            [
              runStartedChunk({ threadId: 'thread-1', runId: 'run-3' }),
              textContentChunk({ messageId: 'msg-3', delta: 'No MCP' }),
              runFinishedChunk({ threadId: 'thread-1', runId: 'run-3' }),
            ],
          ],
          [],
        ),
      })

      await client.sendMessage('first')
      expect(latestServers()).toEqual([
        files,
        git,
        { ...web, error: 'fetch failed' },
        docs,
      ])

      await client.sendMessage('second')
      expect(latestServers()).toEqual([docs])

      await client.sendMessage('third')
      expect(latestServers()).toEqual([])

      client.dispose()
    })

    it('leaves the list to a newer client on the same thread', async () => {
      const older = createClient({
        connection: createRunTrackingAdapter(
          [
            [
              runStartedChunk({ threadId: 'thread-1', runId: 'run-1' }),
              mcpStateChunk('run-1', docs),
              runFinishedChunk({ threadId: 'thread-1', runId: 'run-1' }),
            ],
          ],
          [],
        ),
      })
      const newer = createClient({
        connection: createRunTrackingAdapter(
          [
            [
              runStartedChunk({ threadId: 'thread-1', runId: 'run-2' }),
              runFinishedChunk({ threadId: 'thread-1', runId: 'run-2' }),
            ],
          ],
          [],
        ),
      })

      await older.sendMessage('hi')
      expect(latestServers()).toBeUndefined()

      // The tab can still show the servers of the older client.
      await newer.sendMessage('hi')
      expect(latestServers()).toEqual([])

      older.dispose()
      newer.dispose()
    })
  })

  it('batches structured output update events while preserving final state', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const finalObject = { title: 'Pasta', servings: 2 }
    const raw = JSON.stringify(finalObject)
    const chunks: Array<StreamChunk> = [
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'structured-output.start',
        value: { messageId: 'msg-structured-batched' },
      },
      ...Array.from(raw).map((character) =>
        textContentChunk({
          messageId: 'msg-structured-batched',
          delta: character,
        }),
      ),
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'structured-output.complete',
        value: {
          object: finalObject,
          raw,
          messageId: 'msg-structured-batched',
        },
      },
    ]
    const client = createClient({
      connection: createRunTrackingAdapter([chunks], runContexts),
    })
    vi.clearAllMocks()

    await client.sendMessage('make recipe')

    const updateEvents = eventClientMock.emitted('structured-output:updated')
    expect(updateEvents).toHaveLength(3)
    expect(updateEvents.map(([, payload]) => payload)).toEqual([
      expect.objectContaining({
        messageId: 'msg-structured-batched',
        raw: raw.slice(0, 12),
        delta: raw.slice(0, 12),
      }),
      expect.objectContaining({
        messageId: 'msg-structured-batched',
        raw: raw.slice(0, 24),
        delta: raw.slice(12, 24),
      }),
      expect.objectContaining({
        messageId: 'msg-structured-batched',
        raw,
        delta: raw.slice(24),
        partial: finalObject,
      }),
    ])
    expect(eventClientMock.emitted('structured-output:completed')).toEqual([
      [
        'structured-output:completed',
        expect.objectContaining({
          messageId: 'msg-structured-batched',
          status: 'complete',
          raw,
          data: finalObject,
        }),
      ],
    ])

    const structuredPart = findStructuredOutputPart(
      latestSnapshotMessages(),
      'msg-structured-batched',
    )
    expect(structuredPart).toEqual(
      expect.objectContaining({
        type: 'structured-output',
        status: 'complete',
        raw,
        data: finalObject,
        partial: finalObject,
      }),
    )

    client.dispose()
  })

  it('emits structured output completion without streamed deltas', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const finalObject = { title: 'Risotto', servings: 4 }
    const chunks: Array<StreamChunk> = [
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'structured-output.start',
        value: { messageId: 'msg-structured-terminal' },
      },
      {
        type: EventType.CUSTOM,
        metadata: { tanstack: { model: 'test' } },
        timestamp: Date.now(),
        name: 'structured-output.complete',
        value: {
          object: finalObject,
          messageId: 'msg-structured-terminal',
        },
      },
    ]
    const client = createClient({
      connection: createRunTrackingAdapter([chunks], runContexts),
    })
    vi.clearAllMocks()

    await client.sendMessage('make risotto')

    expect(eventClientMock.emitted('structured-output:completed')).toEqual([
      [
        'structured-output:completed',
        expect.objectContaining({
          hookId: 'thread-1',
          clientId: 'thread-1',
          threadId: runContexts[0]?.threadId,
          runId: runContexts[0]?.runId,
          messageId: 'msg-structured-terminal',
          status: 'complete',
          raw: JSON.stringify(finalObject),
          data: finalObject,
        }),
      ],
    ])

    const structuredPart = findStructuredOutputPart(
      latestSnapshotMessages(),
      'msg-structured-terminal',
    )
    expect(structuredPart).toEqual(
      expect.objectContaining({
        type: 'structured-output',
        status: 'complete',
        raw: JSON.stringify(finalObject),
        data: finalObject,
        partial: finalObject,
      }),
    )

    client.dispose()
  })

  it('preserves structured output parts across multiple chat turns', async () => {
    const runContexts: Array<RunAgentInputContext> = []
    const firstObject = { title: 'Pasta', servings: 2 }
    const secondObject = { title: 'Soup', servings: 3 }
    const client = createClient({
      connection: createRunTrackingAdapter(
        [
          [
            {
              type: EventType.CUSTOM,
              metadata: { tanstack: { model: 'test' } },
              timestamp: Date.now(),
              name: 'structured-output.start',
              value: { messageId: 'msg-structured-first' },
            },
            {
              type: EventType.CUSTOM,
              metadata: { tanstack: { model: 'test' } },
              timestamp: Date.now(),
              name: 'structured-output.complete',
              value: {
                object: firstObject,
                messageId: 'msg-structured-first',
              },
            },
          ],
          [
            {
              type: EventType.CUSTOM,
              metadata: { tanstack: { model: 'test' } },
              timestamp: Date.now(),
              name: 'structured-output.start',
              value: { messageId: 'msg-structured-second' },
            },
            textContentChunk({
              messageId: 'msg-structured-second',
              delta: '{"title":"Soup","servings":3}',
            }),
            {
              type: EventType.CUSTOM,
              metadata: { tanstack: { model: 'test' } },
              timestamp: Date.now(),
              name: 'structured-output.complete',
              value: {
                object: secondObject,
                raw: JSON.stringify(secondObject),
                messageId: 'msg-structured-second',
              },
            },
          ],
        ],
        runContexts,
      ),
    })
    vi.clearAllMocks()

    await client.sendMessage('make pasta')
    await client.sendMessage('make soup')

    const messages = latestSnapshotMessages()
    expect(findStructuredOutputPart(messages, 'msg-structured-first')).toEqual(
      expect.objectContaining({
        type: 'structured-output',
        status: 'complete',
        data: firstObject,
      }),
    )
    expect(findStructuredOutputPart(messages, 'msg-structured-second')).toEqual(
      expect.objectContaining({
        type: 'structured-output',
        status: 'complete',
        data: secondObject,
      }),
    )
    expect(eventClientMock.emitted('structured-output:completed')).toHaveLength(
      2,
    )

    client.dispose()
  })

  it.each(['execution', 'validation'])(
    'drops the tool result when clear interrupts %s',
    async (phase) => {
      let start!: () => void
      let release!: () => void
      const started = new Promise<void>((resolve) => {
        start = resolve
      })
      const pending = new Promise<void>((resolve) => {
        release = resolve
      })
      const tool = toolDefinition({
        name: 'lookup',
        description: 'Look up a value',
        outputSchema: z.string().refine(async () => {
          start()
          await pending
          return true
        }),
      }).client(async (_input, ctx) => {
        if (phase === 'execution') {
          start()
          await pending
          ctx?.abortSignal?.throwIfAborted()
        }
        return 'ok'
      })
      const client = createClient({
        connection: createRunTrackingAdapter(
          [
            createToolCallChunks([
              { id: 'one', name: 'lookup', arguments: '{}' },
            ]),
          ],
          [],
        ),
        tools: [tool],
      })
      const done = client.sendMessage('go')
      await started
      client.clear()
      release()
      await done
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(eventClientMock.emitted('tools:result:added')).toHaveLength(0)
      client.dispose()
    },
  )

  it('keeps delayed client tool results linked to their original run context', async () => {
    let resolveTool!: (output: unknown) => void
    let markToolStarted!: () => void
    const toolStarted = new Promise<void>((resolve) => {
      markToolStarted = resolve
    })
    const toolOutput = new Promise<unknown>((resolve) => {
      resolveTool = resolve
    })
    const runContexts: Array<RunAgentInputContext> = []
    const adapter = createRunTrackingAdapter(
      [
        createToolCallChunks([
          { id: 'call-1', name: 'delayed_tool', arguments: '{}' },
        ]),
        createTextChunks('new run', 'msg-2'),
      ],
      runContexts,
    )
    const delayedTool = toolDefinition({
      name: 'delayed_tool',
      description: 'Delayed tool',
    }).client(async () => {
      markToolStarted()
      return toolOutput
    })
    const client = createClient({
      connection: adapter,
      tools: [delayedTool],
    })
    vi.clearAllMocks()

    const firstRun = client.sendMessage('first')
    await toolStarted
    client.stop()
    const secondRun = client.sendMessage('second')
    await waitForCondition(() => runContexts.length === 2)

    resolveTool({ ok: true })
    await Promise.allSettled([firstRun, secondRun])

    expect(runContexts[0]?.runId).not.toBe(runContexts[1]?.runId)
    expect(aiEventClient.emit).toHaveBeenCalledWith(
      'tools:result:added',
      expect.objectContaining({
        threadId: runContexts[0]?.threadId,
        runId: runContexts[0]?.runId,
        toolCallId: 'call-1',
        toolName: 'delayed_tool',
      }),
    )
    expect(aiEventClient.emit).not.toHaveBeenCalledWith(
      'tools:result:added',
      expect.objectContaining({
        runId: runContexts[1]?.runId,
        toolCallId: 'call-1',
      }),
    )

    client.dispose()
  })
})
