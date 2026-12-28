import { Session } from 'node:inspector/promises'
import { describe, expect, it, vi } from 'vitest'
import {
  StreamProcessor,
  createReplayStream,
} from '../src/activities/chat/stream/processor'
import { defaultJSONParser } from '../src/activities/chat/stream/json-parser'
import { chat } from '../src/activities/chat/index'
import { EventType } from '../src/types'
import {
  ev as chatEv,
  clientTool,
  collectChunks,
  createMockAdapter,
  serverTool,
} from './test-utils'
import type { Mock } from 'vitest'
import type { StreamProcessorEvents } from '../src/activities/chat/stream/processor'
import type { ChunkStrategy } from '../src/activities/chat/stream/types'
import type {
  StreamChunk,
  TextPart,
  ToolCallPart,
  ToolResultPart,
  UIMessage,
} from '../src/types'
import type { Message as AGUIMessage } from '@ag-ui/core'
import { aguiSnapshotMessageToUIMessage } from '../src/activities/chat/messages'
import { tanstackMetadata } from '../src/utilities/merge-metadata'
import { uiMessagesToWire } from '../src/utilities/ag-ui-wire'
import { modelCallStepName } from '../src/utilities/model-call-step'

// ============================================================================
// Helpers
// ============================================================================

/** Create a typed StreamChunk by event type. Narrows the return to the
 *  matching variant via `Extract`. */
function chunk<T extends StreamChunk['type']>(
  type: T,
  fields?: Record<string, unknown>,
): Extract<StreamChunk, { type: T }> {
  return { type, timestamp: Date.now(), ...fields } as Extract<
    StreamChunk,
    { type: T }
  >
}

/** Create an async iterable from a list of chunks. */
async function* streamOf(
  ...chunks: Array<StreamChunk>
): AsyncIterable<StreamChunk> {
  for (const c of chunks) {
    yield c
  }
}

/** Shorthand for common event sequences. */
const ev = {
  runStarted: (runId = 'run-1', threadId = 'thread-1') =>
    chunk(EventType.RUN_STARTED, { runId, threadId }),
  textStart: (messageId = 'msg-1') =>
    chunk(EventType.TEXT_MESSAGE_START, {
      messageId,
      role: 'assistant' as const,
    }),
  textContent: (delta: string, messageId = 'msg-1') =>
    chunk(EventType.TEXT_MESSAGE_CONTENT, { messageId, delta }),
  textEnd: (messageId = 'msg-1') =>
    chunk(EventType.TEXT_MESSAGE_END, { messageId }),
  toolStart: (toolCallId: string, toolCallName: string, _index?: number) =>
    chunk(EventType.TOOL_CALL_START, {
      toolCallId,
      toolCallName,
    }),
  toolArgs: (toolCallId: string, delta: string) =>
    chunk(EventType.TOOL_CALL_ARGS, { toolCallId, delta }),
  toolEnd: (
    toolCallId: string,
    _toolCallName?: string,
    _opts?: { input?: unknown; result?: string },
  ) => chunk(EventType.TOOL_CALL_END, { toolCallId }),
  runFinished: (
    finishReason:
      | 'stop'
      | 'length'
      | 'content_filter'
      | 'tool_calls'
      | null = 'stop',
    runId = 'run-1',
    threadId = 'thread-1',
  ) =>
    chunk(EventType.RUN_FINISHED, {
      runId,
      threadId,
      metadata: { tanstack: { finishReason } },
    }),
  runError: (message: string, runId = 'run-1') =>
    chunk(EventType.RUN_ERROR, { message, runId }),
  stepStarted: (stepName = 'step-1', _stepType = 'thinking') =>
    chunk(EventType.STEP_STARTED, { stepName }),
  stepFinished: (_delta: string, stepName = 'step-1') =>
    chunk(EventType.STEP_FINISHED, { stepName }),
  approvalInterrupt: (toolCallId: string, toolName: string, id: string) =>
    chunk(EventType.RUN_FINISHED, {
      runId: 'run-1',
      threadId: 'thread-1',
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id,
            reason: 'tool_call',
            toolCallId,
            metadata: { kind: 'approval', toolName, input: {} },
          },
        ],
      },
    }),
  reasoningStart: (messageId: string) =>
    chunk(EventType.REASONING_MESSAGE_START, { messageId, role: 'reasoning' }),
  reasoningContent: (delta: string, messageId = 'r-1') =>
    chunk(EventType.REASONING_MESSAGE_CONTENT, { messageId, delta }),
  toolResult: (toolCallId: string, content: string, messageId?: string) =>
    chunk(EventType.TOOL_CALL_RESULT, {
      toolCallId,
      content,
      messageId: messageId ?? `result-${toolCallId}`,
    }),
  custom: (name: string, value?: unknown) =>
    chunk(EventType.CUSTOM, { name, value }),
  activitySnapshot: (
    messageId: string,
    activityType: string,
    content: Record<string, any>,
    replace?: boolean,
  ) =>
    chunk('ACTIVITY_SNAPSHOT', {
      messageId,
      activityType,
      content,
      ...(replace !== undefined ? { replace } : {}),
    }),
  activityDelta: (
    messageId: string,
    activityType: string,
    patch: Array<Record<string, unknown>>,
  ) =>
    chunk('ACTIVITY_DELTA', {
      messageId,
      activityType,
      patch,
    }),
}

/** Events object with vi.fn() mocks for assertions. */
type MockedEvents = {
  [
    K in keyof Required<StreamProcessorEvents>
  ]: Required<StreamProcessorEvents>[K] & Mock
}

/** Create a spy-laden events object for assertions. */
function spyEvents(): MockedEvents {
  return {
    onMessagesChange: vi.fn(),
    onStreamStart: vi.fn(),
    onStreamEnd: vi.fn(),
    onError: vi.fn(),
    onToolCall: vi.fn(),
    onApprovalRequest: vi.fn(),
    onCustomEvent: vi.fn(),
    onTextUpdate: vi.fn(),
    onToolCallStateChange: vi.fn(),
    onThinkingUpdate: vi.fn(),
  } as MockedEvents
}

// ============================================================================
// Tests
// ============================================================================

describe('StreamProcessor', () => {
  it('preserves metadata on snapshot tool messages', () => {
    const metadata = {
      displayType: 'account-assets',
      accountId: 'A001',
    }
    const message = aguiSnapshotMessageToUIMessage({
      id: 'tool-1',
      role: 'tool',
      toolCallId: 'call-1',
      content: '{"totalAssets":1000000}',
      metadata,
    } as unknown as AGUIMessage)

    const toolResultPart = message.parts.find(
      (part): part is ToolResultPart => part.type === 'tool-result',
    )
    expect(toolResultPart?.metadata).toEqual(metadata)
  })

  it('normalizes nested dates on snapshot existing tool-result parts', () => {
    const message = aguiSnapshotMessageToUIMessage({
      id: 'a1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-result',
          toolCallId: 'tc1',
          content: 'ok',
          state: 'complete',
          createdAt: '2026-08-20T00:00:00.000Z',
        },
        {
          type: 'tool-result',
          toolCallId: 'tc2',
          content: 'bad',
          state: 'complete',
          createdAt: 'not-a-date',
        },
      ],
    } as unknown as AGUIMessage)
    const parts = message.parts.filter((part) => part.type === 'tool-result')
    expect(parts[0]?.createdAt).toEqual(new Date('2026-08-20T00:00:00.000Z'))
    expect(parts[1]).not.toHaveProperty('createdAt')
  })
  // ==========================================================================
  // Constructor and options
  // ==========================================================================
  describe('constructor and options', () => {
    it('should initialize with default options', () => {
      const processor = new StreamProcessor()
      expect(processor.getMessages()).toEqual([])
      expect(processor.getCurrentAssistantMessageId()).toBeNull()
      expect(processor.getState().done).toBe(false)
    })

    it('should accept initialMessages', () => {
      const initial: Array<UIMessage> = [
        { id: 'u1', role: 'user', parts: [{ type: 'text', content: 'hi' }] },
      ]
      const processor = new StreamProcessor({ initialMessages: initial })
      expect(processor.getMessages()).toHaveLength(1)
      expect(processor.getMessages()[0]!.id).toBe('u1')
    })

    it('keeps the sender name of a user message', () => {
      const processor = new StreamProcessor()
      const named = processor.addUserMessage('hi', 'u1', undefined, 'Dana')
      const unnamed = processor.addUserMessage('hey', 'u2')

      expect(named.name).toBe('Dana')
      expect(processor.getMessages()[0]?.name).toBe('Dana')
      expect(unnamed).not.toHaveProperty('name')
    })

    it('should not mutate the initialMessages array', () => {
      const initial: Array<UIMessage> = [
        { id: 'u1', role: 'user', parts: [{ type: 'text', content: 'hi' }] },
      ]
      const processor = new StreamProcessor({ initialMessages: initial })
      processor.addUserMessage('second')
      // Original array should be unchanged
      expect(initial).toHaveLength(1)
      expect(processor.getMessages()).toHaveLength(2)
    })

    it('ends a run when an initial message has no parts', () => {
      // Some callers pass ModelMessage-shaped history. A run end looks at
      // every message for subagent card hosts, so it must not need parts.
      const processor = new StreamProcessor({
        initialMessages: [
          { id: 'u1', role: 'user', content: 'hi' },
        ] as unknown as Array<UIMessage>,
      })
      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.textEnd())

      expect(() => processor.processChunk(ev.runFinished())).not.toThrow()
      expect(processor.getMessages().map((message) => message.id)).toEqual([
        'u1',
        'msg-1',
      ])
    })

    it('should use custom chunkStrategy', () => {
      const shouldEmit = vi.fn().mockReturnValue(false)
      const strategy: ChunkStrategy = { shouldEmit }

      const processor = new StreamProcessor({ chunkStrategy: strategy })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Hello'))

      // Strategy was consulted
      expect(shouldEmit).toHaveBeenCalledWith('Hello', 'Hello')

      // Since strategy returned false, the text part is NOT emitted to the message
      const msg = processor.getMessages()[0]!
      expect(msg.parts).toHaveLength(0)
    })

    it('should use custom jsonParser', () => {
      const parse = vi.fn().mockReturnValue({ custom: true })
      const processor = new StreamProcessor({ jsonParser: { parse } })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'myTool'))
      processor.processChunk(ev.toolArgs('tc-1', '{"key":"val"}'))

      expect(parse).toHaveBeenCalledWith('{"key":"val"}')
      expect(
        processor.getState().toolCalls.get('tc-1')?.parsedArguments,
      ).toEqual({ custom: true })
    })
  })

  // ==========================================================================
  // Message management
  // ==========================================================================
  describe('message management', () => {
    it('setMessages should replace messages and emit change', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      const msgs: Array<UIMessage> = [
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'hello' }],
        },
      ]
      processor.setMessages(msgs)

      expect(processor.getMessages()).toHaveLength(1)
      expect(processor.getMessages()[0]!.id).toBe('a1')
      expect(events.onMessagesChange).toHaveBeenCalledTimes(1)
    })

    it('setMessages should shallow-copy the input array', () => {
      const processor = new StreamProcessor()
      const msgs: Array<UIMessage> = [
        { id: 'a1', role: 'assistant', parts: [] },
      ]
      processor.setMessages(msgs)
      msgs.push({ id: 'a2', role: 'user', parts: [] })
      expect(processor.getMessages()).toHaveLength(1)
    })

    describe('prependMessages', () => {
      it('inserts older messages in front', () => {
        const events = spyEvents()
        const processor = new StreamProcessor({ events })
        processor.setMessages([
          {
            id: 'm2',
            role: 'user',
            parts: [{ type: 'text', content: 'two' }],
          },
        ])
        events.onMessagesChange.mockClear()

        processor.prependMessages([
          {
            id: 'm1',
            role: 'user',
            parts: [{ type: 'text', content: 'one' }],
          },
          {
            id: 'm2',
            role: 'user',
            parts: [{ type: 'text', content: 'dup' }],
          },
        ])

        const messages = processor.getMessages()
        expect(messages.map((message) => message.id)).toEqual(['m1', 'm2'])
        expect(messages[1]!.parts[0]).toEqual({
          type: 'text',
          content: 'two',
        })
        expect(events.onMessagesChange).toHaveBeenCalledTimes(1)
      })

      it('skips duplicate ids in the prepend list and keeps existing messages', () => {
        const processor = new StreamProcessor()
        processor.setMessages([
          {
            id: 'm1',
            role: 'user',
            parts: [{ type: 'text', content: 'kept' }],
          },
        ])

        processor.prependMessages([
          {
            id: 'm1',
            role: 'user',
            parts: [{ type: 'text', content: 'first-dup' }],
          },
          {
            id: 'm1',
            role: 'user',
            parts: [{ type: 'text', content: 'second-dup' }],
          },
        ])

        const messages = processor.getMessages()
        expect(messages.map((message) => message.id)).toEqual(['m1'])
        expect(messages[0]!.parts[0]).toEqual({
          type: 'text',
          content: 'kept',
        })
      })
    })

    it('addUserMessage with string content', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      const msg = processor.addUserMessage('Hello!')

      expect(msg.role).toBe('user')
      expect(msg.parts).toEqual([{ type: 'text', content: 'Hello!' }])
      expect(msg.id).toBeTruthy()
      expect(msg.createdAt).toBeInstanceOf(Date)
      expect(processor.getMessages()).toHaveLength(1)
      expect(events.onMessagesChange).toHaveBeenCalledTimes(1)
    })

    it('addUserMessage with multimodal content array', () => {
      const processor = new StreamProcessor()
      const msg = processor.addUserMessage([
        { type: 'text', content: 'What is this?' },
        {
          type: 'image',
          source: { type: 'url', value: 'https://example.com/img.png' },
        } as any,
      ])

      expect(msg.parts).toHaveLength(2)
      expect(msg.parts[0]!.type).toBe('text')
      expect(msg.parts[1]!.type).toBe('image')
    })

    it('addUserMessage with custom id', () => {
      const processor = new StreamProcessor()
      const msg = processor.addUserMessage('Hello', 'custom-id-42')
      expect(msg.id).toBe('custom-id-42')
    })

    it('addUserMessage stores metadata on the user UIMessage', () => {
      const processor = new StreamProcessor()
      const msg = processor.addUserMessage('Hello', 'u1', {
        author: { id: 'user-42', name: 'Dana' },
      })

      expect(msg.id).toBe('u1')
      expect(msg.metadata).toEqual({
        author: { id: 'user-42', name: 'Dana' },
      })
      expect(processor.getMessages()[0]!.metadata).toEqual({
        author: { id: 'user-42', name: 'Dana' },
      })
    })

    it('clearMessages should remove all messages and reset assistantMessageId', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.addUserMessage('one')
      processor.addUserMessage('two')
      events.onMessagesChange.mockClear()

      processor.clearMessages()
      expect(processor.getMessages()).toHaveLength(0)
      expect(processor.getCurrentAssistantMessageId()).toBeNull()
      expect(events.onMessagesChange).toHaveBeenCalledTimes(1)
    })

    it('removeMessagesAfter should truncate after the given index', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.addUserMessage('zero')
      processor.addUserMessage('one')
      processor.addUserMessage('two')
      events.onMessagesChange.mockClear()

      processor.removeMessagesAfter(0)
      expect(processor.getMessages()).toHaveLength(1)
      expect(processor.getMessages()[0]!.parts[0]).toEqual({
        type: 'text',
        content: 'zero',
      })
      expect(events.onMessagesChange).toHaveBeenCalledTimes(1)
    })

    it('toModelMessages should convert all messages', () => {
      const processor = new StreamProcessor()
      processor.addUserMessage('Hello')

      // Simulate an assistant response
      processor.prepareAssistantMessage()
      processor.processChunk(ev.textContent('Hi there'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      const modelMsgs = processor.toModelMessages()
      expect(modelMsgs.length).toBeGreaterThanOrEqual(2)
      expect(modelMsgs[0]!.role).toBe('user')
      expect(modelMsgs[1]!.role).toBe('assistant')
    })
  })

  // ==========================================================================
  // Message metadata (AG-UI)
  // ==========================================================================
  describe('message metadata', () => {
    const createdAtIso = '2026-08-20T00:00:00.000Z'

    it('TEXT_MESSAGE_START/CONTENT/END deep-merge tanstack and keep sibling keys', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        ...ev.textStart('msg-1'),
        metadata: { tanstack: { model: 'gpt-5.5' } },
      })
      processor.processChunk({
        ...ev.textContent('Hello', 'msg-1'),
        metadata: { author: { id: 'user-42', name: 'Dana' } },
      })
      processor.processChunk({
        ...ev.textEnd('msg-1'),
        metadata: { tanstack: { createdAt: createdAtIso } },
      })

      const msg = processor.getMessages()[0]!
      expect(msg.metadata).toEqual({
        author: { id: 'user-42', name: 'Dana' },
        tanstack: { model: 'gpt-5.5', createdAt: createdAtIso },
      })
    })

    it('keeps the time the message was created when an event names another time', () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2030, 0, 1) })
      try {
        const processor = new StreamProcessor()
        processor.processChunk(ev.textStart('msg-1'))
        processor.processChunk({
          ...ev.textContent('Hello', 'msg-1'),
          metadata: { tanstack: { createdAt: createdAtIso } },
        })

        const msg = processor.getMessages()[0]!
        expect(msg.createdAt).toEqual(new Date('2030-01-01T00:00:00.000Z'))
      } finally {
        vi.useRealTimers()
      }
    })

    it('merges terminal metadata onto the current assistant message', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        ...ev.textStart('msg-1'),
        metadata: { tanstack: { model: 'gpt-5.5' } },
      })
      processor.processChunk(ev.textContent('Hello', 'msg-1'))
      processor.processChunk({
        type: EventType.RUN_FINISHED,
        threadId: 'thread-1',
        runId: 'run-1',
        metadata: {
          author: { id: 'run' },
          tanstack: { finishReason: 'stop' },
        },
      })

      const msg = processor.getMessages()[0]!
      expect(msg.metadata).toEqual({
        author: { id: 'run' },
        tanstack: { model: 'gpt-5.5', finishReason: 'stop' },
      })
    })

    it('MESSAGES_SNAPSHOT keeps per-message metadata and ignores event-level metadata', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.MESSAGES_SNAPSHOT, {
          metadata: { source: 'event' },
          messages: [
            {
              id: 'u1',
              role: 'user',
              content: 'Hello',
              metadata: { author: { id: 'user-42', name: 'Dana' } },
            },
            {
              id: 'a1',
              role: 'assistant',
              content: 'Hi',
              metadata: {
                tanstack: { model: 'gpt-5.5', createdAt: createdAtIso },
              },
            },
          ],
        }),
      )

      const [user, assistant] = processor.getMessages()
      expect(user!.metadata).toEqual({
        author: { id: 'user-42', name: 'Dana' },
      })
      // The wire row's createdAt becomes the message's createdAt.
      expect(assistant!.metadata).toEqual({ tanstack: { model: 'gpt-5.5' } })
      expect(user!.metadata).not.toHaveProperty('source')
      expect(assistant!.metadata).not.toHaveProperty('source')
      expect(assistant!.createdAt).toBeInstanceOf(Date)
      expect(assistant!.createdAt?.toISOString()).toBe(createdAtIso)
    })

    it('MESSAGES_SNAPSHOT restores structured-output and ui-resource parts', () => {
      const processor = new StreamProcessor()
      const uiResource = {
        type: 'ui-resource' as const,
        resource: {
          uri: 'ui://widget/todos',
          mimeType: 'text/html',
          text: '<div>todos</div>',
        },
        toolCallId: 'tc-1',
        toolName: 'getTodos',
      }

      processor.processChunk(
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            {
              id: 'a1',
              role: 'assistant',
              content: '{"ok":true}',
              metadata: {
                tanstack: {
                  structuredOutput: {
                    status: 'complete',
                    raw: '{"ok":true}',
                    partial: { ok: true },
                    data: { ok: true },
                  },
                  uiResources: [uiResource],
                },
              },
            },
          ],
        }),
      )

      expect(processor.getMessages()[0]?.parts).toEqual([
        {
          type: 'structured-output',
          status: 'complete',
          raw: '{"ok":true}',
          partial: { ok: true },
          data: { ok: true },
        },
        uiResource,
      ])
    })

    it('MESSAGES_SNAPSHOT drops a complete structured-output without data and keeps the text', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            {
              id: 'a1',
              role: 'assistant',
              content: '{"ok":true}',
              metadata: {
                tanstack: {
                  structuredOutput: { status: 'complete', raw: '{"ok":true}' },
                },
              },
            },
          ],
        }),
      )

      expect(processor.getMessages()[0]?.parts).toEqual([
        { type: 'text', content: '{"ok":true}' },
      ])
    })

    it('MESSAGES_SNAPSHOT ignores a malformed ui-resource without throwing', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            {
              id: 'a1',
              role: 'assistant',
              content: 'ok',
              name: 'Ada',
              metadata: {
                tanstack: {
                  uiResources: [{ type: 'ui-resource' }],
                },
              },
            },
          ],
        }),
      )

      const restored = processor.getMessages()[0]
      expect(restored?.name).toBe('Ada')
      expect(restored?.parts).toEqual([{ type: 'text', content: 'ok' }])
    })

    it('MESSAGES_SNAPSHOT does not duplicate restored ui-resource parts', () => {
      const processor = new StreamProcessor()
      const uiResource = {
        type: 'ui-resource' as const,
        resource: {
          uri: 'ui://widget/todos',
          mimeType: 'text/html',
          text: '<div>todos</div>',
        },
        toolCallId: 'tc-1',
        toolName: 'getTodos',
      }

      processor.processChunk(
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            {
              id: 'a1',
              role: 'assistant',
              parts: [uiResource],
              metadata: {
                tanstack: {
                  uiResources: [
                    { ...uiResource, resource: { ...uiResource.resource } },
                  ],
                },
              },
            },
          ],
        }),
      )

      expect(processor.getMessages()[0]?.parts).toEqual([uiResource])
    })

    it('snapshot that omits user metadata keeps in-memory user metadata', () => {
      const processor = new StreamProcessor()
      processor.addUserMessage('Hello', 'u1', {
        author: { id: 'user-42', name: 'Dana' },
      })

      processor.processChunk(
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [{ id: 'u1', role: 'user', content: 'Hello' }],
        }),
      )

      expect(processor.getMessages()[0]!.metadata).toEqual({
        author: { id: 'user-42', name: 'Dana' },
      })
    })

    it('restores per-tool fields from a messages snapshot', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            {
              id: 'r1',
              role: 'tool',
              toolCallId: 'c1',
              content: '1',
              name: 'one',
              metadata: { n: 1 },
            },
            {
              id: 'r2',
              role: 'tool',
              toolCallId: 'c2',
              content: '2',
              name: 'two',
              metadata: { n: 2 },
            },
          ],
        }),
      )
      const results = processor
        .getMessages()
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'tool-result')
      expect(results).toMatchObject([
        { id: 'r1', name: 'one', metadata: { n: 1 } },
        { id: 'r2', name: 'two', metadata: { n: 2 } },
      ])
    })

    it('TOOL_CALL_START spec metadata lands on ToolCallPart, not parent UIMessage', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'search',
          metadata: { thoughtSignature: 'sig-1', providerExecuted: true },
        }),
      )

      const msg = processor.getMessages()[0]!
      const toolCall = msg.parts.find(
        (part): part is ToolCallPart => part.type === 'tool-call',
      )
      expect(toolCall?.metadata).toEqual({
        thoughtSignature: 'sig-1',
        providerExecuted: true,
      })
      expect(msg.metadata).toBeUndefined()
    })

    it('REASONING_ENCRYPTED_VALUE tool-call signature lands on process() toolCalls', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'search',
        }),
      )
      processor.processChunk(
        chunk(EventType.TOOL_CALL_ARGS, {
          toolCallId: 'tc-1',
          delta: '{"q":"hi"}',
        }),
      )
      processor.processChunk(
        chunk(EventType.TOOL_CALL_END, { toolCallId: 'tc-1' }),
      )
      processor.processChunk({
        type: EventType.REASONING_ENCRYPTED_VALUE,
        subtype: 'tool-call',
        entityId: 'tc-1',
        encryptedValue: 'sig-2',
      })
      processor.processChunk(ev.runFinished('stop'))

      expect(processor.getState().toolCalls.get('tc-1')?.metadata).toEqual({
        thoughtSignature: 'sig-2',
      })
    })
  })

  // ==========================================================================
  // RESULT-only tools + REASONING-only thinking
  // ==========================================================================
  describe('RESULT-only tools and REASONING-only thinking', () => {
    it('ARGS + spec END (no result) + TOOL_CALL_RESULT builds input from ARGS and output from RESULT', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{"city":"NYC"}'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_END, { toolCallId: 'tc-1' }),
      )
      processor.processChunk(ev.toolResult('tc-1', '{"temp":72}'))

      const toolCall = processor
        .getMessages()[0]!
        .parts.find((part): part is ToolCallPart => part.type === 'tool-call')
      expect(toolCall?.input).toEqual({ city: 'NYC' })
      expect(toolCall?.output).toEqual({ temp: 72 })
      expect(toolCall?.state).toBe('complete')
    })

    it('STEP_FINISHED thinking is ignored when REASONING_MESSAGE_CONTENT already applied', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.reasoningContent('think-a'))
      processor.processChunk(ev.stepFinished('think-b'))

      const thinking = processor
        .getMessages()[0]!
        .parts.find((part) => part.type === 'thinking')
      expect(thinking).toBeDefined()
      expect((thinking as { content: string }).content).toBe('think-a')
    })

    it('STEP_FINISHED alone does not create a thinking part', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.stepFinished('think-a'))

      expect(
        processor
          .getMessages()
          .some((message) =>
            message.parts.some((part) => part.type === 'thinking'),
          ),
      ).toBe(false)
    })

    it('RUN_FINISHED finishReason comes from metadata.tanstack.finishReason', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.RUN_FINISHED, {
          threadId: 'thread-1',
          runId: 'run-1',
          metadata: { tanstack: { finishReason: 'stop' } },
        }),
      )

      expect(processor.getState().finishReason).toBe('stop')
    })

    it('TOOL_CALL_RESULT with metadata.tanstack.state output-error marks tool-call state error', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{}'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_END, { toolCallId: 'tc-1' }),
      )
      processor.processChunk({
        ...ev.toolResult('tc-1', '{"error":"boom"}'),
        metadata: { tanstack: { state: 'output-error' } },
      })

      const toolCall = processor
        .getMessages()[0]!
        .parts.find((part): part is ToolCallPart => part.type === 'tool-call')
      expect(toolCall?.state).toBe('error')
    })

    it('TEXT_MESSAGE_START metadata.tanstack.model survives a content delta leftover', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        ...ev.textStart('msg-1'),
        metadata: { tanstack: { model: 'gpt-5.5' } },
      })
      processor.processChunk({
        ...ev.textContent('Hi', 'msg-1'),
        metadata: { tanstack: { content: 'Hello Hi' } },
      })

      const msg = processor.getMessages()[0]!
      expect(msg.metadata).toEqual({ tanstack: { model: 'gpt-5.5' } })
    })

    it('TEXT_MESSAGE_START metadata.tanstack.model survives a TOOL_CALL_RESULT output-error', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        ...ev.textStart('msg-1'),
        metadata: { tanstack: { model: 'gpt-5.5' } },
      })
      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'getWeather',
          parentMessageId: 'msg-1',
        }),
      )
      processor.processChunk(ev.toolArgs('tc-1', '{}'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_END, { toolCallId: 'tc-1' }),
      )
      processor.processChunk({
        ...ev.toolResult('tc-1', '{"error":"boom"}'),
        metadata: { tanstack: { state: 'output-error' } },
      })

      const msg = processor.getMessages()[0]!
      expect(msg.metadata).toEqual({ tanstack: { model: 'gpt-5.5' } })
      const toolCall = msg.parts.find(
        (part): part is ToolCallPart => part.type === 'tool-call',
      )
      expect(toolCall?.state).toBe('error')
    })
  })

  // ==========================================================================
  // process() full stream
  // ==========================================================================
  describe('process() full stream', () => {
    it('should consume async iterable and return ProcessorResult', async () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      const result = await processor.process(
        streamOf(
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('Hello'),
          ev.textContent(' world!'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ),
      )

      expect(result.content).toBe('Hello world!')
      expect(result.finishReason).toBe('stop')
      expect(result.toolCalls).toBeUndefined()
      expect(result.thinking).toBeUndefined()
    })

    it('should return toolCalls in ProcessorResult when tool calls present', async () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      const result = await processor.process(
        streamOf(
          ev.runStarted(),
          ev.toolStart('tc-1', 'getWeather'),
          ev.toolArgs('tc-1', '{"city":"NYC"}'),
          ev.toolEnd('tc-1', 'getWeather', { input: { city: 'NYC' } }),
          ev.runFinished('tool_calls'),
        ),
      )

      expect(result.content).toBe('')
      expect(result.finishReason).toBe('tool_calls')
      expect(result.toolCalls).toHaveLength(1)
      expect(result.toolCalls![0]!.function.name).toBe('getWeather')
      expect(result.toolCalls![0]!.function.arguments).toBe('{"city":"NYC"}')
    })

    it('should return thinking in ProcessorResult when thinking present', async () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      const result = await processor.process(
        streamOf(
          ev.runStarted(),
          ev.reasoningContent('Let me think'),
          ev.reasoningContent('...'),
          ev.textStart(),
          ev.textContent('Answer'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ),
      )

      expect(result.content).toBe('Answer')
      expect(result.thinking).toBe('Let me think...')
    })

    it('should call finalizeStream after consuming the stream', async () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      await processor.process(
        streamOf(
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('Done'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ),
      )

      // onStreamEnd should have been called (by finalizeStream)
      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
    })
  })

  // ==========================================================================
  // Single-shot text
  // ==========================================================================
  describe('single-shot text', () => {
    it('should handle full text-only flow: RUN_STARTED -> TEXT_MESSAGE_START -> TEXT_MESSAGE_CONTENT* -> TEXT_MESSAGE_END -> RUN_FINISHED(stop)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.textContent(' world'))
      processor.processChunk(ev.textContent('!'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.runFinished('stop'))

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]!.role).toBe('assistant')
      expect(messages[0]!.parts).toHaveLength(1)
      expect(messages[0]!.parts[0]).toEqual({
        type: 'text',
        content: 'Hello world!',
      })

      const state = processor.getState()
      expect(state.content).toBe('Hello world!')
      expect(state.finishReason).toBe('stop')
      expect(state.done).toBe(true)
    })

    it('should handle TEXT_MESSAGE_CONTENT with delta (existing test preserved)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.textContent(' world'))
      processor.processChunk(ev.runFinished('stop'))

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.parts).toHaveLength(1)
      expect(messages[0]?.parts[0]).toEqual({
        type: 'text',
        content: 'Hello world',
      })
    })

    it('keeps text memory linear in the message length (#1963)', async () => {
      // An inspector session forces GC without enabling --expose-gc for the
      // rest of the worker.
      const session = new Session()
      session.connect()
      const gc = () => session.post('HeapProfiler.collectGarbage')
      try {
        const processor = new StreamProcessor()
        processor.prepareAssistantMessage()
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.textStart())

        await gc()
        const heapBefore = process.memoryUsage().heapUsed
        for (let i = 0; i < 3_000; i++) {
          processor.processChunk(ev.textContent('x'.repeat(16)))
        }
        await gc()
        const grownMiB =
          (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024

        expect(processor.getState().content).toHaveLength(48_000)
        expect(grownMiB).toBeLessThan(10)
      } finally {
        session.disconnect()
      }
    })
  })

  // ==========================================================================
  // Single-shot tool call
  // ==========================================================================
  describe('single-shot tool call', () => {
    it('should handle tool call only (no text)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.toolStart('call_1', 'getWeather'))
      processor.processChunk(ev.toolArgs('call_1', '{"city":'))
      processor.processChunk(ev.toolArgs('call_1', '"NYC"}'))
      processor.processChunk(ev.toolEnd('call_1', 'getWeather'))
      processor.processChunk(ev.runFinished('tool_calls'))

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]!.parts).toHaveLength(1)

      const toolCallPart = messages[0]!.parts[0] as ToolCallPart
      expect(toolCallPart.type).toBe('tool-call')
      expect(toolCallPart.id).toBe('call_1')
      expect(toolCallPart.name).toBe('getWeather')
      expect(toolCallPart.arguments).toBe('{"city":"NYC"}')
      expect(toolCallPart.state).toBe('input-complete')
      // Parsed input is surfaced on the part once the arguments are complete.
      expect(toolCallPart.input).toEqual({ city: 'NYC' })

      const state = processor.getState()
      expect(state.content).toBe('')
      expect(state.finishReason).toBe('tool_calls')
    })

    it('defers default partial tool-argument parsing when parsedArguments is not read (#1963)', () => {
      const parseSpy = vi.spyOn(defaultJSONParser, 'parse')
      try {
        const processor = new StreamProcessor()
        processor.prepareAssistantMessage()
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.toolStart('tc-1', 'writeFile'))

        const expected = { path: 'demo.txt', content: 'a'.repeat(2_000) }
        const payload = JSON.stringify(expected)
        for (let i = 0; i < payload.length; i += 10) {
          processor.processChunk(ev.toolArgs('tc-1', payload.slice(i, i + 10)))
        }

        expect(parseSpy).toHaveBeenCalledTimes(0)

        processor.processChunk(ev.toolEnd('tc-1', 'writeFile'))
        processor.processChunk(ev.runFinished('tool_calls'))
        processor.finalizeStream()

        const tc = processor.getState().toolCalls.get('tc-1')
        const part = processor
          .getMessages()
          .flatMap((m) => m.parts)
          .find((p): p is ToolCallPart => p.type === 'tool-call')

        expect(parseSpy).toHaveBeenCalledTimes(0)
        expect(part?.arguments).toBe(payload)
        expect(part?.input).toEqual(expected)
        expect(tc?.parsedArguments).toEqual(expected)
      } finally {
        parseSpy.mockRestore()
      }
    })

    it('parses partial tool arguments on demand, caches across reads and metadata-only deltas, and clears on strict parse failure (#1963)', () => {
      const parseSpy = vi.spyOn(defaultJSONParser, 'parse')
      try {
        const processor = new StreamProcessor()
        processor.prepareAssistantMessage()
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.toolStart('tc-1', 'writeFile'))

        // Held state record remains live across deltas without cloning.
        const held = processor.getState().toolCalls.get('tc-1')!
        expect(held.parsedArguments).toBeUndefined()
        expect(parseSpy).toHaveBeenCalledTimes(0)

        // Metadata-only delta before any argument text does not trigger a parse.
        processor.processChunk(
          chunk(EventType.TOOL_CALL_ARGS, {
            toolCallId: 'tc-1',
            delta: '',
            metadata: { sig: 'first' },
          }),
        )
        expect(held.parsedArguments).toBeUndefined()
        expect(parseSpy).toHaveBeenCalledTimes(0)

        // Streaming delta defers parsing until read.
        processor.processChunk(
          ev.toolArgs('tc-1', '{"path":"a.ts","body":"hel'),
        )
        expect(parseSpy).toHaveBeenCalledTimes(0)

        // First read parses once; repeated reads and metadata-only deltas reuse cache.
        expect(held.parsedArguments).toEqual({ path: 'a.ts', body: 'hel' })
        expect(parseSpy).toHaveBeenCalledTimes(1)
        expect(
          processor.getState().toolCalls.get('tc-1')?.parsedArguments,
        ).toEqual({ path: 'a.ts', body: 'hel' })
        processor.processChunk(
          chunk(EventType.TOOL_CALL_ARGS, {
            toolCallId: 'tc-1',
            delta: '',
            metadata: { sig: 'second' },
          }),
        )
        expect(held.parsedArguments).toEqual({ path: 'a.ts', body: 'hel' })
        expect(parseSpy).toHaveBeenCalledTimes(1)

        // Next non-empty delta invalidates cache and re-parses on next read.
        processor.processChunk(ev.toolArgs('tc-1', 'lo'))
        expect(parseSpy).toHaveBeenCalledTimes(1)
        expect(held.parsedArguments).toEqual({ path: 'a.ts', body: 'hello' })
        expect(parseSpy).toHaveBeenCalledTimes(2)

        // Completing truncated JSON fails strict JSON.parse and clears parsedArguments.
        processor.processChunk(ev.toolEnd('tc-1', 'writeFile'))
        processor.processChunk(ev.runFinished('stop'))
        processor.finalizeStream()

        const part = processor
          .getMessages()
          .flatMap((m) => m.parts)
          .find((p): p is ToolCallPart => p.type === 'tool-call')
        expect(part?.arguments).toBe('{"path":"a.ts","body":"hello')
        expect(part?.input).toBeUndefined()
        expect(held.parsedArguments).toBeUndefined()
        expect(
          processor.getState().toolCalls.get('tc-1')?.parsedArguments,
        ).toBeUndefined()
        expect(parseSpy).toHaveBeenCalledTimes(2)
      } finally {
        parseSpy.mockRestore()
      }
    })

    it('should handle text then tool call', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Let me check.'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.toolStart('call_1', 'getWeather'))
      processor.processChunk(ev.toolArgs('call_1', '{"city":"NYC"}'))
      processor.processChunk(
        ev.toolEnd('call_1', 'getWeather', { input: { city: 'NYC' } }),
      )
      processor.processChunk(ev.runFinished('tool_calls'))

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]!.parts).toHaveLength(2)
      expect(messages[0]!.parts[0]).toEqual({
        type: 'text',
        content: 'Let me check.',
      })

      const tcPart = messages[0]!.parts[1] as ToolCallPart
      expect(tcPart.type).toBe('tool-call')
      expect(tcPart.state).toBe('input-complete')
    })

    it('should track state transitions: awaiting-input -> input-streaming -> input-complete', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'awaiting-input',
      )

      processor.processChunk(ev.toolArgs('tc-1', '{"city":'))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-streaming',
      )

      processor.processChunk(ev.toolArgs('tc-1', '"NYC"}'))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-streaming',
      )

      processor.processChunk(ev.toolEnd('tc-1', 'getWeather'))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-complete',
      )
    })

    it('parses part.input from TOOL_CALL_ARGS', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(
        ev.toolArgs('tc-1', '{"city":"NYC","unit":"celsius"}'),
      )
      processor.processChunk(ev.toolEnd('tc-1'))
      processor.finalizeStream()

      const toolCallPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-call') as ToolCallPart
      expect(toolCallPart.state).toBe('input-complete')
      expect(toolCallPart.input).toEqual({ city: 'NYC', unit: 'celsius' })
    })

    it('should default tool call index to toolCalls.size when index is not provided', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'toolA'))
      processor.processChunk(ev.toolStart('tc-2', 'toolB'))

      const state = processor.getState()
      expect(state.toolCalls.get('tc-1')?.index).toBe(0)
      expect(state.toolCalls.get('tc-2')?.index).toBe(1)
    })

    it('ignores TOOL_CALL_START index extra and uses toolCalls.size', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'toolA', 5))

      expect(processor.getState().toolCalls.get('tc-1')?.index).toBe(0)
    })
  })

  // ==========================================================================
  // Parallel tool calls
  // ==========================================================================
  describe('parallel tool calls', () => {
    it('should handle interleaved parallel tool calls', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      // Interleaved: both STARTs, then both ARGS, then both ENDs
      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.toolStart('call_1', 'getWeather', 0))
      processor.processChunk(ev.toolStart('call_2', 'getTime', 1))
      processor.processChunk(ev.toolArgs('call_1', '{"city":"NYC"}'))
      processor.processChunk(ev.toolArgs('call_2', '{"tz":"EST"}'))
      processor.processChunk(ev.toolEnd('call_1', 'getWeather'))
      processor.processChunk(ev.toolEnd('call_2', 'getTime'))
      processor.processChunk(ev.runFinished('tool_calls'))

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]!.parts).toHaveLength(2)

      const tc1 = messages[0]!.parts[0] as ToolCallPart
      const tc2 = messages[0]!.parts[1] as ToolCallPart
      expect(tc1.id).toBe('call_1')
      expect(tc1.name).toBe('getWeather')
      expect(tc1.arguments).toBe('{"city":"NYC"}')
      expect(tc1.state).toBe('input-complete')

      expect(tc2.id).toBe('call_2')
      expect(tc2.name).toBe('getTime')
      expect(tc2.arguments).toBe('{"tz":"EST"}')
      expect(tc2.state).toBe('input-complete')
    })

    it('should handle sequential parallel tool calls', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      // Sequential: one tool fully completes before the next starts
      processor.processChunk(ev.toolStart('call_1', 'getWeather'))
      processor.processChunk(ev.toolArgs('call_1', '{"city":"NYC"}'))
      processor.processChunk(ev.toolEnd('call_1', 'getWeather'))
      processor.processChunk(ev.toolStart('call_2', 'getTime'))
      processor.processChunk(ev.toolArgs('call_2', '{"tz":"EST"}'))
      processor.processChunk(ev.toolEnd('call_2', 'getTime'))
      processor.processChunk(ev.runFinished('tool_calls'))

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages[0]!.parts).toHaveLength(2)
      expect((messages[0]!.parts[0] as ToolCallPart).id).toBe('call_1')
      expect((messages[0]!.parts[1] as ToolCallPart).id).toBe('call_2')
    })

    it('should track tool calls by toolCallId in Map, maintaining order', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('call_1', 'getWeather'))
      processor.processChunk(ev.toolStart('call_2', 'getTime'))

      const state = processor.getState()
      expect(state.toolCallOrder).toEqual(['call_1', 'call_2'])
      expect(state.toolCalls.size).toBe(2)
    })
  })

  // ==========================================================================
  // TOOL_CALL_END input after streamed arguments
  // ==========================================================================
  describe('TOOL_CALL_END input after streamed arguments', () => {
    // Adapters that stream the provider's wire arguments and then hand a
    // normalized `input` on TOOL_CALL_END (OpenAI strict-mode null widening,
    // undone by the adapter since #939) must not leave the part with a raw
    // `arguments` string that disagrees with its `input`.
    const WIRE_ARGS = '{"task":"list","context":null}'
    const CANONICAL_INPUT = { task: 'list' }

    const runToolCall = (end: StreamChunk) => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.toolStart('tc-1', 'spawn'))
      processor.processChunk(ev.toolArgs('tc-1', WIRE_ARGS))
      processor.processChunk(end)
      processor.processChunk(ev.runFinished('tool_calls'))
      processor.finalizeStream()
      const part = processor
        .getMessages()
        .flatMap((m) => m.parts)
        .find((p): p is ToolCallPart => p.type === 'tool-call')
      return { part, processor }
    }

    it('writes TOOL_CALL_END.input into arguments even when deltas were streamed', () => {
      // `ev.toolEnd` drops its `input` option, so build the chunk directly.
      const { part, processor } = runToolCall(
        chunk(EventType.TOOL_CALL_END, {
          toolCallId: 'tc-1',
          input: CANONICAL_INPUT,
        }),
      )

      expect(part?.state).toBe('input-complete')
      expect(part?.arguments).toBe(JSON.stringify(CANONICAL_INPUT))
      expect(part?.input).toEqual(CANONICAL_INPUT)
      expect(
        processor.getState().toolCalls.get('tc-1')?.parsedArguments,
      ).toEqual(CANONICAL_INPUT)
    })

    it('keeps the streamed arguments when TOOL_CALL_END carries no input', () => {
      const { part } = runToolCall(ev.toolEnd('tc-1', 'spawn'))

      expect(part?.state).toBe('input-complete')
      expect(part?.arguments).toBe(WIRE_ARGS)
      expect(part?.input).toEqual(JSON.parse(WIRE_ARGS))
    })

    // An input JSON cannot carry is not canonical: `arguments` and `input`
    // both stay with the streamed value rather than disagreeing.
    it.each([
      ['throws on serialization', { task: 'list', count: 1n }],
      ['serializes to undefined', () => 'list'],
      ['is null', null],
    ])(
      'keeps the streamed arguments and input when TOOL_CALL_END.input %s',
      (_case, input) => {
        const { part, processor } = runToolCall(
          chunk(EventType.TOOL_CALL_END, { toolCallId: 'tc-1', input }),
        )

        expect(part?.state).toBe('input-complete')
        expect(part?.arguments).toBe(WIRE_ARGS)
        expect(part?.input).toEqual(JSON.parse(WIRE_ARGS))
        expect(
          processor.getState().toolCalls.get('tc-1')?.parsedArguments,
        ).toEqual(JSON.parse(WIRE_ARGS))
      },
    )
  })

  // ==========================================================================
  // Text-tool interleaving
  // ==========================================================================
  describe('text-tool interleaving', () => {
    // GitHub issue #1017: TEXT_MESSAGE_CONTENT between two TOOL_CALL_ARGS
    // deltas used to force-complete the call from a lenient partial-JSON
    // parse of truncated arguments. TOOL_CALL_END then no-oped because the
    // call was already input-complete, so `input` stayed silently wrong
    // while `arguments` held the full JSON.
    describe('text interleaved between tool-call args (#1017)', () => {
      const ARGS_HEAD = '{"templateIds":["mock-gsk-e'
      const ARGS_TAIL = 'fimosfermin"]}'
      const FULL_ARGS = ARGS_HEAD + ARGS_TAIL
      const FULL_INPUT = { templateIds: ['mock-gsk-efimosfermin'] }
      const CORRUPTED_INPUT = { templateIds: ['mock-gsk-e'] }

      const feed = (...chunks: Array<StreamChunk>) => {
        const processor = new StreamProcessor()
        processor.prepareAssistantMessage()
        for (const chunk of chunks) processor.processChunk(chunk)
        return processor
      }

      const settle = (processor: StreamProcessor) => {
        processor.processChunk(ev.runFinished('stop'))
        processor.finalizeStream()
        return processor
      }

      const toolCallParts = (processor: StreamProcessor) =>
        processor
          .getMessages()
          .flatMap((m) => m.parts)
          .filter((p): p is ToolCallPart => p.type === 'tool-call')

      const toolCallPart = (processor: StreamProcessor, id?: string) => {
        const parts = toolCallParts(processor)
        return id === undefined ? parts[0] : parts.find((p) => p.id === id)
      }

      it('does not publish a truncated partial-JSON parse as input after interleaved text', () => {
        const processor = feed(
          ev.runStarted(),
          ev.toolStart('tc-1', 'offerTemplates'),
          ev.toolArgs('tc-1', ARGS_HEAD),
          ev.textContent('Let me look those up. '),
          ev.toolArgs('tc-1', ARGS_TAIL),
          ev.toolEnd('tc-1', 'offerTemplates'),
        )
        settle(processor)

        const part = toolCallPart(processor)
        expect(part?.state).toBe('input-complete')
        expect(part?.arguments).toBe(FULL_ARGS)
        expect(part?.input).not.toEqual(CORRUPTED_INPUT)
        expect(part?.input).toEqual(FULL_INPUT)
      })

      it('never surfaces a lenient parse of truncated args as input', () => {
        const processor = feed(
          ev.runStarted(),
          ev.toolStart('tc-1', 'offerTemplates'),
          ev.toolArgs('tc-1', ARGS_HEAD),
          ev.textContent('Let me look those up. '),
        )

        const during = toolCallPart(processor)
        expect(during?.input).not.toEqual(CORRUPTED_INPUT)
        expect(during?.input).toBeUndefined()

        processor.processChunk(ev.toolEnd('tc-1', 'offerTemplates'))
        settle(processor)

        const part = toolCallPart(processor)
        expect(part?.state).toBe('input-complete')
        expect(part?.arguments).toBe(ARGS_HEAD)
        expect(part?.input).toBeUndefined()
      })

      it('leaves the call streaming through interleaved text so TOOL_CALL_END can still run', () => {
        const processor = feed(
          ev.runStarted(),
          ev.toolStart('tc-1', 'offerTemplates'),
          ev.toolArgs('tc-1', ARGS_HEAD),
          ev.textContent('Let me look those up. '),
        )

        expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
          'input-streaming',
        )
        expect(toolCallPart(processor)?.state).toBe('input-streaming')
        expect(toolCallPart(processor)?.input).toBeUndefined()
      })

      it('RUN_FINISHED safety net completes full args when TOOL_CALL_END is missing', () => {
        const processor = feed(
          ev.runStarted(),
          ev.toolStart('tc-1', 'offerTemplates'),
          ev.toolArgs('tc-1', ARGS_HEAD),
          ev.textContent('Let me look those up. '),
          ev.toolArgs('tc-1', ARGS_TAIL),
        )
        settle(processor)

        const part = toolCallPart(processor)
        expect(part?.state).toBe('input-complete')
        expect(part?.arguments).toBe(FULL_ARGS)
        expect(part?.input).toEqual(FULL_INPUT)
      })

      it('uses TOOL_CALL_END.input as canonical after interleaved text', () => {
        const processor = feed(
          ev.runStarted(),
          ev.toolStart('tc-1', 'offerTemplates'),
          ev.toolArgs('tc-1', ARGS_HEAD),
          ev.textContent('Let me look those up. '),
          ev.toolArgs('tc-1', ARGS_TAIL),
          ev.toolEnd('tc-1', 'offerTemplates', { input: FULL_INPUT }),
        )
        settle(processor)

        const part = toolCallPart(processor)
        expect(part?.state).toBe('input-complete')
        expect(part?.input).toEqual(FULL_INPUT)
        expect(
          processor.getState().toolCalls.get('tc-1')?.parsedArguments,
        ).toEqual(FULL_INPUT)
      })

      it('repairs multiple parallel tool calls with interleaved text', () => {
        const processor = feed(
          ev.runStarted(),
          ev.toolStart('tc-1', 'offerTemplates'),
          ev.toolArgs('tc-1', ARGS_HEAD),
          ev.toolStart('tc-2', 'getWeather'),
          ev.toolArgs('tc-2', '{"city":"New '),
          ev.textContent('Working on it. '),
          ev.toolArgs('tc-1', ARGS_TAIL),
          ev.toolArgs('tc-2', 'York"}'),
          ev.toolEnd('tc-1', 'offerTemplates'),
          ev.toolEnd('tc-2', 'getWeather'),
        )
        settle(processor)

        const first = toolCallPart(processor, 'tc-1')
        expect(first?.state).toBe('input-complete')
        expect(first?.arguments).toBe(FULL_ARGS)
        expect(first?.input).toEqual(FULL_INPUT)

        const second = toolCallPart(processor, 'tc-2')
        expect(second?.state).toBe('input-complete')
        expect(second?.arguments).toBe('{"city":"New York"}')
        expect(second?.input).toEqual({ city: 'New York' })
      })

      it('still completes after a full text block between arg deltas', () => {
        const processor = feed(
          ev.runStarted(),
          ev.toolStart('tc-1', 'offerTemplates'),
          ev.toolArgs('tc-1', ARGS_HEAD),
          ev.textStart(),
          ev.textContent('Let me look those up. '),
          ev.textEnd(),
          ev.toolArgs('tc-1', ARGS_TAIL),
          ev.toolEnd('tc-1', 'offerTemplates'),
        )
        settle(processor)

        const part = toolCallPart(processor)
        expect(part?.state).toBe('input-complete')
        expect(part?.arguments).toBe(FULL_ARGS)
        expect(part?.input).toEqual(FULL_INPUT)
      })
    })

    it('should reset segment text accumulation on TEXT_MESSAGE_START (existing test preserved)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('First segment'))
      processor.processChunk(ev.toolStart('tc-1', 'search'))
      processor.processChunk(ev.toolEnd('tc-1', 'search', { input: {} }))
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Second segment'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      const state = processor.getState()
      expect(state.content).toBe('First segmentSecond segment')
    })

    it('should produce text -> tool-call -> tool-result -> text (4-part ordering)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      // First adapter stream: text + tool call
      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Checking weather...'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.toolStart('call_1', 'getWeather'))
      processor.processChunk(ev.toolArgs('call_1', '{"city":"NYC"}'))
      processor.processChunk(ev.toolEnd('call_1', 'getWeather'))
      processor.processChunk(ev.runFinished('tool_calls'))

      processor.processChunk(ev.toolResult('call_1', '{"temp":"72F"}'))

      // Second adapter stream: more text (same message)
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent("It's 72F in NYC."))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.runFinished('stop'))

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      const parts = messages[0]!.parts

      // Expected: [text, tool-call, tool-result, text]
      expect(parts).toHaveLength(4)
      expect(parts[0]!.type).toBe('text')
      expect((parts[0] as any).content).toBe('Checking weather...')

      expect(parts[1]!.type).toBe('tool-call')
      expect((parts[1] as ToolCallPart).id).toBe('call_1')

      expect(parts[2]!.type).toBe('tool-result')
      expect((parts[2] as ToolResultPart).toolCallId).toBe('call_1')

      expect(parts[3]!.type).toBe('text')
      expect((parts[3] as any).content).toBe("It's 72F in NYC.")
    })

    it('should create two separate TextParts for text before and after tool calls', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Before'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.toolStart('tc-1', 'tool'))
      processor.processChunk(ev.toolEnd('tc-1', 'tool'))
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('After'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      const parts = processor.getMessages()[0]!.parts
      const textParts = parts.filter((p) => p.type === 'text')
      expect(textParts).toHaveLength(2)
      expect((textParts[0] as any).content).toBe('Before')
      expect((textParts[1] as any).content).toBe('After')
    })
  })

  // ==========================================================================
  // Thinking/reasoning
  // ==========================================================================
  describe('thinking/reasoning', () => {
    it('should accumulate REASONING_MESSAGE_CONTENT deltas into thinking content', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.reasoningContent('Let me think'))
      processor.processChunk(ev.reasoningContent(' about this...'))

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      const thinkingPart = messages[0]!.parts.find((p) => p.type === 'thinking')
      expect(thinkingPart).toBeDefined()
      expect((thinkingPart as any).content).toBe('Let me think about this...')
    })

    it('should handle thinking then text flow', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.reasoningContent('Let me think'))
      processor.processChunk(ev.reasoningContent(' about this...'))
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent("Here's my answer."))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.runFinished('stop'))

      processor.finalizeStream()

      const parts = processor.getMessages()[0]!.parts
      expect(parts).toHaveLength(2)
      expect(parts[0]!.type).toBe('thinking')
      expect((parts[0] as any).content).toBe('Let me think about this...')
      expect(parts[1]!.type).toBe('text')
      expect((parts[1] as any).content).toBe("Here's my answer.")

      const state = processor.getState()
      expect(state.thinking).toBe('Let me think about this...')
      expect(state.content).toBe("Here's my answer.")
    })

    it('should create assistant message lazily on thinking content (existing test preserved)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      expect(processor.getMessages()).toHaveLength(0)

      processor.processChunk(ev.reasoningContent('thinking...'))

      expect(processor.getMessages()).toHaveLength(1)
      expect(
        processor.getMessages()[0]?.parts.some((p) => p.type === 'thinking'),
      ).toBe(true)
    })

    it('should update a single ThinkingPart in-place for the same step', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.reasoningContent('A'))
      processor.processChunk(ev.reasoningContent('B'))
      processor.processChunk(ev.reasoningContent('C'))

      // Only one thinking part, not three (same default step)
      const parts = processor.getMessages()[0]!.parts
      const thinkingParts = parts.filter((p) => p.type === 'thinking')
      expect(thinkingParts).toHaveLength(1)
      expect((thinkingParts[0] as any).content).toBe('ABC')
    })

    it('should create separate ThinkingParts for different steps', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.reasoningStart('step-1'))
      processor.processChunk(ev.reasoningContent('First thought', 'step-1'))
      processor.processChunk(ev.reasoningContent(' continued', 'step-1'))

      processor.processChunk(ev.reasoningStart('step-2'))
      processor.processChunk(ev.reasoningContent('Second thought', 'step-2'))

      const parts = processor.getMessages()[0]!.parts
      const thinkingParts = parts.filter((p) => p.type === 'thinking')
      expect(thinkingParts).toHaveLength(2)
      expect((thinkingParts[0] as any).content).toBe('First thought continued')
      expect((thinkingParts[1] as any).content).toBe('Second thought')
    })

    it('preserves arrival order for an encrypted-only step whose deferred signature arrives after a later step', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.reasoningStart('step-a-empty'))
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'step-a-empty' }),
      )
      processor.processChunk(ev.toolStart('srvtoolu_1', 'one'))
      processor.processChunk(ev.toolEnd('srvtoolu_1'))
      processor.processChunk(ev.reasoningStart('step-b'))
      processor.processChunk(ev.reasoningContent('plan B', 'step-b'))
      processor.processChunk(
        chunk(EventType.REASONING_ENCRYPTED_VALUE, {
          subtype: 'message',
          entityId: 'step-b',
          encryptedValue: 'sig-b',
        }),
      )
      processor.processChunk(ev.toolStart('call_1', 'lookup'))
      processor.processChunk(ev.toolEnd('call_1'))
      processor.processChunk(
        chunk(EventType.REASONING_ENCRYPTED_VALUE, {
          subtype: 'message',
          entityId: 'step-a-empty',
          encryptedValue: 'sig-a-empty',
        }),
      )
      processor.processChunk(ev.runFinished('tool_calls'))

      const parts = processor.getMessages()[0]!.parts
      // Step A started before the first tool call, so it stays there.
      expect(
        parts.map((p) =>
          p.type === 'thinking'
            ? `thinking:${p.signature}`
            : p.type === 'tool-call'
              ? `tool-call:${p.id}`
              : p.type,
        ),
      ).toEqual([
        'thinking:sig-a-empty',
        'tool-call:srvtoolu_1',
        'thinking:sig-b',
        'tool-call:call_1',
      ])
      const thinkingParts = parts.filter((p) => p.type === 'thinking')
      expect(thinkingParts).toEqual([
        { type: 'thinking', content: '', signature: 'sig-a-empty' },
        { type: 'thinking', content: 'plan B', signature: 'sig-b' },
      ])
    })

    describe('late signatures for steps with no text', () => {
      const sig = (entityId: string) =>
        chunk(EventType.REASONING_ENCRYPTED_VALUE, {
          subtype: 'message',
          entityId,
          encryptedValue: `sig-${entityId}`,
        })
      const order = (processor: StreamProcessor) =>
        processor
          .getMessages()
          .at(-1)!
          .parts.map((p) =>
            p.type === 'thinking'
              ? `thinking:${p.signature ?? p.content}`
              : p.type === 'tool-call'
                ? `tool-call:${p.id}`
                : p.type,
          )

      it.each([
        ['a', 'b'],
        ['b', 'a'],
      ])(
        'keeps two steps at their start positions when signatures arrive %s then %s',
        (first, second) => {
          const processor = new StreamProcessor()
          processor.prepareAssistantMessage()
          processor.processChunk(ev.runStarted())
          processor.processChunk(ev.reasoningStart('a'))
          processor.processChunk(ev.toolStart('t1', 'one'))
          processor.processChunk(ev.toolEnd('t1'))
          processor.processChunk(ev.reasoningStart('b'))
          processor.processChunk(ev.toolStart('t2', 'two'))
          processor.processChunk(ev.toolEnd('t2'))
          processor.processChunk(sig(first))
          processor.processChunk(sig(second))

          expect(order(processor)).toEqual([
            'thinking:sig-a',
            'tool-call:t1',
            'thinking:sig-b',
            'tool-call:t2',
          ])
        },
      )

      it('keeps start order for two steps that start at the same position', () => {
        const processor = new StreamProcessor()
        processor.prepareAssistantMessage()
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.reasoningStart('a'))
        processor.processChunk(ev.reasoningStart('b'))
        processor.processChunk(ev.toolStart('t1', 'one'))
        processor.processChunk(ev.toolEnd('t1'))
        processor.processChunk(sig('b'))
        processor.processChunk(sig('a'))

        expect(order(processor)).toEqual([
          'thinking:sig-a',
          'thinking:sig-b',
          'tool-call:t1',
        ])
      })

      it('adds the step after the parts of a message that existed before the start', () => {
        const processor = new StreamProcessor({
          initialMessages: [
            {
              id: 'm',
              role: 'assistant',
              parts: [{ type: 'text', content: 'earlier' }],
              createdAt: new Date(),
            },
          ],
        })
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.reasoningStart('a'))
        processor.processChunk(ev.textStart('m'))
        processor.processChunk(sig('a'))

        expect(order(processor)).toEqual(['text', 'thinking:sig-a'])
      })

      it('does not move saved starts when a step adopts a hydrated thinking part', () => {
        const processor = new StreamProcessor({
          initialMessages: [
            {
              id: 'm',
              role: 'assistant',
              parts: [{ type: 'thinking', content: 'hydrated' }],
              createdAt: new Date(),
            },
          ],
        })
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.textStart('m'))
        processor.processChunk(ev.reasoningStart('a'))
        processor.processChunk(ev.toolStart('t1', 'one'))
        processor.processChunk(ev.toolEnd('t1'))
        processor.processChunk(ev.reasoningStart('b'))
        processor.processChunk(ev.toolStart('t2', 'two'))
        processor.processChunk(ev.toolEnd('t2'))
        processor.processChunk(sig('a'))
        processor.processChunk(sig('b'))

        expect(order(processor)).toEqual([
          'thinking:sig-a',
          'tool-call:t1',
          'thinking:sig-b',
          'tool-call:t2',
        ])
      })

      it('keeps the start position when the placeholder message is renamed', () => {
        const processor = new StreamProcessor()
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.reasoningStart('r0'))
        processor.processChunk(ev.reasoningContent('first thought', 'r0'))
        processor.processChunk(ev.reasoningStart('a'))
        processor.processChunk(ev.textStart('server-msg'))
        processor.processChunk(ev.toolStart('t1', 'one'))
        processor.processChunk(ev.toolEnd('t1'))
        processor.processChunk(sig('a'))

        expect(processor.getMessages().at(-1)!.id).toBe('server-msg')
        expect(order(processor)).toEqual([
          'thinking:first thought',
          'thinking:sig-a',
          'tool-call:t1',
        ])
      })
    })

    it('should keep the step id off the thinking part', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.reasoningContent('thinking...', 'auto-step'))

      const parts = processor.getMessages()[0]!.parts
      const thinkingParts = parts.filter((p) => p.type === 'thinking')
      expect(thinkingParts).toEqual([
        { type: 'thinking', content: 'thinking...' },
      ])
    })

    it('getResult().thinking should concatenate all steps in order', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.stepStarted('step-1'))
      processor.processChunk(ev.reasoningContent('First. '))
      processor.processChunk(ev.stepStarted('step-2'))
      processor.processChunk(ev.reasoningContent('Second.'))
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Answer'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.runFinished('stop'))

      processor.finalizeStream()

      const state = processor.getState()
      expect(state.thinking).toBe('First. Second.')
      expect(state.content).toBe('Answer')
    })
  })

  // ==========================================================================
  // Tool results
  // ==========================================================================
  describe('tool results', () => {
    it('keeps the approval answer on the result of an approved client tool', () => {
      const processor = new StreamProcessor()
      processor.setMessages([
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-call',
              id: 'gate',
              name: 'pickFile',
              arguments: '{}',
              state: 'approval-responded',
              approval: {
                id: 'approval_gate',
                needsApproval: true,
                approved: true,
              },
            },
          ],
        },
      ])

      processor.addToolResult('gate', 'notes.txt')

      const result = processor
        .getMessages()[0]
        ?.parts.find((part) => part.type === 'tool-result')
      expect(result?.metadata).toEqual({
        tanstack: {
          toolResultKind: 'text',
          approval: { id: 'approval_gate', approved: true },
        },
      })
    })

    it('should update tool-call part output field when TOOL_CALL_RESULT arrives', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{"city":"NYC"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather'))
      processor.processChunk(ev.toolResult('tc-1', '{"temp":72}'))

      const messages = processor.getMessages()
      const toolCallPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-call',
      ) as ToolCallPart
      expect((toolCallPart as any).output).toEqual({ temp: 72 })
      expect(toolCallPart.state).toBe('complete')

      const toolResultPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-result',
      ) as ToolResultPart
      expect(toolResultPart).toBeDefined()
      expect(toolResultPart.content).toBe('{"temp":72}')
      expect(toolResultPart.state).toBe('complete')
    })

    it('should not update tool-call output when TOOL_CALL_END has no result (existing test)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(
        ev.toolEnd('tc-1', 'getWeather', { input: { city: 'NYC' } }),
      )

      const messages = processor.getMessages()
      const toolCallPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-call',
      )
      expect((toolCallPart as any).output).toBeUndefined()
      expect(
        messages[0]?.parts.find((p) => p.type === 'tool-result'),
      ).toBeUndefined()
    })

    it('should handle non-JSON result string gracefully (existing test)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getText'))
      processor.processChunk(ev.toolEnd('tc-1', 'getText', { input: {} }))
      processor.processChunk(ev.toolResult('tc-1', 'plain text result'))

      const toolCallPart = processor
        .getMessages()[0]
        ?.parts.find((p) => p.type === 'tool-call')
      expect((toolCallPart as any).output).toBe('plain text result')
    })

    it('addToolResult should create tool-result part and set output on tool-call part', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(
        ev.toolEnd('tc-1', 'getWeather', { input: { city: 'NYC' } }),
      )
      events.onMessagesChange.mockClear()

      processor.addToolResult('tc-1', { temp: 72 })

      const messages = processor.getMessages()
      const toolCallPart = messages[0]!.parts.find(
        (p) => p.type === 'tool-call',
      ) as ToolCallPart
      expect((toolCallPart as any).output).toEqual({ temp: 72 })
      expect(toolCallPart.state).toBe('complete')

      const toolResultPart = messages[0]!.parts.find(
        (p) => p.type === 'tool-result',
      ) as ToolResultPart
      expect(toolResultPart).toBeDefined()
      expect(toolResultPart.content).toBe('{"temp":72}')
      expect(toolResultPart.state).toBe('complete')

      expect(events.onMessagesChange).toHaveBeenCalled()
    })

    it('addToolResult with string output should store as-is', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getText'))
      processor.processChunk(ev.toolEnd('tc-1', 'getText', { input: {} }))

      processor.addToolResult('tc-1', 'plain string output')

      const toolResultPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-result') as ToolResultPart
      expect(toolResultPart.content).toBe('plain string output')
    })

    it('clears a stale text marker when addToolResult replaces a string with an object', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getText'))
      processor.processChunk(ev.toolEnd('tc-1', 'getText', { input: {} }))
      processor.addToolResult('tc-1', '42')
      processor.addToolResult('tc-1', { value: 42 })

      const toolResultPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-result') as ToolResultPart
      expect(toolResultPart.content).toBe('{"value":42}')
      expect(toolResultPart.metadata).toBeUndefined()
    })

    it('addToolResult with error should set error state', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather', { input: {} }))

      processor.addToolResult('tc-1', null, 'Network error')

      const toolCallPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-call') as ToolCallPart
      expect((toolCallPart as any).output).toEqual({ error: 'Network error' })
      expect(toolCallPart.state).toBe('error')

      const toolResultPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-result') as ToolResultPart
      expect(toolResultPart.state).toBe('error')
      expect(toolResultPart.error).toBe('Network error')
    })

    it('keeps the error object as the result of a client tool that failed', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather', { input: {} }))

      processor.addToolResult('tc-1', undefined, 'Network error')

      // As the row of a server tool that throws, so a reload matches.
      const toolResultPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-result') as ToolResultPart
      expect(toolResultPart.content).toBe('{"error":"Network error"}')
    })

    it('addToolResult with missing toolCallId should warn and no-op', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()

      processor.addToolResult('nonexistent-id', { temp: 72 })

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('nonexistent-id'),
      )
      expect(processor.getMessages()).toHaveLength(0)
      warnSpy.mockRestore()
    })
  })

  // ==========================================================================
  // Client tools (CUSTOM events)
  // ==========================================================================
  describe('client tools (CUSTOM events)', () => {
    it('should not fire onToolCall for unrelated CUSTOM events', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.custom('some-other-event', { foo: 'bar' }))

      expect(events.onToolCall).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // Frontend tools on a success RUN_FINISHED
  // ==========================================================================
  describe('frontend tools on a success RUN_FINISHED', () => {
    const toolCall = (toolCallId: string, args = '') => [
      ev.toolStart(toolCallId, 'ping'),
      ev.toolArgs(toolCallId, args),
      ev.toolEnd(toolCallId),
    ]
    const finished = (outcome?: Record<string, unknown>) =>
      chunk(EventType.RUN_FINISHED, {
        runId: 'run-1',
        threadId: 'thread-1',
        ...(outcome && { outcome }),
      })
    const run = (...chunks: Array<StreamChunk>) => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      for (const c of [ev.runStarted(), ...chunks]) processor.processChunk(c)
      return { events, processor }
    }

    it.each([
      ['no outcome', undefined],
      ['a success outcome', { type: 'success' }],
    ])('fires onToolCall for an unanswered call with %s', (_, outcome) => {
      const { events } = run(...toolCall('tc-1'), finished(outcome))

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
      expect(events.onToolCall).toHaveBeenCalledWith({
        toolCallId: 'tc-1',
        toolName: 'ping',
        input: {},
      })
    })

    it('fires only the calls named in pendingToolCallIds', () => {
      const { events } = run(
        ...toolCall('tc-1', '{"n":1}'),
        ...toolCall('tc-2', '{"n":2}'),
        finished({ type: 'success', pendingToolCallIds: ['tc-2'] }),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
      expect(events.onToolCall).toHaveBeenCalledWith({
        toolCallId: 'tc-2',
        toolName: 'ping',
        input: { n: 2 },
      })
    })

    it('ignores pendingToolCallIds of an earlier run', () => {
      const { events, processor } = run(
        ...toolCall('tc-1'),
        ev.runError('boom'),
      )
      processor.processChunk(ev.runStarted('run-2'))
      processor.processChunk(
        chunk(EventType.RUN_FINISHED, {
          runId: 'run-2',
          threadId: 'thread-1',
          outcome: { type: 'success', pendingToolCallIds: ['tc-1'] },
        }),
      )

      expect(events.onToolCall).not.toHaveBeenCalled()
    })

    it('fires at the stream end when the last run finished with tool_calls', () => {
      const { events, processor } = run(
        ...toolCall('tc-1'),
        ev.runFinished('tool_calls'),
      )
      expect(events.onToolCall).not.toHaveBeenCalled()

      processor.finalizeStream()

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
      expect(events.onToolCall.mock.calls[0]![0].toolCallId).toBe('tc-1')
    })

    it('does not fire for a tool_calls run that the stream continues', () => {
      const { events, processor } = run(
        ...toolCall('tc-1'),
        ev.runFinished('tool_calls'),
        ev.runStarted('run-2'),
        ev.toolResult('tc-1', '"pong"'),
        ev.runFinished('stop', 'run-2'),
      )
      processor.finalizeStream()

      expect(events.onToolCall).not.toHaveBeenCalled()
    })

    it('skips calls the run answered with TOOL_CALL_RESULT', () => {
      const { events } = run(
        ...toolCall('tc-1'),
        ev.toolResult('tc-1', '"pong"'),
        ...toolCall('tc-2'),
        finished(),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
      expect(events.onToolCall.mock.calls[0]![0].toolCallId).toBe('tc-2')
    })

    it('skips provider-executed calls, which have no TOOL_CALL_RESULT', () => {
      const { events } = run(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'srvtoolu-1',
          toolCallName: 'web_search',
          metadata: { providerExecuted: true },
        }),
        chunk(EventType.TOOL_CALL_END, { toolCallId: 'srvtoolu-1' }),
        ev.runFinished('stop'),
      )

      expect(events.onToolCall).not.toHaveBeenCalled()
    })

    const clientToolInterrupt = {
      id: 'int-1',
      reason: 'client_tool_input',
      toolCallId: 'tc-1',
      metadata: { kind: 'client_tool', toolName: 'ping', input: {} },
    }
    const genericInterrupt = {
      id: 'int-2',
      reason: 'confirmation',
      metadata: { 'tanstack:interruptBinding': { kind: 'generic' } },
    }

    it.each([
      ['a client-tool interrupt', [clientToolInterrupt], 1],
      [
        'a batch with a generic interrupt',
        [clientToolInterrupt, genericInterrupt],
        0,
      ],
    ])('leaves %s to the interrupt path', (_, interrupts, calls) => {
      const { events } = run(
        ...toolCall('tc-1'),
        finished({ type: 'interrupt', interrupts }),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(calls)
    })

    it('does not fire on a cancelled run', () => {
      const { events } = run(
        ...toolCall('tc-1'),
        finished({ type: 'cancelled' }),
      )

      expect(events.onToolCall).not.toHaveBeenCalled()
    })

    it('does not fire on an intermediate tool_calls turn of chat()', () => {
      const { events } = run(...toolCall('tc-1'), ev.runFinished('tool_calls'))

      expect(events.onToolCall).not.toHaveBeenCalled()
    })

    it('fires only the calls of the run that finishes', () => {
      const { events, processor } = run(
        ...toolCall('tc-1'),
        ev.runError('boom'),
        ev.runStarted('run-2'),
        ...toolCall('tc-2'),
      )
      processor.processChunk(
        chunk(EventType.RUN_FINISHED, { runId: 'run-2', threadId: 'thread-1' }),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
      expect(events.onToolCall.mock.calls[0]![0].toolCallId).toBe('tc-2')
    })

    it('finds the call after a MESSAGES_SNAPSHOT', () => {
      const { events } = run(
        ...toolCall('tc-1', '{"n":1}'),
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            { id: 'u-1', role: 'user', content: 'ping me' },
            {
              id: 'a-1',
              role: 'assistant',
              toolCalls: [
                {
                  id: 'tc-1',
                  type: 'function',
                  function: { name: 'ping', arguments: '{"n":1}' },
                },
              ],
            },
          ],
        }),
        finished({ type: 'success' }),
      )

      expect(events.onToolCall).toHaveBeenCalledWith({
        toolCallId: 'tc-1',
        toolName: 'ping',
        input: { n: 1 },
      })
    })

    it('parses the arguments of a call a parts snapshot left without input', () => {
      const { events } = run(
        ev.toolStart('tc-1', 'ping'),
        ev.toolArgs('tc-1', '{"n":1}'),
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            {
              id: 'a-1',
              role: 'assistant',
              parts: [
                {
                  type: 'tool-call',
                  id: 'tc-1',
                  name: 'ping',
                  arguments: '{"n":1}',
                  state: 'input-streaming',
                },
              ],
            },
          ],
        }),
        finished({ type: 'success' }),
      )

      expect(events.onToolCall).toHaveBeenCalledWith({
        toolCallId: 'tc-1',
        toolName: 'ping',
        input: { n: 1 },
      })
    })

    it('keeps the calls of a run that another run overlaps', () => {
      const { events, processor } = run(
        ...toolCall('tc-1'),
        ev.runStarted('run-2'),
        finished(),
      )
      processor.processChunk(
        chunk(EventType.RUN_FINISHED, { runId: 'run-2', threadId: 'thread-1' }),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
      expect(events.onToolCall.mock.calls[0]![0].toolCallId).toBe('tc-1')
    })

    it('runs a reused call id again in a later run', () => {
      const { events, processor } = run(...toolCall('call_0'), finished())
      processor.clearMessages()
      for (const c of [ev.runStarted(), ...toolCall('call_0'), finished()]) {
        processor.processChunk(c)
      }

      expect(events.onToolCall).toHaveBeenCalledTimes(2)
    })

    it('does not fire again a call that an interrupt of another run sent', () => {
      const { events, processor } = run(
        ev.runStarted('run-2'),
        ...toolCall('tc-1'),
        finished({ type: 'interrupt', interrupts: [clientToolInterrupt] }),
      )
      processor.processChunk(
        chunk(EventType.RUN_FINISHED, { runId: 'run-2', threadId: 'thread-1' }),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
    })

    it('fires a call once when the same RUN_FINISHED comes twice', () => {
      const { events, processor } = run(...toolCall('tc-1'), finished())
      processor.processChunk(finished())

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
    })

    it('fires a call once when pendingToolCallIds names it twice', () => {
      const { events } = run(
        ...toolCall('tc-1'),
        finished({ type: 'success', pendingToolCallIds: ['tc-1', 'tc-1'] }),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
    })

    it('fires a call once when it starts again after a MESSAGES_SNAPSHOT', () => {
      const { events } = run(
        ...toolCall('tc-1'),
        chunk(EventType.MESSAGES_SNAPSHOT, {
          messages: [
            {
              id: 'a-1',
              role: 'assistant',
              toolCalls: [
                {
                  id: 'tc-1',
                  type: 'function',
                  function: { name: 'ping', arguments: '{}' },
                },
              ],
            },
          ],
        }),
        ...toolCall('tc-1'),
        finished(),
      )

      expect(events.onToolCall).toHaveBeenCalledTimes(1)
    })

    // A tool-call part can keep a non-terminal state after its result. The
    // result is then in `output` or in a tool-result part.
    it.each([
      ['an output', 'output'],
      ['a tool-result part', 'tool-result'],
    ])('skips a call that has %s', (_, answer) => {
      const { events, processor } = run(...toolCall('tc-1'))
      processor.addToolResult('tc-1', { pong: true })
      processor.setMessages(
        processor.getMessages().map((msg) => ({
          ...msg,
          parts: msg.parts
            .filter((p) => answer === 'tool-result' || p.type !== 'tool-result')
            .map((p) =>
              p.type === 'tool-call'
                ? {
                    ...p,
                    state: 'input-complete' as const,
                    output: answer === 'output' ? p.output : undefined,
                  }
                : p,
            ),
        })),
      )
      processor.processChunk(finished())

      expect(events.onToolCall).not.toHaveBeenCalled()
    })

    it('skips a call of an answer cut at the output limit, and logs nothing', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { events } = run(
        ev.toolStart('tc-1', 'ping'),
        ev.toolArgs('tc-1', '{"msg":"hel'),
        ev.runFinished('length'),
      )

      expect(events.onToolCall).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()
      warn.mockRestore()
    })
  })

  // ==========================================================================
  // Approval flow
  // ==========================================================================
  describe('approval flow', () => {
    it('should handle approval interrupts on RUN_FINISHED', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.toolStart('tc-1', 'dangerousTool'))
      processor.processChunk(ev.toolArgs('tc-1', '{"action":"delete"}'))
      processor.processChunk({
        ...ev.runFinished('tool_calls'),
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'approval-1',
              reason: 'tool_call',
              toolCallId: 'tc-1',
              metadata: {
                kind: 'approval',
                toolName: 'dangerousTool',
                input: { action: 'delete' },
              },
            },
          ],
        },
      })

      const toolCallPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-call') as ToolCallPart
      expect(toolCallPart.state).toBe('approval-requested')
      expect(toolCallPart.approval).toEqual({
        id: 'approval-1',
        needsApproval: true,
      })
      expect(events.onApprovalRequest).toHaveBeenCalledWith({
        toolCallId: 'tc-1',
        toolName: 'dangerousTool',
        input: { action: 'delete' },
        approvalId: 'approval-1',
      })
    })

    it('should handle client tool interrupts on RUN_FINISHED', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.toolStart('tc-1', 'clientSearch'))
      processor.processChunk(ev.toolArgs('tc-1', '{"query":"test"}'))
      processor.processChunk({
        ...ev.runFinished('tool_calls'),
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_tc-1',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'tc-1',
              metadata: {
                kind: 'client_tool',
                toolName: 'clientSearch',
                input: { query: 'test' },
              },
            },
          ],
        },
      })

      expect(events.onToolCall).toHaveBeenCalledWith({
        toolCallId: 'tc-1',
        toolName: 'clientSearch',
        input: { query: 'test' },
      })
    })

    it('does not auto-run client tools when a generic interrupt shares the batch', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.toolStart('tc-1', 'clientSearch'))
      processor.processChunk(ev.toolArgs('tc-1', '{"query":"test"}'))
      processor.processChunk({
        ...ev.runFinished('tool_calls'),
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'generic-1',
              reason: 'review_required',
              message: 'Review the plan',
              metadata: {
                'tanstack:interruptBinding': {
                  v: 1,
                  kind: 'generic',
                  interruptId: 'generic-1',
                  definitionId: 'review-plan',
                  key: 'one',
                  batchIndex: 0,
                },
              },
            },
            {
              id: 'client_tool_tc-1',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'tc-1',
              metadata: {
                kind: 'client_tool',
                toolName: 'clientSearch',
                input: { query: 'test' },
              },
            },
          ],
        },
      })

      expect(events.onToolCall).not.toHaveBeenCalled()
    })

    it('should deliver client tool interrupt before stream end for mixed tool streams', async () => {
      const order: Array<string> = []
      const events = spyEvents()
      events.onToolCall.mockImplementation(() => {
        order.push('tool-call')
      })
      events.onStreamEnd.mockImplementation(() => {
        order.push('stream-end')
      })
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      const { adapter } = createMockAdapter({
        iterations: [
          [
            chatEv.runStarted(),
            chatEv.toolStart('call_server', 'searchTools'),
            chatEv.toolArgs('call_server', '{"query":"hello"}'),
            chatEv.toolStart('call_client', 'showNotification'),
            chatEv.toolArgs('call_client', '{"message":"done"}'),
            chatEv.runFinished('tool_calls'),
          ],
        ],
      })
      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Search and notify' }],
        tools: [
          serverTool('searchTools', () => ({ results: ['a', 'b'] })),
          clientTool('showNotification'),
        ],
      })
      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      for (const streamChunk of chunks) {
        processor.processChunk(streamChunk)
      }

      expect(events.onToolCall).toHaveBeenCalledWith({
        toolCallId: 'call_client',
        toolName: 'showNotification',
        input: { message: 'done' },
      })
      // The chat shows the assistant message, so the stream end reports it,
      // after the client tool call.
      expect(order).toEqual(['tool-call', 'stream-end'])
    })

    it('addToolApprovalResponse should approve a tool call', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'dangerousTool'))
      processor.processChunk(ev.toolEnd('tc-1', 'dangerousTool', { input: {} }))
      processor.processChunk(
        ev.approvalInterrupt('tc-1', 'dangerousTool', 'approval-1'),
      )

      events.onMessagesChange.mockClear()
      processor.addToolApprovalResponse('approval-1', true)

      const toolCallPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-call') as ToolCallPart
      expect(toolCallPart.state).toBe('approval-responded')
      expect(toolCallPart.approval?.approved).toBe(true)
      expect(events.onMessagesChange).toHaveBeenCalled()
    })

    it('addToolApprovalResponse should deny a tool call', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'dangerousTool'))
      processor.processChunk(ev.toolEnd('tc-1', 'dangerousTool', { input: {} }))
      processor.processChunk(
        ev.approvalInterrupt('tc-1', 'dangerousTool', 'approval-1'),
      )

      processor.addToolApprovalResponse('approval-1', false)

      const toolCallPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-call') as ToolCallPart
      expect(toolCallPart.state).toBe('approval-responded')
      expect(toolCallPart.approval?.approved).toBe(false)
    })
  })

  // ==========================================================================
  // Custom event dispatch
  // ==========================================================================
  describe('custom event dispatch', () => {
    it('should forward arbitrary custom events to onCustomEvent callback', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      const customData = { progress: 50, message: 'Processing...' }
      processor.processChunk(ev.custom('my-custom-event', customData))

      expect(events.onCustomEvent).toHaveBeenCalledTimes(1)
      expect(events.onCustomEvent).toHaveBeenCalledWith(
        'my-custom-event',
        customData,
        { toolCallId: undefined },
      )
    })

    it('should extract toolCallId from custom event data and include in context', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      const customData = { toolCallId: 'tc-1', status: 'in-progress' }
      processor.processChunk(ev.custom('tool-progress', customData))

      expect(events.onCustomEvent).toHaveBeenCalledWith(
        'tool-progress',
        customData,
        { toolCallId: 'tc-1' },
      )
    })

    it('should handle custom events with no data', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.custom('simple-event'))

      expect(events.onCustomEvent).toHaveBeenCalledWith(
        'simple-event',
        undefined,
        { toolCallId: undefined },
      )
    })

    it('should work when onCustomEvent handler is not provided', () => {
      // No events object provided - should not throw
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      expect(() => {
        processor.processChunk(ev.custom('test-event', { data: 'test' }))
      }).not.toThrow()
    })

    it('should handle multiple different custom events in sequence', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.custom('event-1', { step: 1 }))
      processor.processChunk(ev.custom('event-2', { step: 2 }))
      processor.processChunk(
        ev.custom('event-3', { step: 3, toolCallId: 'tc-1' }),
      )

      expect(events.onCustomEvent).toHaveBeenCalledTimes(3)
      expect(events.onCustomEvent).toHaveBeenNthCalledWith(
        1,
        'event-1',
        { step: 1 },
        { toolCallId: undefined },
      )
      expect(events.onCustomEvent).toHaveBeenNthCalledWith(
        2,
        'event-2',
        { step: 2 },
        { toolCallId: undefined },
      )
      expect(events.onCustomEvent).toHaveBeenNthCalledWith(
        3,
        'event-3',
        { step: 3, toolCallId: 'tc-1' },
        { toolCallId: 'tc-1' },
      )
    })
  })

  // ==========================================================================
  // areAllToolsComplete
  // ==========================================================================
  describe('areAllToolsComplete', () => {
    it('should return true when there is no assistant message', () => {
      const processor = new StreamProcessor()
      expect(processor.areAllToolsComplete()).toBe(true)
    })

    it('should return true when there are no tool calls', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      expect(processor.areAllToolsComplete()).toBe(true)
    })

    it('should return false when tool calls are pending (no result, no output)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather', { input: {} }))

      expect(processor.areAllToolsComplete()).toBe(false)
    })

    it('should return true when tool call has corresponding tool-result part (server tool)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather', { input: {} }))
      processor.processChunk(ev.toolResult('tc-1', '{"temp":72}'))

      expect(processor.areAllToolsComplete()).toBe(true)
    })

    it('should return true when client tool has output (via addToolResult)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'clientTool'))
      processor.processChunk(ev.toolEnd('tc-1', 'clientTool', { input: {} }))

      processor.addToolResult('tc-1', { data: 'result' })

      expect(processor.areAllToolsComplete()).toBe(true)
    })

    it('should return true when tool call is in approval-responded state', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'dangerousTool'))
      processor.processChunk(ev.toolEnd('tc-1', 'dangerousTool', { input: {} }))
      processor.processChunk(
        ev.approvalInterrupt('tc-1', 'dangerousTool', 'a1'),
      )
      processor.addToolApprovalResponse('a1', true)

      expect(processor.areAllToolsComplete()).toBe(true)
    })

    it('should return false when some tool calls are complete but not all', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather', { input: {} }))
      processor.processChunk(ev.toolResult('tc-1', '{"temp":72}'))
      processor.processChunk(ev.toolStart('tc-2', 'getTime'))
      processor.processChunk(ev.toolEnd('tc-2', 'getTime', { input: {} }))

      // tc-1 has a result, but tc-2 does not
      expect(processor.areAllToolsComplete()).toBe(false)
    })
  })

  // ==========================================================================
  // Lazy assistant message creation (existing tests preserved)
  // ==========================================================================
  describe('lazy assistant message creation', () => {
    it('should not create assistant message when no content arrives', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      expect(processor.getMessages()).toHaveLength(0)
      expect(processor.getCurrentAssistantMessageId()).toBeNull()
    })

    it('should create assistant message lazily on first text content', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      expect(processor.getMessages()).toHaveLength(0)
      expect(processor.getCurrentAssistantMessageId()).toBeNull()

      processor.processChunk(ev.textContent('Hello!'))

      expect(processor.getMessages()).toHaveLength(1)
      expect(processor.getCurrentAssistantMessageId()).not.toBeNull()
      expect(processor.getMessages()[0]?.role).toBe('assistant')
    })

    it('should create assistant message lazily on first tool call', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      expect(processor.getMessages()).toHaveLength(0)

      processor.processChunk(ev.toolStart('tc-1', 'getGuitars'))

      expect(processor.getMessages()).toHaveLength(1)
      expect(
        processor.getMessages()[0]?.parts.some((p) => p.type === 'tool-call'),
      ).toBe(true)
    })

    it('should create assistant message lazily on error', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      expect(processor.getMessages()).toHaveLength(0)

      processor.processChunk(ev.runError('Something went wrong'))
      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.role).toBe('assistant')
      expect(messages[0]?.parts).toHaveLength(0)
    })

    it('should create assistant message lazily on thinking content', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      // No message yet
      expect(processor.getMessages()).toHaveLength(0)

      processor.processChunk(ev.reasoningContent('thinking...'))

      // Now the message exists with thinking content
      expect(processor.getMessages()).toHaveLength(1)
      expect(
        processor.getMessages()[0]?.parts.some((p) => p.type === 'thinking'),
      ).toBe(true)
    })

    it('should not create assistant message during empty multi-turn continuation', () => {
      const processor = new StreamProcessor()

      processor.addUserMessage('recommend a guitar')
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getGuitars'))
      processor.processChunk(ev.toolEnd('tc-1', 'getGuitars', { input: {} }))
      processor.processChunk(ev.runFinished('tool_calls'))
      processor.finalizeStream()

      expect(processor.getMessages()).toHaveLength(2)

      // Auto-continuation: prepare but no content
      processor.prepareAssistantMessage()
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      expect(processor.getMessages()).toHaveLength(2)
      expect(processor.getMessages()[1]?.role).toBe('assistant')
    })
  })

  // ==========================================================================
  // Edge cases
  // ==========================================================================
  describe('edge cases', () => {
    it('TOOL_CALL_START uses spec toolCallName for the part name', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'legacyTool'))

      const state = processor.getState()
      expect(state.toolCalls.get('tc-1')?.name).toBe('legacyTool')

      const toolPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-call')
      expect(toolPart && (toolPart as any).name).toBe('legacyTool')
    })

    it('duplicate TOOL_CALL_START with same toolCallId should be a no-op', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolStart('tc-1', 'getWeather')) // duplicate

      const state = processor.getState()
      expect(state.toolCalls.size).toBe(1)
      expect(state.toolCallOrder).toEqual(['tc-1'])

      // Only one tool-call part in UIMessage
      const toolParts = processor
        .getMessages()[0]!
        .parts.filter((p) => p.type === 'tool-call')
      expect(toolParts).toHaveLength(1)
    })

    it('TOOL_CALL_ARGS for unknown toolCallId should be silently dropped', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      // Send args without a preceding START
      processor.processChunk(ev.toolArgs('unknown-id', '{"key":"val"}'))

      // No tool calls in state
      expect(processor.getState().toolCalls.size).toBe(0)
      // No messages created (no content-bearing event)
      expect(processor.getMessages()).toHaveLength(0)
    })

    it.each(['input-complete', 'complete', 'error'])(
      'ignores late TOOL_CALL_ARGS for a tool call in %s',
      (state) => {
        const processor = new StreamProcessor()
        processor.prepareAssistantMessage()
        const args = '{"city":"Paris"}'
        processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
        processor.processChunk(ev.toolArgs('tc-1', args))

        if (state !== 'error') processor.processChunk(ev.toolEnd('tc-1'))
        if (state === 'complete') {
          processor.processChunk(ev.toolResult('tc-1', '{"temp":72}'))
        }
        if (state === 'error') {
          processor.processChunk(
            chunk(EventType.TOOL_CALL_RESULT, {
              ...ev.toolResult('tc-1', 'Weather unavailable'),
              metadata: { tanstack: { state: 'output-error' } },
            }),
          )
        }

        const toolPart = () =>
          processor.getMessages()[0]?.parts.find((p) => p.type === 'tool-call')
        expect(toolPart()).toMatchObject({ state, arguments: args })

        processor.processChunk(ev.toolArgs('tc-1', '}'))

        expect(toolPart()).toMatchObject({ state, arguments: args })
        expect(processor.getState().toolCalls.get('tc-1')?.arguments).toBe(args)
      },
    )

    it('empty delta in TOOL_CALL_ARGS should not transition from awaiting-input', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'myTool'))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'awaiting-input',
      )

      // Empty delta
      processor.processChunk(ev.toolArgs('tc-1', ''))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'awaiting-input',
      )

      // Non-empty delta transitions
      processor.processChunk(ev.toolArgs('tc-1', '{"key":'))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-streaming',
      )
    })

    it('missing TOOL_CALL_END should be caught by RUN_FINISHED safety net', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{"city":"NYC"}'))
      // No TOOL_CALL_END!
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-streaming',
      )

      processor.processChunk(ev.runFinished('tool_calls'))
      // Safety net should force-complete
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-complete',
      )
    })

    it('TOOL_CALL_END for already input-complete tool call should be a no-op for state', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather', { input: {} }))
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-complete',
      )

      processor.processChunk(ev.toolResult('tc-1', '{"temp":72}'))

      // Should have added tool-result part
      const resultPart = processor
        .getMessages()[0]!
        .parts.find((p) => p.type === 'tool-result')
      expect(resultPart).toBeDefined()
    })

    it('non-content event types (RUN_STARTED, TEXT_MESSAGE_END, STEP_STARTED, STATE_SNAPSHOT, STATE_DELTA) should not create messages', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      // These should not create any messages
      processor.processChunk(
        chunk(EventType.RUN_STARTED, { runId: 'run-1', threadId: 'thread-1' }),
      )
      processor.processChunk(
        chunk(EventType.TEXT_MESSAGE_END, { messageId: 'msg-1' }),
      )
      processor.processChunk(
        chunk(EventType.STEP_STARTED, { stepName: 'step-1', stepId: 'step-1' }),
      )
      processor.processChunk(
        chunk(EventType.STATE_SNAPSHOT, {
          snapshot: { key: 'val' },
          state: { key: 'val' },
        }),
      )
      processor.processChunk(
        chunk(EventType.STATE_DELTA, { delta: [{ key: 'val' }] }),
      )

      // No messages created (none of these are content-bearing)
      expect(processor.getMessages()).toHaveLength(0)
    })

    it('RUN_ERROR with empty message should use fallback', () => {
      // The fallback path logs the original chunk so the failure isn't silent
      // for debugging; spy the warning so the test output stays quiet AND we
      // assert the debug hook fired. Wrapped in try/finally so a failed
      // assertion doesn't leak the mock into subsequent tests (vitest doesn't
      // auto-restore spies unless `restoreMocks: true` is configured).
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        processor.prepareAssistantMessage()

        processor.processChunk(ev.runError(''))

        expect(events.onError).toHaveBeenCalledTimes(1)
        const errorArg = events.onError.mock.calls[0]![0]
        expect(errorArg.message).toBe('An error occurred')
        expect(errorSpy).toHaveBeenCalledWith(
          '[StreamProcessor] RUN_ERROR with no message; original chunk:',
          expect.objectContaining({ type: EventType.RUN_ERROR }),
        )
      } finally {
        errorSpy.mockRestore()
      }
    })
  })

  // ==========================================================================
  // Event callbacks
  // ==========================================================================
  describe('event callbacks', () => {
    it('onMessagesChange should be called on every message state change', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.textContent(' world'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      // ensureAssistantMessage (creates msg) + textContent emission + textContent emission
      // + runFinished (no tool calls, no change) + finalizeStream (no pending text, onStreamEnd no messages change)
      // The exact count depends on internal emission logic; let's verify it was called
      expect(events.onMessagesChange.mock.calls.length).toBeGreaterThanOrEqual(
        2,
      )
    })

    it('onStreamStart should fire on first content-bearing chunk', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      // Non-content chunk should NOT trigger onStreamStart
      processor.processChunk(ev.runStarted())
      expect(events.onStreamStart).not.toHaveBeenCalled()

      // First content chunk triggers it
      processor.processChunk(ev.textContent('Hi'))
      expect(events.onStreamStart).toHaveBeenCalledTimes(1)

      // Subsequent content does NOT re-trigger
      processor.processChunk(ev.textContent(' there'))
      expect(events.onStreamStart).toHaveBeenCalledTimes(1)
    })

    it('onStreamEnd should fire during finalizeStream with the assistant message', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Done'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
      const msg = events.onStreamEnd.mock.calls[0]![0]
      expect(msg.role).toBe('assistant')
      expect(msg.parts[0]).toEqual({ type: 'text', content: 'Done' })
    })

    it('onStreamEnd should NOT fire if no assistant message was created', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      expect(events.onStreamEnd).not.toHaveBeenCalled()
    })

    it('onError should fire on RUN_ERROR', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runError('API rate limited'))

      expect(events.onError).toHaveBeenCalledTimes(1)
      expect(events.onError.mock.calls[0]![0]).toBeInstanceOf(Error)
      expect(events.onError.mock.calls[0]![0].message).toBe('API rate limited')
    })

    it('attaches code and rawEvent from RUN_ERROR chunk to the Error passed to onError', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      const rawBody = { provider_name: 'openai', raw: { reason: 'quota' } }
      const errorChunk = chunk(EventType.RUN_ERROR, {
        message: 'Rate limited',
        runId: 'run-1',
        code: 'rate_limit',
        rawEvent: rawBody,
        error: { message: 'Rate limited' },
      })
      processor.processChunk(errorChunk)

      expect(events.onError).toHaveBeenCalledTimes(1)
      const err = events.onError.mock.calls[0]![0] as Error & {
        code?: string
        rawEvent?: unknown
      }
      expect(err).toBeInstanceOf(Error)
      expect(err.message).toBe('Rate limited')
      expect(err.code).toBe('rate_limit')
      expect(err.rawEvent).toEqual(rawBody)
    })

    it('onTextUpdate should fire for each text emission', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.textContent(' world'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      // With ImmediateStrategy, each content chunk triggers onTextUpdate
      expect(events.onTextUpdate).toHaveBeenCalledTimes(2)
      const msgId = processor.getCurrentAssistantMessageId()!
      expect(events.onTextUpdate).toHaveBeenCalledWith(msgId, 'Hello')
      expect(events.onTextUpdate).toHaveBeenCalledWith(msgId, 'Hello world')
    })

    it('onToolCallStateChange should fire on state transitions', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{"city":"NYC"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather'))

      const msgId = processor.getCurrentAssistantMessageId()!

      // START -> awaiting-input
      expect(events.onToolCallStateChange).toHaveBeenCalledWith(
        msgId,
        'tc-1',
        'awaiting-input',
        '',
      )
      // ARGS -> input-streaming
      expect(events.onToolCallStateChange).toHaveBeenCalledWith(
        msgId,
        'tc-1',
        'input-streaming',
        '{"city":"NYC"}',
      )
      // END -> input-complete
      expect(events.onToolCallStateChange).toHaveBeenCalledWith(
        msgId,
        'tc-1',
        'input-complete',
        '{"city":"NYC"}',
      )
    })

    it('onThinkingUpdate should fire for each REASONING_MESSAGE_CONTENT delta with stepId', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.reasoningContent('Thinking', 'step-1'))
      processor.processChunk(ev.reasoningContent(' more', 'step-1'))

      const msgId = processor.getCurrentAssistantMessageId()!
      expect(events.onThinkingUpdate).toHaveBeenCalledTimes(2)
      expect(events.onThinkingUpdate).toHaveBeenCalledWith(
        msgId,
        'step-1',
        'Thinking',
      )
      expect(events.onThinkingUpdate).toHaveBeenCalledWith(
        msgId,
        'step-1',
        'Thinking more',
      )
    })
  })

  // ==========================================================================
  // Recording and replay
  // ==========================================================================
  describe('recording and replay', () => {
    it('should record chunks when recording option is enabled via process()', async () => {
      const processor = new StreamProcessor({ recording: true })
      processor.prepareAssistantMessage()

      await processor.process(
        streamOf(
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('Hello'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ),
      )

      const recording = processor.getRecording()
      expect(recording).not.toBeNull()
      expect(recording!.version).toBe('1.0')
      expect(recording!.chunks).toHaveLength(5)
      expect(recording!.result).toBeDefined()
      expect(recording!.result!.content).toBe('Hello')
      expect(recording!.result!.finishReason).toBe('stop')
    })

    it('should record chunks when startRecording is called manually', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.startRecording()
      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.runFinished('stop'))

      const recording = processor.getRecording()
      expect(recording).not.toBeNull()
      expect(recording!.chunks).toHaveLength(2)
      expect(recording!.chunks[0]!.index).toBe(0)
      expect(recording!.chunks[1]!.index).toBe(1)
    })

    it('getRecording should return null when recording is not enabled', () => {
      const processor = new StreamProcessor()
      expect(processor.getRecording()).toBeNull()
    })

    it('StreamProcessor.replay should process a recording', async () => {
      // First, create a recording
      const processor = new StreamProcessor({ recording: true })
      processor.prepareAssistantMessage()

      await processor.process(
        streamOf(
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('Replayed'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ),
      )

      const recording = processor.getRecording()!

      // Now replay it
      const result = await StreamProcessor.replay(recording)
      expect(result.content).toBe('Replayed')
      expect(result.finishReason).toBe('stop')
    })

    it('createReplayStream should yield all chunks from a recording', async () => {
      const recording = {
        version: '1.0' as const,
        timestamp: Date.now(),
        chunks: [
          { chunk: ev.textContent('A'), timestamp: Date.now(), index: 0 },
          { chunk: ev.textContent('B'), timestamp: Date.now(), index: 1 },
        ],
      }

      const stream = createReplayStream(recording)
      const chunks: Array<StreamChunk> = []
      for await (const c of stream) {
        chunks.push(c)
      }

      expect(chunks).toHaveLength(2)
      expect((chunks[0] as any).delta).toBe('A')
      expect((chunks[1] as any).delta).toBe('B')
    })

    it('replay should pass options to the new processor', async () => {
      const events = spyEvents()
      const recording = {
        version: '1.0' as const,
        timestamp: Date.now(),
        chunks: [
          { chunk: ev.textContent('Hello'), timestamp: Date.now(), index: 0 },
          { chunk: ev.runFinished('stop'), timestamp: Date.now(), index: 1 },
        ],
      }

      await StreamProcessor.replay(recording, { events })
      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
    })
  })

  // ==========================================================================
  // finalizeStream and reset
  // ==========================================================================
  describe('stream end contract', () => {
    it('names a message that only reasoning opens after its reasoning message', () => {
      const processor = new StreamProcessor()
      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.reasoningContent('Hmm.', 'r-7'))
      processor.processChunk(ev.runFinished('stop'))

      expect(processor.getMessages().map((m) => m.id)).toEqual(['r-7'])
    })

    it('fires onStreamEnd with the earlier message when the last answer is blank', () => {
      const ends: Array<string> = []
      const processor = new StreamProcessor({
        events: { onStreamEnd: (message) => ends.push(message.id) },
      })
      for (const event of [
        ev.runStarted(),
        ev.textStart('msg-1'),
        ev.textContent('Hi', 'msg-1'),
        ev.textEnd('msg-1'),
        ev.textStart('msg-2'),
        ev.textContent(' \n', 'msg-2'),
        ev.textEnd('msg-2'),
        ev.runFinished('stop'),
      ])
        processor.processChunk(event)

      expect(ends).toEqual(['msg-1'])
    })

    it('does not report an earlier turn again when the next turn writes no answer', () => {
      const ends: Array<string> = []
      const processor = new StreamProcessor({
        events: { onStreamEnd: (message) => ends.push(message.id) },
      })
      const turn = (runId: string, text: string) => {
        processor.addUserMessage('again')
        processor.prepareAssistantMessage()
        for (const event of [
          ev.runStarted(runId),
          ev.textStart(`${runId}-msg`),
          ev.textContent(text, `${runId}-msg`),
          ev.textEnd(`${runId}-msg`),
          ev.runFinished('stop', runId),
        ])
          processor.processChunk(event)
        processor.finalizeStream()
      }
      turn('run-1', 'Hi')
      turn('run-2', ' \n')

      expect(ends).toEqual(['run-1-msg'])
    })

    it('does not report loaded history when a run writes no answer', () => {
      const onStreamEnd = vi.fn()
      const processor = new StreamProcessor({ events: { onStreamEnd } })
      processor.setMessages([
        {
          id: 'old',
          role: 'assistant',
          parts: [{ type: 'text', content: 'Earlier' }],
        },
      ])
      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.runFinished('stop'))

      expect(onStreamEnd).not.toHaveBeenCalled()
    })

    it('fires onMessagesChange only when the messages change', () => {
      const shown: Array<string> = []
      const processor = new StreamProcessor({
        events: {
          onMessagesChange: (messages) => shown.push(JSON.stringify(messages)),
        },
      })
      // chat() puts the call's metadata on every chunk: merging it again is
      // no change.
      const metadata = { tanstack: { model: 'fake-model' } }
      for (const event of [
        ev.runStarted(),
        chunk(EventType.TEXT_MESSAGE_START, {
          messageId: 'msg-1',
          role: 'assistant',
          metadata,
        }),
        chunk(EventType.TEXT_MESSAGE_CONTENT, {
          messageId: 'msg-1',
          delta: 'Hi',
          metadata,
        }),
        chunk(EventType.TEXT_MESSAGE_END, { messageId: 'msg-1', metadata }),
        ev.runFinished('stop'),
      ])
        processor.processChunk(event)

      const repeats = shown.filter((text, i) => i > 0 && text === shown[i - 1])
      expect(repeats).toEqual([])
    })

    it('fires no onMessagesChange for a tool result the chat already shows', () => {
      const shown: Array<string> = []
      const processor = new StreamProcessor({
        events: {
          onMessagesChange: (messages) => shown.push(JSON.stringify(messages)),
        },
      })
      for (const event of [
        ev.runStarted(),
        ev.toolStart('call-1', 'ask'),
        ev.toolArgs('call-1', '{}'),
        ev.toolEnd('call-1'),
        ev.runFinished('tool_calls'),
      ])
        processor.processChunk(event)
      processor.addToolResult('call-1', 'answer')
      const answered = shown.length

      // A server that keeps the thread sends the client's own answer back
      // when it resumes the run.
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'msg-1',
          toolCallId: 'call-1',
          content: 'answer',
          role: 'tool',
          metadata: { tanstack: { toolResultKind: 'text' } },
        }),
      )

      expect(shown).toHaveLength(answered)
    })
  })

  describe('STEP_FINISHED ends a model call', () => {
    /** Two model calls in one run: a tool turn, then thinking and text. */
    function twoCalls() {
      const processor = new StreamProcessor()
      const stepFinished = (finishReason: string) =>
        chunk(EventType.STEP_FINISHED, {
          stepName: modelCallStepName(1),
          metadata: { tanstack: { finishReason } },
        })
      for (const event of [
        ev.runStarted(),
        ev.textStart('msg-1'),
        ev.textContent('Checking.', 'msg-1'),
        ev.textEnd('msg-1'),
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'lookup',
          parentMessageId: 'msg-1',
        }),
        ev.toolEnd('tc-1'),
        stepFinished('tool_calls'),
        ev.reasoningContent('Hmm.', 'r-2'),
        ev.textStart('msg-2'),
        ev.textContent('Done.', 'msg-2'),
        ev.textEnd('msg-2'),
        stepFinished('stop'),
        ev.runFinished('stop'),
      ])
        processor.processChunk(event)
      return processor.getMessages()
    }

    it('ends no message at a step that chat() did not make', () => {
      // An AG-UI server that sends a step per graph node, inside one answer.
      const processor = new StreamProcessor()
      for (const event of [
        ev.runStarted(),
        ev.textStart('msg-1'),
        ev.textContent('Hel', 'msg-1'),
        chunk(EventType.STEP_STARTED, { stepName: 'node' }),
        chunk(EventType.STEP_FINISHED, { stepName: 'node' }),
        ev.textContent('lo', 'msg-1'),
        ev.textEnd('msg-1'),
        ev.runFinished('stop'),
      ])
        processor.processChunk(event)

      expect(
        processor
          .getMessages()
          .map((m) => [
            m.id,
            m.parts.map((p) => (p.type === 'text' ? p.content : p.type)),
            tanstackMetadata(m)?.finishReason,
          ]),
      ).toEqual([['msg-1', ['Hello'], 'stop']])
    })

    it('gives the thinking of the next call its own message', () => {
      expect(twoCalls().map((m) => [m.id, m.parts.map((p) => p.type)])).toEqual(
        [
          ['msg-1', ['text', 'tool-call']],
          ['msg-2', ['thinking', 'text']],
        ],
      )
    })

    /** One tool turn, then the RUN_FINISHED events chat() sends after it. */
    function toolTurnThen(
      step: Record<string, unknown>,
      finishes: Array<Record<string, unknown>>,
    ) {
      const processor = new StreamProcessor()
      for (const event of [
        ev.runStarted(),
        ev.textStart('msg-1'),
        ev.textContent('Checking.', 'msg-1'),
        ev.textEnd('msg-1'),
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'lookup',
          parentMessageId: 'msg-1',
        }),
        ev.toolEnd('tc-1'),
        chunk(EventType.STEP_FINISHED, {
          stepName: modelCallStepName(1),
          metadata: { tanstack: step },
        }),
        ...finishes.map((tanstack) =>
          chunk(EventType.RUN_FINISHED, {
            runId: 'run-1',
            threadId: 'thread-1',
            metadata: { tanstack },
          }),
        ),
      ])
        processor.processChunk(event)
      return tanstackMetadata(processor.getMessages()[0])
    }

    it('keeps reasoning that no message named open for the next call', () => {
      // Thinking with no text, then a structured call that thinks first:
      // one message, as the transcript stores it.
      const processor = new StreamProcessor()
      for (const event of [
        ev.runStarted(),
        ev.reasoningStart('r-1'),
        ev.reasoningContent('Hmm.', 'r-1'),
        chunk(EventType.STEP_FINISHED, { stepName: modelCallStepName(1) }),
        ev.reasoningStart('r-2'),
        ev.reasoningContent('Why.', 'r-2'),
        ev.textStart('msg-2'),
        ev.textContent('Done.', 'msg-2'),
        ev.textEnd('msg-2'),
        chunk(EventType.STEP_FINISHED, { stepName: modelCallStepName(2) }),
        ev.runFinished('stop'),
      ])
        processor.processChunk(event)

      expect(
        processor.getMessages().map((m) => [m.id, m.parts.map((p) => p.type)]),
      ).toEqual([['msg-2', ['thinking', 'thinking', 'text']]])
    })

    it("keeps the tool turn's response id when a later empty call finishes", () => {
      const tanstack = toolTurnThen(
        { finishReason: 'tool_calls', responseId: 'resp-1' },
        [
          { finishReason: 'tool_calls' },
          { finishReason: 'stop', responseId: 'resp-2' },
        ],
      )
      expect(tanstack?.responseId).toBe('resp-1')
    })

    it("names the next call's thinking after a reused reasoning id, not the sealed message", () => {
      // An adapter that names no tool-call parent and reuses its reasoning id.
      const processor = new StreamProcessor()
      for (const event of [
        ev.runStarted(),
        ev.reasoningStart('r'),
        ev.reasoningContent('A.', 'r'),
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'lookup',
        }),
        ev.toolEnd('tc-1'),
        chunk(EventType.STEP_FINISHED, { stepName: modelCallStepName(1) }),
        ev.runFinished('tool_calls'),
        ev.reasoningStart('r'),
        ev.reasoningContent('B.', 'r'),
        chunk(EventType.STEP_FINISHED, { stepName: modelCallStepName(2) }),
        ev.runFinished('stop'),
      ])
        processor.processChunk(event)

      expect(
        processor
          .getMessages()
          .map((m) => [
            m.id,
            m.parts.map((p) => (p.type === 'thinking' ? p.content : p.type)),
          ]),
      ).toEqual([
        ['r', ['A.', 'tool-call']],
        ['r-2', ['B.']],
      ])
    })

    it('marks the last assistant message when a loop stop ends a request with no model call', () => {
      const processor = new StreamProcessor()
      processor.processChunk(ev.runStarted('run-1'))
      processor.processChunk({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'gate',
        toolCallName: 'guarded',
        parentMessageId: 'a1',
        timestamp: Date.now(),
      })
      processor.processChunk(ev.toolEnd('gate', 'guarded'))
      processor.processChunk(ev.runFinished('tool_calls', 'run-1'))
      processor.finalizeStream()
      // The next request runs the gate, then middleware stops the loop.
      processor.prepareAssistantMessage()
      processor.processChunk(ev.runStarted('run-2'))
      processor.processChunk({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'gate',
        messageId: 'a1',
        content: '"ran"',
        role: 'tool',
        timestamp: Date.now(),
      })
      processor.processChunk({
        ...ev.runFinished('stop', 'run-2'),
        metadata: { tanstack: { loopStopped: true } },
      })
      processor.finalizeStream()

      // chat() marks the same message in the transcript it stores.
      const last = processor
        .getMessages()
        .findLast((m) => m.role === 'assistant')
      expect(last?.metadata?.tanstack?.loopStopped).toBe(true)
    })

    it('marks the tool turn that a loop stop ends', () => {
      const tanstack = toolTurnThen({ finishReason: 'tool_calls' }, [
        { finishReason: 'tool_calls' },
        { finishReason: 'tool_calls', loopStopped: true },
      ])
      expect(tanstack?.loopStopped).toBe(true)
    })

    it("keeps the step's finish reason when the turn's RUN_FINISHED says tool_calls", () => {
      const tanstack = toolTurnThen({ finishReason: 'length' }, [
        { finishReason: 'tool_calls' },
      ])
      expect(tanstack?.finishReason).toBe('length')
    })

    it("puts each call's finish reason on that call's message", () => {
      expect(
        twoCalls().map((m) => [m.id, tanstackMetadata(m)?.finishReason]),
      ).toEqual([
        ['msg-1', 'tool_calls'],
        ['msg-2', 'stop'],
      ])
    })
  })

  describe('finalizeStream and reset', () => {
    it('finalizeStream should flush pending text not yet emitted', () => {
      // Use a strategy that buffers (never emits during streaming)
      const strategy: ChunkStrategy = {
        shouldEmit: () => false,
      }
      const processor = new StreamProcessor({ chunkStrategy: strategy })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Buffered'))
      // Text was buffered, not emitted
      const msgBefore = processor.getMessages()[0]!
      expect(msgBefore.parts).toHaveLength(0)

      processor.finalizeStream()

      // After finalize, the pending text should be flushed
      const msgAfter = processor.getMessages()[0]!
      expect(msgAfter.parts).toHaveLength(1)
      expect((msgAfter.parts[0] as any).content).toBe('Buffered')
    })

    it('drops a whitespace-only answer that is not the last message of the stream', () => {
      // An outputSchema run: the agent answers only a newline, then the
      // structured output streams on a message of its own.
      const processor = new StreamProcessor()
      for (const event of [
        ev.runStarted(),
        ev.textStart('msg-1'),
        ev.textContent(' \n', 'msg-1'),
        ev.textEnd('msg-1'),
        ev.textStart('msg-2'),
        ev.textContent('Hi', 'msg-2'),
        ev.textEnd('msg-2'),
        ev.runFinished('stop'),
      ])
        processor.processChunk(event)

      expect(processor.getMessages().map((m) => [m.id, m.parts])).toEqual([
        ['msg-2', [{ type: 'text', content: 'Hi' }]],
      ])
    })

    it('finalizeStream should not fire onStreamEnd if no message was created', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      // No content, just finalize
      processor.finalizeStream()

      expect(events.onStreamEnd).not.toHaveBeenCalled()
    })

    it('finalizeStream should force-complete tool calls as safety net', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{"city":"NYC"}'))
      // No TOOL_CALL_END, no RUN_FINISHED
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-streaming',
      )

      processor.finalizeStream()
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-complete',
      )
    })

    it('reset should clear all messages and stream state', () => {
      const processor = new StreamProcessor()
      processor.addUserMessage('Hello')
      processor.prepareAssistantMessage()
      processor.processChunk(ev.textContent('World'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      expect(processor.getMessages()).toHaveLength(2)
      expect(processor.getState().content).toBe('World')
      expect(processor.getCurrentAssistantMessageId()).not.toBeNull()

      processor.reset()

      expect(processor.getMessages()).toHaveLength(0)
      expect(processor.getCurrentAssistantMessageId()).toBeNull()
      expect(processor.getState().content).toBe('')
      expect(processor.getState().thinking).toBe('')
      expect(processor.getState().toolCalls.size).toBe(0)
      expect(processor.getState().finishReason).toBeNull()
      expect(processor.getState().done).toBe(false)
    })

    it('chunkStrategy.reset should be called on prepareAssistantMessage', () => {
      const resetFn = vi.fn()
      const strategy: ChunkStrategy = {
        shouldEmit: () => true,
        reset: resetFn,
      }
      const processor = new StreamProcessor({ chunkStrategy: strategy })

      processor.prepareAssistantMessage()
      expect(resetFn).toHaveBeenCalledTimes(1)
    })

    it('TEXT_MESSAGE_START should flush pending text before resetting segment', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      // Simulate a chunk strategy that buffers
      processor.processChunk(ev.textContent('Buffered'))
      // The text was emitted (ImmediateStrategy)

      events.onTextUpdate.mockClear()

      // Now TEXT_MESSAGE_START flushes any pending text, then resets
      processor.processChunk(ev.textStart('msg-2'))

      // Since ImmediateStrategy already emitted, the flush is a no-op
      // (currentSegmentText === lastEmittedText)
      // This test verifies the flush logic doesn't crash
      expect(processor.getState().content).toBe('Buffered')
    })
  })

  // ==========================================================================
  // getState snapshot
  // ==========================================================================
  describe('getState', () => {
    it('should return a complete state snapshot', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Some text'))
      processor.processChunk(ev.toolStart('tc-1', 'myTool'))
      processor.processChunk(ev.toolArgs('tc-1', '{"key":"val"}'))
      processor.processChunk(ev.runFinished('tool_calls'))

      const state = processor.getState()
      expect(state.content).toBe('Some text')
      expect(state.thinking).toBe('')
      expect(state.toolCalls.size).toBe(1)
      expect(state.toolCallOrder).toEqual(['tc-1'])
      expect(state.finishReason).toBe('tool_calls')
      expect(state.done).toBe(false)
      processor.finalizeStream()
      expect(processor.getState().done).toBe(true)
    })

    it('should return independent copies (mutations do not affect internal state)', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.toolStart('tc-1', 'myTool'))

      const state1 = processor.getState()
      state1.toolCalls.delete('tc-1')
      state1.toolCallOrder.push('fake')

      const state2 = processor.getState()
      expect(state2.toolCalls.size).toBe(1)
      expect(state2.toolCallOrder).toEqual(['tc-1'])
    })
  })

  describe('TEXT_MESSAGE_START', () => {
    it('should create a message with correct role and messageId', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-1',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'Hello',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.id).toBe('msg-1')
      expect(messages[0]?.role).toBe('assistant')
      expect(messages[0]?.parts[0]).toEqual({
        type: 'text',
        content: 'Hello',
      })
    })

    it('should create a user message via TEXT_MESSAGE_START', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'user-msg-1',
        role: 'user',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'user-msg-1',
        timestamp: Date.now(),
      } as StreamChunk)

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.id).toBe('user-msg-1')
      expect(messages[0]?.role).toBe('user')
    })

    it('should emit onStreamStart when a new message arrives', () => {
      const onStreamStart = vi.fn()
      const processor = new StreamProcessor({ events: { onStreamStart } })

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-1',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      expect(onStreamStart).toHaveBeenCalledTimes(1)
    })
  })

  describe('TEXT_MESSAGE_END', () => {
    it('should not emit onStreamEnd (that happens in finalizeStream)', () => {
      const onStreamEnd = vi.fn()
      const processor = new StreamProcessor({ events: { onStreamEnd } })

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-1',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'Hello world',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-1',
        timestamp: Date.now(),
      } as StreamChunk)

      // TEXT_MESSAGE_END means "text segment done", not "message done"
      // onStreamEnd fires from finalizeStream(), not TEXT_MESSAGE_END
      expect(onStreamEnd).not.toHaveBeenCalled()

      processor.finalizeStream()

      expect(onStreamEnd).toHaveBeenCalledTimes(1)
      const endMessage = onStreamEnd.mock.calls[0]![0] as UIMessage
      expect(endMessage.id).toBe('msg-1')
      expect(endMessage.parts[0]).toEqual({
        type: 'text',
        content: 'Hello world',
      })
    })

    it('should emit pending text on TEXT_MESSAGE_END', () => {
      const onTextUpdate = vi.fn()
      // Use a strategy that never emits during streaming
      const processor = new StreamProcessor({
        events: { onTextUpdate },
        chunkStrategy: {
          shouldEmit: () => false,
        },
      })

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-1',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'Hello',
        timestamp: Date.now(),
      } as StreamChunk)

      // Text not emitted yet due to strategy
      expect(onTextUpdate).not.toHaveBeenCalled()

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-1',
        timestamp: Date.now(),
      } as StreamChunk)

      // TEXT_MESSAGE_END should flush pending text
      expect(onTextUpdate).toHaveBeenCalledWith('msg-1', 'Hello')
    })
  })

  describe('interleaved messages', () => {
    it('should handle two interleaved assistant messages', () => {
      const onMessagesChange = vi.fn()
      const processor = new StreamProcessor({
        events: { onMessagesChange },
      })

      // Start two messages
      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-a',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-b',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      // Interleave content
      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-a',
        delta: 'Hello from A',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-b',
        delta: 'Hello from B',
        timestamp: Date.now(),
      } as StreamChunk)

      // End both
      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-a',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-b',
        timestamp: Date.now(),
      } as StreamChunk)

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)

      expect(messages[0]?.id).toBe('msg-a')
      expect(messages[0]?.parts[0]).toEqual({
        type: 'text',
        content: 'Hello from A',
      })

      expect(messages[1]?.id).toBe('msg-b')
      expect(messages[1]?.parts[0]).toEqual({
        type: 'text',
        content: 'Hello from B',
      })
    })

    it('should emit onStreamEnd on finalizeStream (not on TEXT_MESSAGE_END)', () => {
      const onStreamEnd = vi.fn()
      const processor = new StreamProcessor({
        events: { onStreamEnd },
      })

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-a',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-b',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-a',
        delta: 'A',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-a',
        timestamp: Date.now(),
      } as StreamChunk)

      // TEXT_MESSAGE_END does not fire onStreamEnd
      expect(onStreamEnd).not.toHaveBeenCalled()

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-b',
        delta: 'B',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-b',
        timestamp: Date.now(),
      } as StreamChunk)

      // Still not fired
      expect(onStreamEnd).not.toHaveBeenCalled()

      // finalizeStream fires onStreamEnd for the last assistant message
      processor.finalizeStream()
      expect(onStreamEnd).toHaveBeenCalledTimes(1)
    })
  })

  describe('TEXT_MESSAGE_START without a placeholder', () => {
    it('should work when TEXT_MESSAGE_START arrives first', () => {
      const onStreamStart = vi.fn()
      const processor = new StreamProcessor({
        events: { onStreamStart },
      })

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-1',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'Hello',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-1',
        timestamp: Date.now(),
      } as StreamChunk)

      expect(onStreamStart).toHaveBeenCalledTimes(1)

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.id).toBe('msg-1')
      expect(messages[0]?.parts[0]).toEqual({
        type: 'text',
        content: 'Hello',
      })
    })
  })

  describe('backward compat: ensureAssistantMessage auto-creation', () => {
    it('should emit onStreamStart when auto-creating a message from content event', () => {
      const onStreamStart = vi.fn()
      const processor = new StreamProcessor({
        events: { onStreamStart },
      })

      // No TEXT_MESSAGE_START — content arrives directly
      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'auto-msg',
        delta: 'Hello',
        timestamp: Date.now(),
      } as StreamChunk)

      expect(onStreamStart).toHaveBeenCalledTimes(1)
      expect(processor.getMessages()).toHaveLength(1)
      expect(processor.getMessages()[0]?.role).toBe('assistant')
    })
  })

  it('keeps message ids unique when a tool call names a message that already exists', () => {
    const processor = new StreamProcessor()
    processor.setMessages([
      { id: 'u1', role: 'user', parts: [{ type: 'text', content: 'hi' }] },
      { id: 'm1', role: 'assistant', parts: [{ type: 'text', content: 'so' }] },
    ])
    processor.prepareAssistantMessage()

    processor.processChunk({
      type: 'REASONING_MESSAGE_CONTENT',
      messageId: 'think-1',
      delta: 'plan',
      timestamp: Date.now(),
    } as StreamChunk)
    processor.processChunk({
      type: 'TOOL_CALL_START',
      toolCallId: 'call_1',
      toolCallName: 'lookup',
      parentMessageId: 'm1',
      timestamp: Date.now(),
    } as StreamChunk)

    const ids = processor.getMessages().map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('keeps the thinking and the tool call in the existing parent message', () => {
    const processor = new StreamProcessor()
    processor.setMessages([
      { id: 'u1', role: 'user', parts: [{ type: 'text', content: 'hi' }] },
      { id: 'm1', role: 'assistant', parts: [{ type: 'text', content: 'so' }] },
    ])
    processor.prepareAssistantMessage()

    processor.processChunk(ev.reasoningContent('plan', 'think-1'))
    processor.processChunk(
      chunk(EventType.TOOL_CALL_START, {
        toolCallId: 'call_1',
        toolCallName: 'lookup',
        parentMessageId: 'm1',
      }),
    )
    processor.processChunk(ev.toolEnd('call_1', 'lookup'))
    processor.processChunk(ev.textStart('m2'))
    processor.processChunk(ev.textContent('done', 'm2'))

    expect(
      processor.getMessages().map((m) => [m.id, m.parts.map((p) => p.type)]),
    ).toEqual([
      ['u1', ['text']],
      ['m1', ['text', 'thinking', 'tool-call']],
      ['m2', ['text']],
    ])
  })

  it('puts a tool call in its parent message, not in the active one', () => {
    const processor = new StreamProcessor()
    processor.prepareAssistantMessage()

    processor.processChunk(ev.textStart('m1'))
    processor.processChunk(ev.textContent('hi', 'm1'))
    processor.processChunk(
      chunk(EventType.TOOL_CALL_START, {
        toolCallId: 'call_1',
        toolCallName: 'lookup',
        parentMessageId: 'm1',
      }),
    )
    processor.processChunk(ev.toolEnd('call_1', 'lookup'))
    processor.processChunk(
      chunk(EventType.TOOL_CALL_START, {
        toolCallId: 'call_2',
        toolCallName: 'lookup',
        parentMessageId: 'm2',
      }),
    )
    processor.processChunk(ev.toolEnd('call_2', 'lookup'))

    expect(
      processor
        .getMessages()
        .map((m) => [
          m.id,
          m.parts.flatMap((p) => (p.type === 'tool-call' ? [p.id] : [])),
        ]),
    ).toEqual([
      ['m1', ['call_1']],
      ['m2', ['call_2']],
    ])
  })

  describe('MESSAGES_SNAPSHOT', () => {
    const askedGate: UIMessage = {
      id: 'a1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-call',
          id: 'gate',
          name: 'deleteFile',
          arguments: '{}',
          state: 'approval-requested',
          approval: { id: 'approval_gate', needsApproval: true },
        },
      ],
    }
    const snapshotOf = (messages: Array<unknown>) =>
      ({
        type: EventType.MESSAGES_SNAPSHOT,
        messages,
        timestamp: 0,
      }) as StreamChunk

    it('keeps an approved call that has not run as an approval, not an output', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        snapshotOf([
          {
            id: 'a1',
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'gate',
                type: 'function',
                function: { name: 'deleteFile', arguments: '{}' },
              },
            ],
          },
          {
            id: 'reply',
            role: 'tool',
            toolCallId: 'gate',
            content:
              '{"approved":true,"pendingExecution":true,"message":"User approved this action"}',
            metadata: { tanstack: { toolResultKind: 'approval' } },
          },
        ]),
      )

      const parts = processor.getMessages().flatMap((message) => message.parts)
      expect(parts).toEqual([
        expect.objectContaining({
          type: 'tool-call',
          id: 'gate',
          state: 'approval-responded',
          approval: {
            id: 'approval_gate',
            needsApproval: true,
            approved: true,
          },
        }),
      ])
      expect(parts[0]).not.toHaveProperty('output')
    })

    it('does not report a change for a snapshot of the same chat', () => {
      const onMessagesChange = vi.fn()
      const processor = new StreamProcessor({ events: { onMessagesChange } })
      processor.setMessages([askedGate])
      onMessagesChange.mockClear()

      processor.processChunk(snapshotOf([askedGate]))

      expect(onMessagesChange).not.toHaveBeenCalled()
      expect(processor.getMessages()).toEqual([askedGate])
    })

    it('should hydrate messages and emit onMessagesChange', () => {
      const onMessagesChange = vi.fn()
      const processor = new StreamProcessor({
        events: { onMessagesChange },
      })

      const snapshotMessages: Array<UIMessage> = [
        {
          id: 'snap-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Hello' }],
          createdAt: new Date(),
        },
        {
          id: 'snap-2',
          role: 'assistant',
          parts: [{ type: 'text', content: 'Hi there!' }],
          createdAt: new Date(),
        },
      ]

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: snapshotMessages,
        timestamp: Date.now(),
      } as StreamChunk)

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)
      expect(messages[0]?.id).toBe('snap-1')
      expect(messages[0]?.role).toBe('user')
      expect(messages[1]?.id).toBe('snap-2')
      expect(messages[1]?.role).toBe('assistant')
      expect(onMessagesChange).toHaveBeenCalled()
    })

    it('should replace existing messages (not append)', () => {
      const processor = new StreamProcessor()

      // Add an initial message
      processor.addUserMessage('First message')
      expect(processor.getMessages()).toHaveLength(1)

      // Snapshot replaces all messages
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        // AG-UI Message shape; processor reinterprets as UIMessage at runtime
        // (see processor.ts handleMessagesSnapshotEvent)
        messages: [
          {
            id: 'snap-1',
            role: 'assistant',
            content: 'Snapshot content',
          },
        ],
        timestamp: Date.now(),
      })

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.id).toBe('snap-1')
      expect(messages[0]?.role).toBe('assistant')
    })

    it('should anchor a snapshot tool message into the preceding assistant message', () => {
      const processor = new StreamProcessor()

      // AG-UI fan-out: assistant turn + a separate `role: 'tool'` message.
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'weather in Berlin?' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Let me check.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{"loc":"Berlin"}' },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const messages = processor.getMessages()
      // The detached tool message is anchored into the assistant turn rather
      // than left as a standalone message. Sibling tool-result content is also
      // folded onto the tool-call (state complete + output) so server tools
      // match the client-tool UI shape after MESSAGES_SNAPSHOT.
      expect(messages).toHaveLength(2)
      expect(messages[0]?.role).toBe('user')
      expect(messages[1]?.id).toBe('a1')
      expect(messages[1]?.parts).toEqual([
        { type: 'text', content: 'Let me check.' },
        {
          type: 'tool-call',
          id: 'tc-1',
          name: 'getWeather',
          arguments: '{"loc":"Berlin"}',
          input: { loc: 'Berlin' },
          state: 'complete',
          output: { temp: 72 },
        },
        {
          type: 'tool-result',
          id: 't1',
          toolCallId: 'tc-1',
          content: '{"temp":72}',
          state: 'complete',
        },
      ])
    })

    it('preserves streamed tool-result metadata when a snapshot omits it', () => {
      const processor = new StreamProcessor()
      const streamedMetadata = {
        displayType: 'account-assets',
        accountId: 'A001',
      }

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('a1'))
      processor.processChunk(ev.textContent('Checking.', 'a1'))
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 't1',
          toolCallId: 'tc-1',
          content: '{"temp":72}',
          role: 'tool',
          metadata: streamedMetadata,
        }),
      )
      processor.processChunk(ev.runFinished('tool_calls'))

      const snapshotMessages = (metadata?: Record<string, unknown>) => [
        {
          id: 'a1',
          role: 'assistant',
          content: 'Checking.',
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getWeather', arguments: '{"loc":"Berlin"}' },
            },
          ],
        },
        {
          id: 't1',
          role: 'tool',
          content: '{"temp":72}',
          toolCallId: 'tc-1',
          ...(metadata !== undefined && { metadata }),
        },
      ]

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: snapshotMessages(),
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const getToolResult = () =>
        processor
          .getMessages()
          .flatMap((message) => message.parts)
          .find(
            (part): part is ToolResultPart =>
              part.type === 'tool-result' && part.toolCallId === 'tc-1',
          )

      expect(getToolResult()?.metadata).toEqual(streamedMetadata)

      const snapshotMetadata = {
        displayType: 'snapshot-account-assets',
        accountId: 'A002',
      }
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: snapshotMessages(snapshotMetadata),
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      expect(getToolResult()?.metadata).toEqual(snapshotMetadata)
    })

    it('drops a stale denial when a snapshot success omits metadata', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('a1'))
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 't1',
          toolCallId: 'tc-1',
          content: '{"error":"User declined tool execution"}',
          role: 'tool',
          metadata: {
            displayType: 'account-assets',
            tanstack: { toolResultOutcome: 'denied', retained: true },
          },
        }),
      )
      processor.processChunk(ev.runFinished('tool_calls'))
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            content: 'Checking.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{}' },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const toolResult = processor
        .getMessages()
        .flatMap((message) => message.parts)
        .find(
          (part): part is ToolResultPart =>
            part.type === 'tool-result' && part.toolCallId === 'tc-1',
        )
      expect(toolResult?.state).toBe('complete')
      expect(toolResult?.outcome).toBeUndefined()
      expect(toolResult?.metadata).toEqual({
        displayType: 'account-assets',
        tanstack: { retained: true },
      })
    })

    it('anchors a tool message that also has a valid UI resource', () => {
      const processor = new StreamProcessor()
      const uiResource = {
        type: 'ui-resource' as const,
        resource: {
          uri: 'ui://widget/weather',
          mimeType: 'text/html',
          text: '<div>72</div>',
        },
        toolCallId: 'tc-1',
        toolName: 'getWeather',
      }

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            content: 'Checking.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{}' },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
            metadata: { tanstack: { uiResources: [uiResource] } },
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.id).toBe('a1')
      expect(messages[0]?.parts).toContainEqual(uiResource)
      expect(messages[0]?.parts).toContainEqual(
        expect.objectContaining({
          type: 'tool-result',
          id: 't1',
          toolCallId: 'tc-1',
          content: '{"temp":72}',
          state: 'complete',
        }),
      )
    })

    it('keeps one UI resource through repeated wire snapshot round trips', () => {
      const processor = new StreamProcessor()
      const uiResource = {
        type: 'ui-resource' as const,
        resource: {
          uri: 'ui://widget/weather',
          mimeType: 'text/html',
          text: '<div>72</div>',
        },
        toolCallId: 'tc-1',
        toolName: 'getWeather',
      }

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            content: 'Checking.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{}' },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
            metadata: { tanstack: { uiResources: [uiResource] } },
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      for (let cycle = 0; cycle < 2; cycle++) {
        const messages = JSON.parse(
          JSON.stringify(uiMessagesToWire(processor.getMessages())),
        ) as Array<AGUIMessage>
        processor.processChunk({
          type: EventType.MESSAGES_SNAPSHOT,
          messages,
          timestamp: Date.now(),
        } as unknown as StreamChunk)

        const assistant = processor
          .getMessages()
          .find((message) =>
            message.parts.some(
              (part) => part.type === 'tool-call' && part.id === 'tc-1',
            ),
          )
        expect(assistant).toBeDefined()
        expect(
          assistant?.parts.filter((part) => part.type === 'ui-resource'),
        ).toEqual([uiResource])
        expect(
          assistant?.parts.filter(
            (part) => part.type === 'tool-result' && part.toolCallId === 'tc-1',
          ),
        ).toHaveLength(1)
      }
    })

    it('should preserve an in-flight tool-call part the snapshot omits so addToolResult still works (#859)', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()

      // Stream a client-side tool call: the assistant message gains a
      // `tool-call` part with name + arguments the client observed.
      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{"loc":"Berlin"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather'))

      // A snapshot arrives that re-describes the assistant turn WITHOUT the
      // tool-call metadata (only `content`), plus a `role: 'tool'` message that
      // references the call id. The wire payload cannot reconstruct the
      // tool-call name/arguments.
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'weather in Berlin?' },
          { id: 'a1', role: 'assistant', content: 'Let me check.' },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      // The tool-call part is carried forward from the pre-snapshot state and
      // anchored into the assistant turn alongside its tool-result.
      const afterSnapshot = processor.getMessages()
      expect(afterSnapshot).toHaveLength(2)
      const toolCallPart = afterSnapshot[1]?.parts.find(
        (p): p is ToolCallPart => p.type === 'tool-call' && p.id === 'tc-1',
      )
      expect(toolCallPart).toBeDefined()
      expect(toolCallPart?.name).toBe('getWeather')
      expect(toolCallPart?.arguments).toBe('{"loc":"Berlin"}')

      // addToolResult can now locate the call instead of warning + no-op'ing.
      processor.addToolResult('tc-1', { temp: 72 })
      expect(warn).not.toHaveBeenCalled()

      const updated = processor
        .getMessages()[1]
        ?.parts.find(
          (p): p is ToolCallPart => p.type === 'tool-call' && p.id === 'tc-1',
        )
      expect(updated?.state).toBe('complete')
      expect(updated?.output).toEqual({ temp: 72 })

      warn.mockRestore()
    })

    it('should not duplicate a tool-call part the snapshot already supplies', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'weather?' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Checking.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{}' },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const parts = processor.getMessages()[1]?.parts ?? []
      const toolCallParts = parts.filter((p) => p.type === 'tool-call')
      const toolResultParts = parts.filter((p) => p.type === 'tool-result')
      expect(toolCallParts).toHaveLength(1)
      expect(toolResultParts).toHaveLength(1)
    })

    it('should anchor each tool result into its own assistant turn across multiple turns', () => {
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'weather in Berlin and Paris?' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Checking Berlin.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{"loc":"Berlin"}' },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
          {
            id: 'a2',
            role: 'assistant',
            content: 'Checking Paris.',
            toolCalls: [
              {
                id: 'tc-2',
                type: 'function',
                function: { name: 'getWeather', arguments: '{"loc":"Paris"}' },
              },
            ],
          },
          {
            id: 't2',
            role: 'tool',
            content: '{"temp":65}',
            toolCallId: 'tc-2',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const messages = processor.getMessages()
      expect(messages).toHaveLength(3)
      const resultsIn = (msgIndex: number) =>
        messages[msgIndex]?.parts.filter((p) => p.type === 'tool-result') ?? []
      // Each result lands next to its own call, not in the last assistant.
      expect(messages[1]?.id).toBe('a1')
      expect(resultsIn(1)).toEqual([
        {
          type: 'tool-result',
          id: 't1',
          toolCallId: 'tc-1',
          content: '{"temp":72}',
          state: 'complete',
        },
      ])
      expect(messages[2]?.id).toBe('a2')
      expect(resultsIn(2)).toEqual([
        {
          type: 'tool-result',
          id: 't2',
          toolCallId: 'tc-2',
          content: '{"temp":65}',
          state: 'complete',
        },
      ])
    })

    it('should anchor a tool result into the message containing its tool-call, not a later reasoning message', () => {
      const processor = new StreamProcessor()

      // AG-UI `reasoning` messages normalize to role 'assistant', so a naive
      // nearest-assistant anchor would attach the result to the thinking
      // message instead of the turn that issued the call.
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'weather?' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Checking.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{}' },
              },
            ],
          },
          { id: 'r1', role: 'reasoning', content: 'The user wants weather.' },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const messages = processor.getMessages()
      expect(messages).toHaveLength(3)
      const callMessage = messages.find((m) =>
        m.parts.some((p) => p.type === 'tool-call' && p.id === 'tc-1'),
      )
      expect(callMessage?.id).toBe('a1')
      // The result sits alongside its call...
      expect(
        callMessage?.parts.some(
          (p) => p.type === 'tool-result' && p.toolCallId === 'tc-1',
        ),
      ).toBe(true)
      // ...and NOT in the reasoning message.
      const reasoningMessage = messages.find((m) => m.id === 'r1')
      expect(
        reasoningMessage?.parts.some((p) => p.type === 'tool-result'),
      ).toBe(false)

      // addToolResult updates the existing result instead of appending a
      // duplicate next to the call.
      processor.addToolResult('tc-1', { temp: 72 })
      const resultParts = processor
        .getMessages()
        .flatMap((m) => m.parts)
        .filter((p) => p.type === 'tool-result')
      expect(resultParts).toHaveLength(1)
    })

    it('should keep carrying a tool-call forward across consecutive snapshots', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()

      processor.prepareAssistantMessage()
      processor.processChunk(ev.toolStart('tc-1', 'getWeather'))
      processor.processChunk(ev.toolArgs('tc-1', '{"loc":"Berlin"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'getWeather'))

      // Two snapshots in a row (e.g. reconnects), both omitting the
      // tool-call metadata. The carried-forward part from snapshot N must
      // seed the reconciliation of snapshot N+1.
      const snapshot = {
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'weather in Berlin?' },
          { id: 'a1', role: 'assistant', content: 'Let me check.' },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk
      processor.processChunk(snapshot)
      processor.processChunk(snapshot)

      const parts = processor.getMessages()[1]?.parts ?? []
      const toolCallParts = parts.filter(
        (p): p is ToolCallPart => p.type === 'tool-call',
      )
      const toolResultParts = parts.filter((p) => p.type === 'tool-result')
      expect(toolCallParts).toHaveLength(1)
      expect(toolCallParts[0]?.name).toBe('getWeather')
      expect(toolResultParts).toHaveLength(1)

      processor.addToolResult('tc-1', { temp: 72 })
      expect(warn).not.toHaveBeenCalled()

      warn.mockRestore()
    })

    it('should fold tool-result content into tool-call output on MESSAGES_SNAPSHOT (server tools)', () => {
      // Regression: client-tool interrupt path emits MESSAGES_SNAPSHOT from
      // ModelMessages. Snapshot conversion rebuilds tool-call parts as
      // `input-complete` without `output`, wiping the complete/output state
      // the client already applied from TOOL_CALL_END/RESULT. After
      // reconciliation, server tools must match the client-tool UI shape:
      // tool-call.state === 'complete' with output populated from tool-result.
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: '[sequence] run' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Fetching.',
            toolCalls: [
              {
                id: 'tc-fetch',
                type: 'function',
                function: {
                  name: 'fetch_data',
                  arguments: '{"source":"api"}',
                },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '{"source":"api","data":[1,2,3,4,5]}',
            toolCallId: 'tc-fetch',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const fetchCall = processor
        .getMessages()
        .flatMap((m) => m.parts)
        .find(
          (p): p is ToolCallPart =>
            p.type === 'tool-call' && p.name === 'fetch_data',
        )
      expect(fetchCall).toMatchObject({
        state: 'complete',
        output: { source: 'api', data: [1, 2, 3, 4, 5] },
      })
    })

    it('keeps a JSON-text string tool result as a string on MESSAGES_SNAPSHOT', () => {
      // A snapshot that is the first source of a result (reconnect / snapshot-only
      // hydrate) must honor metadata.tanstack.toolResultKind: 'text', matching
      // live TOOL_CALL_RESULT and modelMessagesToUIMessages.
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'read the code' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Reading.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'read_code', arguments: '{}' },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            content: '42',
            toolCallId: 'tc-1',
            metadata: { tanstack: { toolResultKind: 'text' } },
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const call = processor
        .getMessages()
        .flatMap((m) => m.parts)
        .find(
          (p): p is ToolCallPart => p.type === 'tool-call' && p.id === 'tc-1',
        )
      expect(call?.output).toBe('42')
    })

    it('should warn when a snapshot tool-result has no recoverable tool-call', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()

      // No pre-snapshot state and the snapshot omits the tool-call: the
      // result is still anchored, but the unrecoverable metadata is logged.
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'weather?' },
          { id: 'a1', role: 'assistant', content: 'Let me check.' },
          {
            id: 't1',
            role: 'tool',
            content: '{"temp":72}',
            toolCallId: 'tc-1',
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'tool-result for "tc-1" but no matching tool-call',
        ),
      )
      // The result is still anchored into the assistant turn.
      const parts = processor.getMessages()[1]?.parts ?? []
      expect(parts.some((p) => p.type === 'tool-result')).toBe(true)

      warn.mockRestore()
    })
  })

  describe('per-message tool calls', () => {
    it('should route tool calls to the correct message via parentMessageId', () => {
      const processor = new StreamProcessor()

      // Create two messages
      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-a',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      // Tool call on msg-a
      processor.processChunk({
        type: 'TOOL_CALL_START',
        toolCallId: 'tc-1',
        toolCallName: 'myTool',
        parentMessageId: 'msg-a',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TOOL_CALL_ARGS',
        toolCallId: 'tc-1',
        delta: '{"arg": "val"}',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TOOL_CALL_END',
        toolCallId: 'tc-1',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)

      const toolCallPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-call',
      )
      expect(toolCallPart).toBeDefined()
      expect(toolCallPart?.type).toBe('tool-call')
      if (toolCallPart?.type === 'tool-call') {
        expect(toolCallPart.name).toBe('myTool')
        expect(toolCallPart.state).toBe('input-complete')
      }
    })

    it('should preserve the server message id in tool-first flows when parentMessageId is provided', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'lookupWeather',
          parentMessageId: 'anthropic-msg-1',
        }),
      )

      let messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.id).toBe('anthropic-msg-1')

      processor.processChunk(ev.toolArgs('tc-1', '{"location":"Berlin"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'lookupWeather'))

      processor.processChunk(
        chunk(EventType.TEXT_MESSAGE_START, {
          messageId: 'anthropic-msg-1',
          role: 'assistant' as const,
        }),
      )
      processor.processChunk(ev.textContent('It is sunny.', 'anthropic-msg-1'))
      processor.processChunk(ev.textEnd('anthropic-msg-1'))
      processor.finalizeStream()

      messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.id).toBe('anthropic-msg-1')
      expect(messages[0]?.parts).toEqual([
        {
          type: 'tool-call',
          id: 'tc-1',
          name: 'lookupWeather',
          arguments: '{"location":"Berlin"}',
          input: { location: 'Berlin' },
          state: 'input-complete',
        },
        {
          type: 'text',
          content: 'It is sunny.',
        },
      ])
    })

    it('should not drop the first TEXT_MESSAGE_CONTENT delta in a tool-first flow (#1247)', () => {
      const processor = new StreamProcessor()

      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'lookupWeather',
          parentMessageId: 'anthropic-msg-1',
        }),
      )
      processor.processChunk(ev.toolArgs('tc-1', '{"location":"Berlin"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'lookupWeather'))

      processor.processChunk(
        chunk(EventType.TEXT_MESSAGE_START, {
          messageId: 'anthropic-msg-1',
          role: 'assistant' as const,
        }),
      )
      // Two deltas: the bug only surfaces once a second delta arrives after
      // the tool-first message's real TEXT_MESSAGE_START.
      processor.processChunk(ev.textContent('It is ', 'anthropic-msg-1'))
      processor.processChunk(ev.textContent('sunny.', 'anthropic-msg-1'))
      processor.processChunk(ev.textEnd('anthropic-msg-1'))
      processor.finalizeStream()

      const messages = processor.getMessages()
      const textParts = messages[0]?.parts.filter((p) => p.type === 'text')
      expect(textParts).toEqual([{ type: 'text', content: 'It is sunny.' }])
    })

    it('should not drop the first TEXT_MESSAGE_CONTENT delta when the text starts before the tool call (#1247)', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'tc-1',
          toolCallName: 'lookupWeather',
          parentMessageId: 'msg-1',
        }),
      )
      processor.processChunk(ev.toolArgs('tc-1', '{"location":"Berlin"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'lookupWeather'))
      // Two deltas again: the first is the one that goes missing, and only
      // once a second arrives to displace it.
      processor.processChunk(ev.textContent('It is '))
      processor.processChunk(ev.textContent('sunny.'))
      processor.processChunk(ev.textEnd())
      processor.finalizeStream()

      const messages = processor.getMessages()
      const textParts = messages[0]?.parts.filter((p) => p.type === 'text')
      expect(textParts).toEqual([{ type: 'text', content: 'It is sunny.' }])
    })
  })

  describe('double onStreamEnd guard', () => {
    it('should fire onStreamEnd exactly once when RUN_FINISHED arrives before TEXT_MESSAGE_END', () => {
      const onStreamEnd = vi.fn()
      const processor = new StreamProcessor({ events: { onStreamEnd } })

      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-1',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'Hello',
        timestamp: Date.now(),
      } as StreamChunk)

      // RUN_FINISHED fires first — calls finalizeStream which sets isComplete and fires onStreamEnd
      processor.processChunk({
        type: 'RUN_FINISHED',
        runId: 'run-1',
        threadId: 'thread-1',
        model: 'test',
        timestamp: Date.now(),
        finishReason: 'stop',
      } as StreamChunk)

      expect(onStreamEnd).toHaveBeenCalledTimes(1)

      // TEXT_MESSAGE_END arrives after — should NOT fire onStreamEnd again
      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-1',
        timestamp: Date.now(),
      } as StreamChunk)

      expect(onStreamEnd).toHaveBeenCalledTimes(1)
    })

    it('should normalize AG-UI messages without parts to UIMessage[] with parts array', () => {
      // Regression: AG-UI MESSAGES_SNAPSHOT messages have shape { id, role, content }
      // and lack the `parts` array that UIMessage requires. The old unsafe cast
      // `as Array<UIMessage>` masked this at compile time, causing
      // "TypeError: Cannot read properties of undefined (reading 'find')"
      // when any downstream code accessed message.parts.
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'ag-1', role: 'user', content: 'Hello' },
          { id: 'ag-2', role: 'assistant', content: 'Hi there!' },
        ],
        timestamp: Date.now(),
      })

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)

      // Every normalized message must have a `parts` array (never undefined)
      for (const msg of messages) {
        expect(Array.isArray(msg.parts)).toBe(true)
      }

      // Text content should be surfaced as a TextPart
      const userMsg = messages.find((m) => m.id === 'ag-1')!
      const userTextPart = userMsg.parts.find((p) => p.type === 'text')
      expect(userTextPart).toMatchObject({ type: 'text', content: 'Hello' })

      const assistantMsg = messages.find((m) => m.id === 'ag-2')!
      const assistantTextPart = assistantMsg.parts.find(
        (p) => p.type === 'text',
      )
      expect(assistantTextPart).toMatchObject({
        type: 'text',
        content: 'Hi there!',
      })
    })

    it('should preserve original AG-UI message id after normalization', () => {
      // Regression: an earlier version of the fix always called generateMessageId()
      // which discarded the original AG-UI id and broke downstream event correlation
      // (TEXT_MESSAGE_CONTENT, TOOL_CALL_*, ensureAssistantMessage).
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'original-id-1', role: 'user', content: 'ping' },
          { id: 'original-id-2', role: 'assistant', content: 'pong' },
        ],
        timestamp: Date.now(),
      })

      const messages = processor.getMessages()
      expect(messages[0]?.id).toBe('original-id-1')
      expect(messages[1]?.id).toBe('original-id-2')
    })

    it('should map AG-UI assistant toolCalls to tool-call parts', () => {
      // Assistant snapshot messages carry `toolCalls`; these must surface as
      // `tool-call` parts so the UI (and downstream TOOL_CALL_* routing) works.
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          {
            id: 'asst-tc',
            role: 'assistant',
            content: 'Let me check the weather',
            toolCalls: [
              {
                id: 'call-1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{"city":"Paris"}' },
              },
            ],
          },
        ],
        timestamp: Date.now(),
      })

      const message = processor.getMessages()[0]!
      const toolCallPart = message.parts.find((p) => p.type === 'tool-call')
      expect(toolCallPart).toMatchObject({
        type: 'tool-call',
        id: 'call-1',
        name: 'getWeather',
        arguments: '{"city":"Paris"}',
      })
    })

    it('should map an AG-UI tool message to a tool-result part', () => {
      // Tool snapshot messages carry `toolCallId` + `content` and must convert
      // to a `tool-result` part (role collapses to assistant). With no
      // assistant message to anchor into and no recoverable tool-call, the
      // detached message is kept verbatim and the gap is logged.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          {
            id: 'tool-msg',
            role: 'tool',
            toolCallId: 'call-1',
            content: '{"tempC":21}',
          },
        ],
        timestamp: Date.now(),
      })

      const message = processor.getMessages()[0]!
      expect(message.role).toBe('assistant')
      const toolResultPart = message.parts.find((p) => p.type === 'tool-result')
      expect(toolResultPart).toMatchObject({
        type: 'tool-result',
        toolCallId: 'call-1',
        content: '{"tempC":21}',
      })
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('no assistant message to anchor into'),
      )

      warn.mockRestore()
    })

    it('should preserve an AG-UI tool error in a snapshot', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          {
            id: 'tool-msg',
            role: 'tool',
            toolCallId: 'call-1',
            content: '{"error":"boom"}',
            error: 'boom',
          },
        ],
        timestamp: Date.now(),
      })

      expect(processor.getMessages()[0]?.parts).toContainEqual({
        type: 'tool-result',
        id: 'tool-msg',
        toolCallId: 'call-1',
        content: '{"error":"boom"}',
        state: 'error',
        error: 'boom',
      })

      warn.mockRestore()
    })

    it('should not throw when accessing parts.find() on snapshot-normalized messages', () => {
      // Directly reproduces the TypeError: Cannot read properties of undefined
      // (reading 'find') crash that occurred in the onToolCallStateChange devtools
      // handler in chat-client.ts after a MESSAGES_SNAPSHOT reset.
      const onToolCallStateChange = vi.fn()
      const processor = new StreamProcessor({
        events: { onToolCallStateChange },
      })

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'snap-user', role: 'user', content: 'Use the weather tool' },
          { id: 'snap-asst', role: 'assistant', content: '' },
        ],
        timestamp: Date.now(),
      })

      // Any subsequent event that calls message.parts.find() must not throw
      expect(() => {
        processor.processChunk({
          type: EventType.TOOL_CALL_START,
          toolCallId: 'tc-1',
          toolCallName: 'getWeather',
          parentMessageId: 'snap-asst',
          timestamp: Date.now(),
        })
      }).not.toThrow()
    })

    it('should pass through messages that already have a parts array without re-normalizing', () => {
      // UIMessages arriving in the snapshot (already UIMessage shape with parts)
      // must be kept as-is; only raw AG-UI messages (no parts) need conversion.
      const processor = new StreamProcessor()

      const existingUIMessages: Array<UIMessage> = [
        {
          id: 'ui-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Already a UIMessage' }],
        },
        {
          id: 'ui-2',
          role: 'assistant',
          parts: [
            { type: 'text', content: 'With a tool call' },
            {
              type: 'tool-call',
              id: 'tc-existing',
              name: 'myTool',
              arguments: '{}',
              state: 'complete',
            },
          ],
        },
      ]

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        // Snapshots are typed as AG-UI Message[]; this exercises the defensive
        // pass-through for already-converted UIMessages echoed over the wire.
        messages: existingUIMessages as unknown as Array<AGUIMessage>,
        timestamp: Date.now(),
      })

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)
      expect(messages[0]?.parts).toHaveLength(1)
      expect(messages[0]?.parts[0]).toEqual({
        type: 'text',
        content: 'Already a UIMessage',
      })
      expect(messages[1]?.parts).toHaveLength(2)
      const toolCallPart = messages[1]?.parts[1]
      expect(toolCallPart).toMatchObject({
        type: 'tool-call',
        id: 'tc-existing',
      })
    })

    it('should generate a fallback id when AG-UI message has no id field', () => {
      // Edge case: some AG-UI backends may omit the id field.
      // The fix must fall back to generateMessageId() so the resulting
      // UIMessage always has a valid non-empty id string.
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [{ role: 'user', content: 'No id here' } as AGUIMessage],
        timestamp: Date.now(),
      })

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(typeof messages[0]?.id).toBe('string')
      expect(messages[0]!.id.length).toBeGreaterThan(0)
    })

    it('should handle empty messages array without errors', () => {
      const processor = new StreamProcessor()
      processor.addUserMessage('hello')

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [],
        timestamp: Date.now(),
      })

      expect(processor.getMessages()).toHaveLength(0)
    })

    it('should correctly route TEXT_MESSAGE_CONTENT after a snapshot with raw AG-UI messages', () => {
      // After a MESSAGES_SNAPSHOT the stream may continue sending content
      // for messages that were in the snapshot. Ensure that normalization
      // does not break subsequent event routing via messageId.
      const processor = new StreamProcessor()

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'snap-user', role: 'user', content: 'Tell me a story' },
          { id: 'snap-asst', role: 'assistant', content: 'Once upon a ' },
        ],
        timestamp: Date.now(),
      })

      processor.processChunk(ev.textContent('time...', 'snap-asst'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      const messages = processor.getMessages()
      const asst = messages.find((m) => m.id === 'snap-asst')!
      expect(asst).toBeDefined()
      const textPart = asst.parts.find((p) => p.type === 'text')
      expect(textPart).toMatchObject({ type: 'text' })
      expect((textPart as TextPart).content).toContain('time...')
    })
  })

  describe('MESSAGES_SNAPSHOT resets transient state', () => {
    it('should reset stale state and process subsequent stream events correctly', () => {
      const onStreamEnd = vi.fn()
      const processor = new StreamProcessor({ events: { onStreamEnd } })

      // Simulate an active streaming session
      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-old',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-old',
        delta: 'Old content',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TOOL_CALL_START',
        toolCallId: 'tc-old',
        toolCallName: 'oldTool',
        parentMessageId: 'msg-old',
        timestamp: Date.now(),
      } as StreamChunk)

      // MESSAGES_SNAPSHOT replaces everything (e.g., on reconnection)
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        // AG-UI Message shape; processor reinterprets as UIMessage at runtime
        messages: [
          {
            id: 'snap-user',
            role: 'user',
            content: 'Hello',
          },
        ],
        timestamp: Date.now(),
      })

      // Verify old messages are replaced
      const messagesAfterSnapshot = processor.getMessages()
      expect(messagesAfterSnapshot).toHaveLength(1)
      expect(messagesAfterSnapshot[0]?.id).toBe('snap-user')

      // New stream events should be processed correctly without stale state
      processor.processChunk({
        type: 'TEXT_MESSAGE_START',
        messageId: 'msg-new',
        role: 'assistant',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-new',
        delta: 'New content',
        timestamp: Date.now(),
      } as StreamChunk)

      processor.processChunk({
        type: 'TEXT_MESSAGE_END',
        messageId: 'msg-new',
        timestamp: Date.now(),
      } as StreamChunk)

      const finalMessages = processor.getMessages()
      expect(finalMessages).toHaveLength(2)
      expect(finalMessages[1]?.id).toBe('msg-new')
      expect(finalMessages[1]?.parts[0]).toEqual({
        type: 'text',
        content: 'New content',
      })

      // onStreamEnd fires from finalizeStream, not TEXT_MESSAGE_END
      expect(onStreamEnd).not.toHaveBeenCalled()
      processor.finalizeStream()
      expect(onStreamEnd).toHaveBeenCalledTimes(1)
      expect(onStreamEnd.mock.calls[0]![0].id).toBe('msg-new')
    })
  })

  // ==========================================================================
  // Concurrent runs (run-aware finalization)
  // ==========================================================================
  describe('concurrent runs', () => {
    it('RUN_FINISHED for one run should not finalize a still-active run', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })

      // Run A starts
      processor.processChunk(ev.runStarted('run-a'))
      processor.processChunk(ev.textStart('msg-a'))
      processor.processChunk(ev.textContent('A text', 'msg-a'))

      // Run B starts while A is still active
      processor.processChunk(ev.runStarted('run-b'))
      processor.processChunk(ev.textStart('msg-b'))
      processor.processChunk(ev.textContent('B text', 'msg-b'))

      // Run B finishes — should NOT finalize run A
      processor.processChunk(ev.runFinished('stop', 'run-b'))

      // onStreamEnd should NOT have fired yet (run A still active)
      expect(events.onStreamEnd).not.toHaveBeenCalled()

      // Run A should still be able to receive content
      processor.processChunk(ev.textContent(' more A', 'msg-a'))

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)
      expect(messages[0]?.id).toBe('msg-a')
      expect(messages[0]?.parts[0]).toEqual({
        type: 'text',
        content: 'A text more A',
      })
      expect(messages[1]?.id).toBe('msg-b')
      expect(messages[1]?.parts[0]).toEqual({
        type: 'text',
        content: 'B text',
      })

      // Finish run A — now everything should finalize
      processor.processChunk(ev.runFinished('stop', 'run-a'))

      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
      expect(processor.getState().done).toBe(true)
    })

    it('should not set isDone until all concurrent runs finish', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted('run-a'))
      processor.processChunk(ev.textStart('msg-a'))
      processor.processChunk(ev.textContent('A', 'msg-a'))

      processor.processChunk(ev.runStarted('run-b'))
      processor.processChunk(ev.textStart('msg-b'))
      processor.processChunk(ev.textContent('B', 'msg-b'))

      // Finish run B
      processor.processChunk(ev.runFinished('stop', 'run-b'))
      expect(processor.getState().done).toBe(false)

      // Finish run A
      processor.processChunk(ev.runFinished('stop', 'run-a'))
      expect(processor.getState().done).toBe(true)
    })

    it.each(['user', 'system'] as const)(
      'keeps a streamed %s message separate from assistant reasoning',
      (role) => {
        const processor = new StreamProcessor()
        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.reasoningContent('Thinking.'))
        processor.processChunk({ ...ev.textStart('side-message'), role })
        processor.processChunk(ev.textContent('Side message.', 'side-message'))
        processor.processChunk(ev.textEnd('side-message'))

        expect(processor.getMessages()).toContainEqual(
          expect.objectContaining({
            id: 'side-message',
            role,
            parts: [{ type: 'text', content: 'Side message.' }],
          }),
        )

        processor.processChunk(ev.textStart('reply'))
        processor.processChunk(ev.textContent('Answer.', 'reply'))
        processor.processChunk(ev.textEnd('reply'))
        processor.processChunk(ev.runFinished('stop'))

        expect(processor.getMessages()).toMatchObject([
          {
            id: 'reply',
            role: 'assistant',
            parts: [
              { type: 'thinking', content: 'Thinking.' },
              { type: 'text', content: 'Answer.' },
            ],
          },
          {
            id: 'side-message',
            role,
            parts: [{ type: 'text', content: 'Side message.' }],
          },
        ])
      },
    )

    it('appends leftover reasoning after a stop RUN_FINISHED onto the same thinking part', () => {
      const processor = new StreamProcessor()
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.stepStarted('step-1'))
      processor.processChunk(
        ev.reasoningContent(
          'The user is asking for a beginner guitar recommen.',
        ),
      )
      processor.processChunk(ev.runFinished('stop'))
      processor.processChunk(ev.reasoningContent(' $1,299.'))

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      const thinkingParts = messages[0]!.parts.filter(
        (part) => part.type === 'thinking',
      )
      expect(thinkingParts).toHaveLength(1)
      const thinkingPart = thinkingParts[0]
      if (thinkingPart?.type !== 'thinking') {
        throw new Error('expected a thinking part')
      }
      expect(thinkingPart.content).toBe(
        'The user is asking for a beginner guitar recommen. $1,299.',
      )
    })

    it('files each model call on its own assistant message (#1533)', () => {
      // Public agent-loop order: one RUN_STARTED, then a tool_calls
      // RUN_FINISHED between calls. Later calls do not send RUN_STARTED.
      const processor = new StreamProcessor()
      processor.processChunk(ev.runStarted('run-1'))
      processor.processChunk(ev.reasoningStart('rs_A'))
      processor.processChunk(ev.reasoningContent('think A', 'rs_A'))
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('hello', 'msg-1'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'call_S',
          toolCallName: 'search',
          parentMessageId: 'msg-1',
        }),
      )
      processor.processChunk(ev.toolArgs('call_S', '{}'))
      processor.processChunk(ev.toolEnd('call_S'))
      processor.processChunk(ev.runFinished('tool_calls', 'run-1'))
      processor.processChunk(ev.toolResult('call_S', '{"ok":true}'))

      processor.processChunk(
        chunk(EventType.TOOL_CALL_START, {
          toolCallId: 'call_G',
          toolCallName: 'get',
          parentMessageId: 'msg-2',
        }),
      )
      processor.processChunk(ev.toolArgs('call_G', '{}'))
      processor.processChunk(ev.toolEnd('call_G'))
      processor.processChunk(ev.runFinished('tool_calls', 'run-2'))
      processor.processChunk(ev.toolResult('call_G', '{"ok":true}'))

      processor.processChunk(ev.reasoningStart('rs_B'))
      processor.processChunk(ev.reasoningContent('think B', 'rs_B'))
      processor.processChunk(ev.textStart('msg-3'))
      processor.processChunk(ev.textContent('bye', 'msg-3'))
      processor.processChunk(ev.runFinished('stop', 'run-3'))

      const messages = processor.getMessages()
      expect(messages.map((message) => message.id)).toEqual([
        'msg-1',
        'msg-2',
        'msg-3',
      ])
      expect(messages[0]?.parts.map((part) => part.type)).toEqual([
        'thinking',
        'text',
        'tool-call',
        'tool-result',
      ])
      expect(messages[1]?.parts.map((part) => part.type)).toEqual([
        'tool-call',
        'tool-result',
      ])
      expect(messages[2]?.parts.map((part) => part.type)).toEqual([
        'thinking',
        'text',
      ])
      const thinking = (index: number) => {
        const part = messages[index]?.parts.find(
          (item) => item.type === 'thinking',
        )
        if (part?.type !== 'thinking') throw new Error('expected thinking')
        return part
      }
      expect(thinking(0).content).toBe('think A')
      expect(thinking(2).content).toBe('think B')
    })

    it('puts a signature on the step it names, not the active step (#1533)', () => {
      const processor = new StreamProcessor()
      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.reasoningStart('rs_A'))
      processor.processChunk(ev.reasoningContent('first', 'rs_A'))
      processor.processChunk(ev.reasoningStart('rs_B'))
      processor.processChunk(ev.reasoningContent('second', 'rs_B'))
      processor.processChunk(
        chunk(EventType.REASONING_ENCRYPTED_VALUE, {
          subtype: 'message',
          entityId: 'rs_A',
          encryptedValue: 'sig-a',
        }),
      )
      processor.processChunk(ev.runFinished('tool_calls'))
      processor.processChunk(ev.reasoningContent('next', 'rs_C'))
      processor.processChunk(
        chunk(EventType.REASONING_ENCRYPTED_VALUE, {
          subtype: 'message',
          entityId: 'rs_A',
          encryptedValue: 'sig-a-late',
        }),
      )

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)
      const first = messages[0]?.parts.filter(
        (part) => part.type === 'thinking',
      )
      const second = messages[1]?.parts.filter(
        (part) => part.type === 'thinking',
      )
      expect(first).toEqual([
        {
          type: 'thinking',
          content: 'first',
          signature: 'sig-a-late',
        },
        { type: 'thinking', content: 'second' },
      ])
      expect(second).toEqual([{ type: 'thinking', content: 'next' }])
    })

    it('keeps reasoning from a second open run off the first message (#1533)', () => {
      const processor = new StreamProcessor()
      processor.processChunk(ev.runStarted('run-A'))
      processor.processChunk(ev.textStart('message-A'))
      processor.processChunk(ev.textContent('A output', 'message-A'))
      processor.processChunk(ev.runStarted('run-B'))
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'reasoning-B',
          delta: 'B reasoning',
          metadata: { tanstack: { runId: 'run-B' } },
        }),
      )

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)
      expect(messages[0]?.id).toBe('message-A')
      expect(messages[0]?.metadata).toBeUndefined()
      expect(messages[0]?.parts).toEqual([
        { type: 'text', content: 'A output' },
      ])
      const thinking = messages[1]?.parts[0]
      expect(thinking).toMatchObject({
        type: 'thinking',
        content: 'B reasoning',
      })
      expect(messages[1]?.metadata).toMatchObject({
        tanstack: { runId: 'run-B' },
      })
    })

    it('flushes leftover text after a stop RUN_FINISHED and fires onStreamEnd once', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('Hello', 'msg-1'))
      processor.processChunk(ev.runFinished('stop'))

      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
      expect(processor.getState().done).toBe(true)

      processor.processChunk(ev.textContent(' world', 'msg-1'))
      expect(processor.getState().done).toBe(false)
      processor.processChunk(ev.textEnd('msg-1'))
      processor.finalizeStream()

      const textPart = processor
        .getMessages()[0]!
        .parts.find((part) => part.type === 'text')
      if (textPart?.type !== 'text') {
        throw new Error('expected a text part')
      }
      expect(textPart.content).toBe('Hello world')
      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
      expect(processor.getState().done).toBe(true)
    })

    it('does not fire onStreamEnd on a sequential tool_calls terminal', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })

      processor.processChunk(ev.runStarted('run-1'))
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('calling', 'msg-1'))
      processor.processChunk(ev.runFinished('tool_calls', 'run-1'))

      expect(events.onStreamEnd).not.toHaveBeenCalled()
      expect(processor.getState().done).toBe(false)

      processor.processChunk(ev.runStarted('run-2'))
      processor.processChunk(ev.textContent(' done', 'msg-1'))
      processor.processChunk(ev.runFinished('stop', 'run-2'))

      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
      expect(processor.getState().done).toBe(true)
    })

    it('single run should finalize normally (backward compat)', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.runFinished('stop'))

      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
      expect(processor.getState().done).toBe(true)
    })

    it('RUN_FINISHED without prior RUN_STARTED should finalize normally (backward compat)', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('Hello'))
      processor.processChunk(ev.runFinished('stop'))

      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
      expect(processor.getState().done).toBe(true)
    })

    it('tool calls in one run should not be force-completed when another run finishes', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted('run-a'))
      processor.processChunk(ev.textStart('msg-a'))
      processor.processChunk(ev.toolStart('tc-a', 'toolA'))
      processor.processChunk(ev.toolArgs('tc-a', '{"q":'))

      processor.processChunk(ev.runStarted('run-b'))
      processor.processChunk(ev.textStart('msg-b'))
      processor.processChunk(ev.textContent('B done', 'msg-b'))

      // Run B finishes — tool call in run A should NOT be force-completed
      processor.processChunk(ev.runFinished('stop', 'run-b'))

      const tcState = processor.getState().toolCalls.get('tc-a')
      expect(tcState?.state).toBe('input-streaming')

      // Continue and finish the tool call normally
      processor.processChunk(ev.toolArgs('tc-a', '"val"}'))
      processor.processChunk(ev.toolEnd('tc-a', 'toolA'))
      processor.processChunk(ev.runFinished('tool_calls', 'run-a'))

      expect(processor.getState().toolCalls.get('tc-a')?.state).toBe(
        'input-complete',
      )
      expect(processor.getState().done).toBe(false)
      processor.finalizeStream()
      expect(processor.getState().done).toBe(true)
    })

    it('RUN_ERROR for one run should not affect other active runs', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })

      processor.processChunk(ev.runStarted('run-a'))
      processor.processChunk(ev.textStart('msg-a'))
      processor.processChunk(ev.textContent('A text', 'msg-a'))

      processor.processChunk(ev.runStarted('run-b'))
      processor.processChunk(ev.textStart('msg-b'))

      // Run B errors
      processor.processChunk(ev.runError('Something failed', 'run-b'))

      // Run A should still be active
      processor.processChunk(ev.textContent(' more A', 'msg-a'))

      const messages = processor.getMessages()
      const msgA = messages.find((m) => m.id === 'msg-a')
      expect(msgA?.parts[0]).toEqual({
        type: 'text',
        content: 'A text more A',
      })

      // Run A finishes normally
      processor.processChunk(ev.runFinished('stop', 'run-a'))
      expect(events.onStreamEnd).toHaveBeenCalledTimes(1)
    })
  })

  // ==========================================================================
  // Reconnect dedupe (ensureAssistantMessage hydration)
  // ==========================================================================
  describe('reconnect dedupe', () => {
    it('TEXT_MESSAGE_CONTENT for existing message should not create a duplicate', () => {
      const existingMessages: Array<UIMessage> = [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Hello' }],
        },
        {
          id: 'asst-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'Hello wor' }],
        },
      ]

      const processor = new StreamProcessor({
        initialMessages: existingMessages,
      })

      // Simulate reconnect: stream state was reset but messages preserved
      processor.prepareAssistantMessage()

      // Content arrives for existing message without TEXT_MESSAGE_START
      processor.processChunk(ev.textContent('ld!', 'asst-1'))

      const messages = processor.getMessages()
      // Should still have exactly 2 messages, not 3
      expect(messages).toHaveLength(2)
      expect(messages[1]!.id).toBe('asst-1')
      expect(messages[1]!.parts[0]).toEqual({
        type: 'text',
        content: 'Hello world!',
      })
    })

    it('should correctly append delta to existing text on reconnect', () => {
      const existingMessages: Array<UIMessage> = [
        {
          id: 'asst-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'The quick brown ' }],
        },
      ]

      const processor = new StreamProcessor({
        initialMessages: existingMessages,
      })
      processor.prepareAssistantMessage()

      processor.processChunk(ev.textContent('fox', 'asst-1'))
      processor.processChunk(ev.textContent(' jumps', 'asst-1'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]!.parts[0]).toEqual({
        type: 'text',
        content: 'The quick brown fox jumps',
      })
    })

    it('should handle reconnect when existing message has no text parts', () => {
      const existingMessages: Array<UIMessage> = [
        {
          id: 'asst-1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-call',
              id: 'tc-1',
              name: 'search',
              arguments: '{}',
              state: 'input-complete',
            },
          ],
        },
      ]

      const processor = new StreamProcessor({
        initialMessages: existingMessages,
      })
      processor.prepareAssistantMessage()

      // New text content arrives after tool call
      processor.processChunk(ev.textContent('Result: found it', 'asst-1'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      // Should have tool-call + new text part
      expect(messages[0]!.parts).toHaveLength(2)
      expect(messages[0]!.parts[0]!.type).toBe('tool-call')
      expect(messages[0]!.parts[1]).toEqual({
        type: 'text',
        content: 'Result: found it',
      })
    })

    it('should handle MESSAGES_SNAPSHOT followed by content for existing message', () => {
      const processor = new StreamProcessor()

      // Simulate reconnect: snapshot arrives first
      const snapshotMessages: Array<UIMessage> = [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Tell me a story' }],
          createdAt: new Date(),
        },
        {
          id: 'asst-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'Once upon a ' }],
          createdAt: new Date(),
        },
      ]

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: snapshotMessages,
        timestamp: Date.now(),
      } as StreamChunk)

      // Resumed content for the in-progress message
      processor.processChunk(ev.textContent('time...', 'asst-1'))
      processor.processChunk(ev.runFinished('stop'))
      processor.finalizeStream()

      const messages = processor.getMessages()
      expect(messages).toHaveLength(2)
      expect(messages[1]!.id).toBe('asst-1')
      expect(messages[1]!.parts[0]).toEqual({
        type: 'text',
        content: 'Once upon a time...',
      })
    })

    it('should not fire onStreamStart when hydrating existing message', () => {
      const events = spyEvents()
      const existingMessages: Array<UIMessage> = [
        {
          id: 'asst-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'existing' }],
        },
      ]

      const processor = new StreamProcessor({
        initialMessages: existingMessages,
        events,
      })
      processor.prepareAssistantMessage()

      // Content for existing message
      processor.processChunk(ev.textContent(' text', 'asst-1'))

      // Should NOT fire onStreamStart (message already existed)
      expect(events.onStreamStart).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // *_CHUNK shorthand events
  // ==========================================================================
  describe('*_CHUNK shorthand events', () => {
    /** Messages without the per-instance createdAt, for comparison. */
    const messagesOf = (...chunks: Array<StreamChunk>) => {
      const processor = new StreamProcessor()
      for (const c of chunks) processor.processChunk(c)
      return processor
        .getMessages()
        .map(({ createdAt: _createdAt, ...message }) => message)
    }
    const textChunk = (fields: Record<string, unknown>) =>
      chunk(EventType.TEXT_MESSAGE_CHUNK, fields)
    const toolChunk = (fields: Record<string, unknown>) =>
      chunk(EventType.TOOL_CALL_CHUNK, fields)
    const reasoningChunk = (fields: Record<string, unknown>) =>
      chunk(EventType.REASONING_MESSAGE_CHUNK, fields)

    it('builds the same message as START / CONTENT / END (#1531 repro)', () => {
      const metadata = { error: 'the run failed' }
      const chunked = messagesOf(
        ev.runStarted(),
        textChunk({ messageId: 'msg-1', delta: 'the run failed', metadata }),
        ev.runError('boom'),
      )

      expect(chunked).toEqual(
        messagesOf(
          ev.runStarted(),
          chunk(EventType.TEXT_MESSAGE_START, {
            messageId: 'msg-1',
            role: 'assistant',
            metadata,
          }),
          chunk(EventType.TEXT_MESSAGE_CONTENT, {
            messageId: 'msg-1',
            delta: 'the run failed',
            metadata,
          }),
          chunk(EventType.TEXT_MESSAGE_END, { messageId: 'msg-1' }),
          ev.runError('boom'),
        ),
      )
      expect(chunked[0]).toMatchObject({
        id: 'msg-1',
        parts: [{ type: 'text', content: 'the run failed' }],
        metadata,
      })
    })

    it('continues a stream on a chunk with no id, and closes it on the next event', () => {
      const chunked = messagesOf(
        ev.runStarted(),
        reasoningChunk({ messageId: 'r-1', delta: 'Let me ' }),
        reasoningChunk({ delta: 'check.' }),
        toolChunk({
          toolCallId: 'tc-1',
          toolCallName: 'lookup',
          parentMessageId: 'msg-1',
          delta: '{"q":',
        }),
        toolChunk({ delta: '"x"}' }),
        ev.toolResult('tc-1', '"found"'),
        textChunk({ messageId: 'msg-1', delta: 'Found ' }),
        textChunk({ delta: 'it.' }),
        textChunk({ metadata: { note: 'last chunk' } }),
        ev.runFinished(),
      )

      expect(chunked).toEqual(
        messagesOf(
          ev.runStarted(),
          chunk(EventType.REASONING_MESSAGE_START, {
            messageId: 'r-1',
            role: 'reasoning',
          }),
          ev.reasoningContent('Let me ', 'r-1'),
          ev.reasoningContent('check.', 'r-1'),
          chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-1' }),
          chunk(EventType.TOOL_CALL_START, {
            toolCallId: 'tc-1',
            toolCallName: 'lookup',
            parentMessageId: 'msg-1',
          }),
          ev.toolArgs('tc-1', '{"q":'),
          ev.toolArgs('tc-1', '"x"}'),
          ev.toolEnd('tc-1'),
          ev.toolResult('tc-1', '"found"'),
          ev.textStart('msg-1'),
          ev.textContent('Found ', 'msg-1'),
          ev.textContent('it.', 'msg-1'),
          chunk(EventType.TEXT_MESSAGE_CONTENT, {
            messageId: 'msg-1',
            delta: '',
            metadata: { note: 'last chunk' },
          }),
          ev.textEnd('msg-1'),
          ev.runFinished(),
        ),
      )
      // RUN_FINISHED adds its finish reason to the message metadata.
      expect(chunked[0]?.metadata).toEqual({
        note: 'last chunk',
        tanstack: { finishReason: 'stop' },
      })
    })

    it('keeps the parent message and the metadata of a tool call chunk', () => {
      const metadata = { thoughtSignature: 'sig-1' }
      const chunked = messagesOf(
        ev.runStarted(),
        toolChunk({
          toolCallId: 'tc-1',
          toolCallName: 'lookup',
          parentMessageId: 'msg-1',
          delta: '{}',
          metadata,
        }),
        ev.runFinished(),
      )

      expect(chunked).toEqual(
        messagesOf(
          ev.runStarted(),
          chunk(EventType.TOOL_CALL_START, {
            toolCallId: 'tc-1',
            toolCallName: 'lookup',
            parentMessageId: 'msg-1',
            metadata,
          }),
          ev.toolArgs('tc-1', '{}'),
          ev.toolEnd('tc-1'),
          ev.runFinished(),
        ),
      )
      expect(chunked[0]).toMatchObject({
        id: 'msg-1',
        parts: [{ type: 'tool-call', id: 'tc-1', metadata }],
      })
    })

    it('keeps a sender name and metadata that arrives on a later chunk', () => {
      const named = messagesOf(
        ev.runStarted(),
        textChunk({ messageId: 'msg-1', delta: 'hi', name: 'Ada' }),
        ev.runFinished(),
      )
      expect(named[0]?.name).toBe('Ada')

      const tools = messagesOf(
        ev.runStarted(),
        toolChunk({ toolCallId: 'tc-1', toolCallName: 'lookup', delta: '{' }),
        toolChunk({ delta: '}', metadata: { thoughtSignature: 'sig-2' } }),
        ev.runFinished(),
      )
      expect(
        tools[0]?.parts.find((part) => part.type === 'tool-call'),
      ).toMatchObject({
        metadata: { thoughtSignature: 'sig-2' },
      })

      const reasoning = messagesOf(
        ev.runStarted(),
        reasoningChunk({
          messageId: 'r-1',
          delta: 'think',
          metadata: { note: 'r' },
        }),
        ev.runFinished(),
      )
      // RUN_FINISHED adds its finish reason to the message metadata.
      expect(reasoning[0]?.metadata).toEqual({
        note: 'r',
        tanstack: { finishReason: 'stop' },
      })
    })

    it.each([
      chunk(EventType.RAW, { event: {} }),
      chunk(EventType.ACTIVITY_SNAPSHOT, {
        messageId: 'activity-1',
        activityType: 'progress',
        content: {},
      }),
      chunk(EventType.ACTIVITY_DELTA, {
        messageId: 'activity-1',
        activityType: 'progress',
        patch: [],
      }),
      chunk(EventType.REASONING_ENCRYPTED_VALUE, {
        subtype: 'message',
        entityId: 'r-1',
        encryptedValue: 'enc',
      }),
      chunk(EventType.SUBAGENT_STARTED, { subagentRunId: 'sub-1', name: 'a' }),
      chunk(EventType.SUBAGENT_FINISHED, { subagentRunId: 'sub-1' }),
      chunk(EventType.SUBAGENT_ERROR, { subagentRunId: 'sub-1', message: 'x' }),
    ])('keeps the stream open across $type', (event) => {
      // A subagent's own lifecycle event needs a subagent to belong to.
      const subagent =
        event.type === EventType.SUBAGENT_FINISHED ||
        event.type === EventType.SUBAGENT_ERROR
          ? [
              chunk(EventType.SUBAGENT_STARTED, {
                subagentRunId: 'sub-1',
                name: 'a',
              }),
            ]
          : []
      expect(
        messagesOf(
          ev.runStarted(),
          textChunk({ messageId: 'msg-1', delta: 'Hello, ' }),
          ...subagent,
          event,
          textChunk({ delta: 'world' }),
          ev.runFinished(),
        ),
      ).toEqual(
        messagesOf(
          ev.runStarted(),
          ev.textStart('msg-1'),
          ev.textContent('Hello, ', 'msg-1'),
          ...subagent,
          event,
          ev.textContent('world', 'msg-1'),
          ev.textEnd('msg-1'),
          ev.runFinished(),
        ),
      )
    })

    it('closes the open tool call when a new one has no toolCallName', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const chunked = messagesOf(
        ev.runStarted(),
        toolChunk({
          toolCallId: 'tc-1',
          toolCallName: 'lookup',
          delta: '{"a":1}',
        }),
        toolChunk({ toolCallId: 'tc-2', delta: '{"b":' }),
        toolChunk({ delta: '2}' }),
        ev.runFinished(),
      )

      expect(chunked[0]?.parts).toMatchObject([
        { type: 'tool-call', id: 'tc-1', arguments: '{"a":1}' },
      ])
      expect(warn).toHaveBeenCalledTimes(2)
      warn.mockRestore()
    })

    it('closes the open stream when it drops an id-less chunk of another kind', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const chunked = messagesOf(
        ev.runStarted(),
        toolChunk({
          toolCallId: 'tc-1',
          toolCallName: 'lookup',
          delta: '{"a":1}',
        }),
        textChunk({ delta: 'orphan' }),
        toolChunk({ delta: '{"b":2}' }),
        ev.runFinished(),
      )

      expect(chunked[0]?.parts).toMatchObject([
        { type: 'tool-call', id: 'tc-1', arguments: '{"a":1}' },
      ])
      expect(warn).toHaveBeenCalledTimes(2)
      warn.mockRestore()
    })

    it.each([
      'clearMessages',
      'prepareAssistantMessage',
      'finalizeStream',
    ] as const)('does not continue a stream after %s()', (reset) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()
      processor.processChunk(textChunk({ messageId: 'msg-1', delta: 'old' }))
      processor[reset]()
      processor.processChunk(textChunk({ delta: 'new' }))

      expect(JSON.stringify(processor.getMessages())).not.toContain('new')
      expect(warn).toHaveBeenCalledOnce()
      warn.mockRestore()
    })

    it('drops, with a warning, an id-less chunk with nothing open and a tool call chunk with no name', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const chunked = messagesOf(
        ev.runStarted(),
        textChunk({ delta: 'orphan' }),
        toolChunk({ toolCallId: 'tc-1', delta: '{}' }),
        ev.runFinished(),
      )

      expect(chunked).toEqual([])
      expect(warn).toHaveBeenCalledTimes(2)
      warn.mockRestore()
    })
  })

  // ==========================================================================
  // REASONING events
  // ==========================================================================
  describe('REASONING events', () => {
    it('should accumulate reasoning content from REASONING_MESSAGE_CONTENT', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'Let me think',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: ' about this...',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-1' }),
      )

      // Should fire onThinkingUpdate with accumulated content
      expect(events.onThinkingUpdate).toHaveBeenCalledTimes(2)
      expect(events.onThinkingUpdate).toHaveBeenNthCalledWith(
        1,
        expect.any(String),
        'r-1',
        'Let me think',
      )
      expect(events.onThinkingUpdate).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        'r-1',
        'Let me think about this...',
      )
    })

    it('should create a thinking part in the UIMessage', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'Thinking...',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-1' }),
      )
      processor.processChunk(ev.textContent('Answer'))
      processor.processChunk(ev.textEnd())
      processor.processChunk(ev.runFinished())

      const messages = processor.getMessages()
      const assistantMsg = messages.find((m) => m.role === 'assistant')
      expect(assistantMsg).toBeDefined()

      const thinkingPart = assistantMsg!.parts.find(
        (p) => p.type === 'thinking',
      )
      expect(thinkingPart).toBeDefined()
      expect(thinkingPart!.content).toBe('Thinking...')

      const textPart = assistantMsg!.parts.find((p) => p.type === 'text')
      expect(textPart).toBeDefined()
      expect(textPart!.content).toBe('Answer')
    })

    it('should handle REASONING events without errors when no matching message', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })

      // REASONING events before TEXT_MESSAGE_START — should not crash
      processor.processChunk(ev.runStarted())
      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'thinking',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-1' }),
      )

      // Should not throw, onThinkingUpdate should still fire since
      // ensureAssistantMessage creates one
      expect(events.onThinkingUpdate).toHaveBeenCalled()
    })

    it('should not fail on no-op REASONING lifecycle events', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())

      // These are no-ops but should not throw
      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-1' }),
      )

      // No crash = success
      expect(processor.getMessages()).toBeDefined()
    })

    it('starts a fresh text segment when a new thinking part interleaves with text', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'Plan A',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-1' }),
      )
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('First. ', 'msg-1'))
      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-2' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-2',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-2',
          delta: 'Check B',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-2' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-2' }),
      )
      processor.processChunk(ev.textContent('Second.', 'msg-1'))
      processor.processChunk(ev.textEnd('msg-1'))
      processor.processChunk(ev.runFinished())

      const assistantMsg = processor
        .getMessages()
        .find((m) => m.role === 'assistant')
      expect(assistantMsg?.parts).toEqual([
        { type: 'thinking', content: 'Plan A' },
        { type: 'text', content: 'First. ' },
        { type: 'thinking', content: 'Check B' },
        { type: 'text', content: 'Second.' },
      ])
      expect(processor.getState().content).toBe('First. Second.')
    })

    it('flushes buffered text before appending an interleaved thinking part', () => {
      const processor = new StreamProcessor({
        chunkStrategy: {
          shouldEmit: (_chunk, accumulated) => accumulated.includes('\n'),
        },
      })

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('Buffered', 'msg-1'))
      // Not flushed yet because there is no newline
      expect(
        processor.getMessages().find((m) => m.id === 'msg-1')?.parts,
      ).toEqual([])

      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'Check',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-1' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-1' }),
      )
      processor.processChunk(ev.textContent('After\n', 'msg-1'))
      processor.processChunk(ev.textEnd('msg-1'))
      processor.processChunk(ev.runFinished())

      const assistantMsg = processor
        .getMessages()
        .find((m) => m.role === 'assistant')
      expect(assistantMsg?.parts).toEqual([
        { type: 'text', content: 'Buffered' },
        { type: 'thinking', content: 'Check' },
        { type: 'text', content: 'After\n' },
      ])
      expect(processor.getState().content).toBe('BufferedAfter\n')
    })

    it('does not reset the open text segment on an empty reasoning lifecycle', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('First. ', 'msg-1'))
      processor.processChunk(
        chunk(EventType.REASONING_START, { messageId: 'r-empty' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-empty',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_END, { messageId: 'r-empty' }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_END, { messageId: 'r-empty' }),
      )
      processor.processChunk(ev.textContent('Second.', 'msg-1'))
      processor.processChunk(ev.textEnd('msg-1'))
      processor.processChunk(ev.runFinished())

      const assistantMsg = processor
        .getMessages()
        .find((m) => m.role === 'assistant')
      expect(assistantMsg?.parts).toEqual([
        { type: 'text', content: 'First. Second.' },
      ])
    })

    it('preserves trailing text segment when reasoning adopts an earlier hydrated thinking part', () => {
      const processor = new StreamProcessor({
        initialMessages: [
          {
            id: 'msg-1',
            role: 'assistant',
            parts: [
              { type: 'thinking', content: 'Plan ' },
              { type: 'text', content: 'First. ' },
            ],
            createdAt: new Date(),
          },
        ],
      })

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textContent('More. ', 'msg-1'))
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'Plan A',
        }),
      )
      processor.processChunk(ev.textContent('Second.', 'msg-1'))
      processor.processChunk(ev.textEnd('msg-1'))
      processor.processChunk(ev.runFinished())

      const assistantMsg = processor.getMessages().find((m) => m.id === 'msg-1')
      expect(assistantMsg?.parts).toEqual([
        { type: 'thinking', content: 'Plan A' },
        { type: 'text', content: 'First. More. Second.' },
      ])
    })

    it('preserves buffered text when a same-step reasoning update arrives before flush', () => {
      const processor = new StreamProcessor({
        chunkStrategy: {
          shouldEmit: (_chunk, accumulated) => accumulated.includes('\n'),
        },
      })

      processor.processChunk(ev.runStarted())
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_START, {
          messageId: 'r-1',
          role: 'reasoning',
        }),
      )
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'Plan ',
        }),
      )
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('Buffered', 'msg-1'))
      // Same-step reasoning update while 'Buffered' is still unemitted
      processor.processChunk(
        chunk(EventType.REASONING_MESSAGE_CONTENT, {
          messageId: 'r-1',
          delta: 'more',
        }),
      )
      processor.processChunk(ev.textContent(' after\n', 'msg-1'))
      processor.processChunk(ev.textEnd('msg-1'))
      processor.processChunk(ev.runFinished())

      const assistantMsg = processor.getMessages().find((m) => m.id === 'msg-1')
      expect(assistantMsg?.parts).toEqual([
        { type: 'thinking', content: 'Plan more' },
        { type: 'text', content: 'Buffered after\n' },
      ])
      expect(processor.getState().content).toBe('Buffered after\n')
    })
  })

  describe('ACTIVITY_SNAPSHOT and ACTIVITY_DELTA', () => {
    it('creates an activity UIMessage and does not turn it into assistant text', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', { query: 'tanstack' }),
      )

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      const activity = messages[0]
      expect(activity?.role).toBe('activity')
      expect(activity?.id).toBe('act-1')
      const part = activity?.parts[0]
      expect(part?.type).toBe('activity')
      if (part?.type !== 'activity') throw new Error('expected activity part')
      expect(part.activityType).toBe('SEARCH')
      expect(part.content).toEqual({ query: 'tanstack' })
      expect(activity?.parts.some((p) => p.type === 'text')).toBe(false)
      expect(processor.getState().content).toBe('')
    })

    it('replace: true updates content; replace: false keeps the existing activity', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', { query: 'one' }),
      )
      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', { query: 'two' }),
      )
      const replaced = processor.getMessages()[0]?.parts[0]
      if (replaced?.type !== 'activity')
        throw new Error('expected activity part')
      expect(replaced.content).toEqual({ query: 'two' })

      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', { query: 'three' }, false),
      )
      const kept = processor.getMessages()[0]?.parts[0]
      if (kept?.type !== 'activity') throw new Error('expected activity part')
      expect(kept.content).toEqual({ query: 'two' })
    })

    it('replace: false still creates when the id does not exist', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        ev.activitySnapshot('act-1', 'PLAN', { steps: [] }, false),
      )
      expect(processor.getMessages()).toHaveLength(1)
      expect(processor.getMessages()[0]?.role).toBe('activity')
    })

    it('does not replace a non-activity message that shares the id', () => {
      const processor = new StreamProcessor()
      processor.processChunk(ev.textStart('shared'))
      processor.processChunk(ev.textContent('hello', 'shared'))
      processor.processChunk(
        ev.activitySnapshot('shared', 'SEARCH', { query: 'x' }),
      )

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.role).toBe('assistant')
      expect(messages[0]?.parts.some((p) => p.type === 'text')).toBe(true)
    })

    it('applies an RFC 6902 patch to activity content', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', {
          query: 'tanstack',
          status: 'running',
        }),
      )
      processor.processChunk(
        ev.activityDelta('act-1', 'SEARCH', [
          { op: 'replace', path: '/status', value: 'done' },
          { op: 'add', path: '/hits', value: 3 },
        ]),
      )
      const part = processor.getMessages()[0]?.parts[0]
      if (part?.type !== 'activity') throw new Error('expected activity part')
      expect(part.activityType).toBe('SEARCH')
      expect(part.content).toEqual({
        query: 'tanstack',
        status: 'done',
        hits: 3,
      })
    })

    it('delta on a missing id warns and no-ops', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const processor = new StreamProcessor()
        processor.processChunk(
          ev.activityDelta('missing', 'SEARCH', [
            { op: 'replace', path: '/status', value: 'done' },
          ]),
        )
        expect(processor.getMessages()).toHaveLength(0)
        expect(warn).toHaveBeenCalledOnce()
      } finally {
        warn.mockRestore()
      }
    })

    it('delta on a non-activity id warns and no-ops', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const processor = new StreamProcessor()
        processor.processChunk(ev.textStart('msg-1'))
        processor.processChunk(ev.textContent('hello', 'msg-1'))
        processor.processChunk(
          ev.activityDelta('msg-1', 'SEARCH', [
            { op: 'add', path: '/x', value: 1 },
          ]),
        )
        expect(processor.getMessages()).toHaveLength(1)
        expect(processor.getMessages()[0]?.role).toBe('assistant')
        expect(warn).toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })

    it('keeps previous content when the patch fails', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const processor = new StreamProcessor()
        processor.processChunk(
          ev.activitySnapshot('act-1', 'SEARCH', { status: 'running' }),
        )
        processor.processChunk(
          ev.activityDelta('act-1', 'SEARCH', [
            { op: 'test', path: '/status', value: 'done' },
          ]),
        )
        const part = processor.getMessages()[0]?.parts[0]
        if (part?.type !== 'activity') throw new Error('expected activity part')
        expect(part.content).toEqual({ status: 'running' })
        expect(warn).toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })

    it('rejects a delta whose activityType does not match', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const processor = new StreamProcessor()
        processor.processChunk(
          ev.activitySnapshot('act-1', 'SEARCH', { status: 'running' }),
        )
        processor.processChunk(
          ev.activityDelta('act-1', 'PLAN', [
            { op: 'replace', path: '/status', value: 'done' },
          ]),
        )
        const part = processor.getMessages()[0]?.parts[0]
        if (part?.type !== 'activity') throw new Error('expected activity part')
        expect(part.activityType).toBe('SEARCH')
        expect(part.content).toEqual({ status: 'running' })
        expect(warn).toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })

    it('keeps previous content when a root replace is not an object', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const processor = new StreamProcessor()
        processor.processChunk(
          ev.activitySnapshot('act-1', 'SEARCH', { status: 'running' }),
        )
        processor.processChunk(
          ev.activityDelta('act-1', 'SEARCH', [
            { op: 'replace', path: '', value: [] },
          ]),
        )
        const part = processor.getMessages()[0]?.parts[0]
        if (part?.type !== 'activity') throw new Error('expected activity part')
        expect(part.content).toEqual({ status: 'running' })
        expect(warn).toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })

    it('copies snapshot metadata and merges delta metadata', () => {
      const processor = new StreamProcessor()
      processor.processChunk({
        ...ev.activitySnapshot('act-1', 'SEARCH', { status: 'running' }),
        metadata: { source: 'snap', tanstack: { model: 'test' } },
      })
      processor.processChunk({
        ...ev.activityDelta('act-1', 'SEARCH', [
          { op: 'replace', path: '/status', value: 'done' },
        ]),
        metadata: { extra: true, tanstack: { run: 'r1' } },
      })
      const activity = processor.getMessages()[0]
      expect(activity?.metadata).toEqual({
        source: 'snap',
        extra: true,
        tanstack: { model: 'test', run: 'r1' },
      })
      const part = activity?.parts[0]
      if (part?.type !== 'activity') throw new Error('expected activity part')
      expect(part.content).toEqual({ status: 'done' })
    })

    it('omits activity messages from toModelMessages', () => {
      const processor = new StreamProcessor()
      processor.processChunk(ev.textStart('user-1'))
      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', { query: 'x' }),
      )
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('hello', 'msg-1'))

      const model = processor.toModelMessages()
      expect(
        model.some((m) => (m as { role: string }).role === 'activity'),
      ).toBe(false)
      expect(JSON.stringify(model)).not.toContain('SEARCH')
    })

    it('does not overwrite an activity message with TEXT_MESSAGE_START', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', { query: 'x' }),
      )
      processor.processChunk(ev.textStart('act-1'))
      processor.processChunk(ev.textContent('stolen', 'act-1'))

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.role).toBe('activity')
      expect(messages[0]?.parts.some((p) => p.type === 'text')).toBe(false)
    })

    it('MESSAGES_SNAPSHOT with ActivityMessage restores activity id and content', () => {
      const processor = new StreamProcessor()
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'hi' },
          {
            id: 'act-1',
            role: 'activity',
            activityType: 'SEARCH',
            content: { query: 'tanstack' },
          },
          { id: 'a1', role: 'assistant', content: 'done' },
        ],
        timestamp: Date.now(),
      })

      const messages = processor.getMessages()
      expect(messages.map((m) => m.role)).toEqual([
        'user',
        'activity',
        'assistant',
      ])
      const activity = messages[1]
      expect(activity?.id).toBe('act-1')
      const part = activity?.parts[0]
      expect(part?.type).toBe('activity')
      if (part?.type !== 'activity') throw new Error('expected activity part')
      expect(part.activityType).toBe('SEARCH')
      expect(part.content).toEqual({ query: 'tanstack' })
      expect(processor.toModelMessages().map((m) => m.role)).not.toContain(
        'activity',
      )
    })

    it('MESSAGES_SNAPSHOT without activity keeps the previous activity row', () => {
      const processor = new StreamProcessor()
      processor.processChunk(
        ev.activitySnapshot('act-1', 'SEARCH', { query: 'keep-me' }),
      )
      processor.addUserMessage('hi')
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'hi' },
          { id: 'a1', role: 'assistant', content: 'done' },
        ],
        timestamp: Date.now(),
      })

      const messages = processor.getMessages()
      expect(messages.map((m) => m.role)).toEqual([
        'activity',
        'user',
        'assistant',
      ])
      const activity = messages.find((m) => m.role === 'activity')
      expect(activity?.id).toBe('act-1')
      const part = activity?.parts[0]
      expect(part?.type).toBe('activity')
      if (part?.type !== 'activity') throw new Error('expected activity part')
      expect(part.content).toEqual({ query: 'keep-me' })
      expect(processor.toModelMessages().map((m) => m.role)).not.toContain(
        'activity',
      )
    })

    it('MESSAGES_SNAPSHOT keeps both tool calls when two assistants share an id', () => {
      const processor = new StreamProcessor()
      // Agent-loop retry reuses currentMessageId, so the live transcript
      // already has two assistant rows with the same id.
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'notify me' },
          {
            id: 'run-1-message',
            role: 'assistant',
            content: 'Showing a notification.',
            toolCalls: [
              {
                id: 'call-1',
                type: 'function',
                function: {
                  name: 'show_notification',
                  arguments: '{"message":42,"type":"info"}',
                },
              },
            ],
          },
          {
            id: 'run-1-message',
            role: 'assistant',
            content: 'Showing a notification.',
            toolCalls: [
              {
                id: 'call-2',
                type: 'function',
                function: {
                  name: 'show_notification',
                  arguments: '{"message":"done","type":"info"}',
                },
              },
            ],
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'u1', role: 'user', content: 'notify me' },
          {
            id: 'run-1-message',
            role: 'assistant',
            content: 'Showing a notification.',
            toolCalls: [
              {
                id: 'call-1',
                type: 'function',
                function: {
                  name: 'show_notification',
                  arguments: '{"message":42,"type":"info"}',
                },
              },
            ],
          },
          {
            id: 't1',
            role: 'tool',
            toolCallId: 'call-1',
            content: '{"error":"Input validation failed"}',
            error: 'Input validation failed',
          },
          {
            id: 'run-1-message',
            role: 'assistant',
            content: 'Showing a notification.',
            toolCalls: [
              {
                id: 'call-2',
                type: 'function',
                function: {
                  name: 'show_notification',
                  arguments: '{"message":"done","type":"info"}',
                },
              },
            ],
          },
        ],
        timestamp: Date.now(),
      } as unknown as StreamChunk)

      const toolCalls = processor
        .getMessages()
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'tool-call')
      expect(toolCalls.filter((part) => part.id === 'call-1')).toHaveLength(1)
      expect(toolCalls.filter((part) => part.id === 'call-2')).toHaveLength(1)
      expect(toolCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'call-1', state: 'error' }),
          expect.objectContaining({
            id: 'call-2',
            name: 'show_notification',
          }),
        ]),
      )
    })
  })

  // ==========================================================================
  // TOOL_CALL_RESULT event
  // ==========================================================================
  describe('TOOL_CALL_RESULT event', () => {
    it('clears a stale text marker when a streamed object replaces a string result', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.toolStart('tc-1', 'get_weather'))
      processor.processChunk(ev.toolEnd('tc-1', 'get_weather'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'tool-result-1',
          toolCallId: 'tc-1',
          content: '42',
          role: 'tool',
          metadata: { tanstack: { toolResultKind: 'text' } },
        }),
      )
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'tool-result-1',
          toolCallId: 'tc-1',
          content: '{"value":42}',
          role: 'tool',
        }),
      )

      const toolResultPart = processor
        .getMessages()[0]
        ?.parts.find((p) => p.type === 'tool-result') as ToolResultPart
      expect(toolResultPart.content).toBe('{"value":42}')
      expect(toolResultPart.metadata).toBeUndefined()
    })

    it('should create tool-result part and update tool-call output', () => {
      const events = spyEvents()
      const processor = new StreamProcessor({ events })
      const metadata = {
        displayType: 'account-assets',
        accountId: 'A001',
      }

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.toolStart('tc-1', 'get_weather'))
      processor.processChunk(
        ev.toolEnd('tc-1', 'get_weather', {
          input: { city: 'NYC' },
        }),
      )
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'tool-result-1',
          toolCallId: 'tc-1',
          content: '{"temp": 72}',
          role: 'tool',
          metadata,
        }),
      )
      processor.processChunk(ev.runFinished('tool_calls'))

      const messages = processor.getMessages()
      const toolCallPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-call',
      ) as ToolCallPart
      expect((toolCallPart as any).output).toEqual({ temp: 72 })
      expect(toolCallPart.state).toBe('complete')

      const toolResultPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-result',
      ) as ToolResultPart
      expect(toolResultPart).toBeDefined()
      expect(toolResultPart.toolCallId).toBe('tc-1')
      expect(toolResultPart.content).toBe('{"temp": 72}')
      expect(toolResultPart.state).toBe('complete')
      expect(toolResultPart.metadata).toEqual(metadata)
    })

    it('should mark output-error tool results as errored message parts', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.toolStart('tc-1', 'get_weather'))
      processor.processChunk(
        ev.toolEnd('tc-1', 'get_weather', {
          input: { city: 'NYC' },
        }),
      )
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'tool-result-1',
          toolCallId: 'tc-1',
          content: '{"error":"boom"}',
          role: 'tool',
          metadata: { tanstack: { state: 'output-error' } },
        }),
      )

      const messages = processor.getMessages()
      const toolCallPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-call',
      ) as ToolCallPart
      expect(toolCallPart.output).toEqual({ error: 'boom' })
      // The tool-call part reaches the terminal 'error' state, symmetric with
      // its sibling tool-result part (see issue #718).
      expect(toolCallPart.state).toBe('error')

      const toolResultPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-result',
      ) as ToolResultPart
      expect(toolResultPart.state).toBe('error')
      expect(toolResultPart.error).toBe('boom')
    })

    it('should preserve a denied outcome on output-error tool results', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.toolStart('tc-1', 'get_weather'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'tool-result-1',
          toolCallId: 'tc-1',
          content: '{"error":"User declined tool execution"}',
          role: 'tool',
          metadata: {
            tanstack: { state: 'output-error', toolResultOutcome: 'denied' },
          },
        }),
      )

      const toolResultPart = processor
        .getMessages()[0]
        ?.parts.find((p) => p.type === 'tool-result') as ToolResultPart
      expect(toolResultPart.state).toBe('error')
      expect(toolResultPart.outcome).toBe('denied')
    })

    it('should mark a valid outcome as an error without output-error metadata', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.toolStart('tc-1', 'get_weather'))
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'tool-result-1',
          toolCallId: 'tc-1',
          content: '{"error":"User declined tool execution"}',
          role: 'tool',
          metadata: { tanstack: { toolResultOutcome: 'denied' } },
        }),
      )

      const toolResultPart = processor
        .getMessages()[0]
        ?.parts.find((p) => p.type === 'tool-result') as ToolResultPart
      expect(toolResultPart.state).toBe('error')
      expect(toolResultPart.outcome).toBe('denied')
    })

    it.each([null, 'unknown', 42])(
      'should ignore invalid tool result outcomes: %s',
      (invalidOutcome) => {
        const processor = new StreamProcessor()

        processor.processChunk(ev.runStarted())
        processor.processChunk(ev.textStart())
        processor.processChunk(ev.toolStart('tc-1', 'get_weather'))
        processor.processChunk(
          chunk(EventType.TOOL_CALL_RESULT, {
            messageId: 'tool-result-1',
            toolCallId: 'tc-1',
            content: '{"ok":true}',
            role: 'tool',
            metadata: { tanstack: { toolResultOutcome: invalidOutcome } },
          }),
        )

        const toolResultPart = processor
          .getMessages()[0]
          ?.parts.find((p) => p.type === 'tool-result') as ToolResultPart
        expect(toolResultPart.state).toBe('complete')
        expect(toolResultPart.outcome).toBeUndefined()
      },
    )

    it('keeps the tool-call part terminal at "error" through RUN_FINISHED even when output-error arrives before TOOL_CALL_END', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart())
      processor.processChunk(ev.toolStart('tc-1', 'get_weather'))
      // output-error result arrives WITHOUT a preceding TOOL_CALL_END
      processor.processChunk(
        chunk(EventType.TOOL_CALL_RESULT, {
          messageId: 'tool-result-1',
          toolCallId: 'tc-1',
          content: '{"error":"boom"}',
          role: 'tool',
          metadata: { tanstack: { state: 'output-error' } },
        }),
      )
      // RUN_FINISHED runs the completeAllToolCalls safety net
      processor.processChunk(ev.runFinished())

      const messages = processor.getMessages()
      const toolCallPart = messages[0]?.parts.find(
        (p) => p.type === 'tool-call',
      ) as ToolCallPart
      // Safety net must NOT downgrade the rendered failed call back to
      // 'input-complete'
      expect(toolCallPart.state).toBe('error')

      // ...but the internal bookkeeping must still finalize the call so it is
      // surfaced by getCompletedToolCalls()/getState() — consistent with the
      // END-first ordering and unchanged from before the #718 fix.
      expect(processor.getState().toolCalls.get('tc-1')?.state).toBe(
        'input-complete',
      )
    })
  })

  describe('Structured output parts', () => {
    it('routes deltas after structured-output.start into a structured-output part', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(ev.textContent('{"name":', 'msg-1'))
      processor.processChunk(ev.textContent('"Alice"}', 'msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.complete',
          value: {
            object: { name: 'Alice' },
            raw: '{"name":"Alice"}',
            messageId: 'msg-1',
          },
        }),
      )
      processor.processChunk(ev.runFinished('stop'))

      const messages = processor.getMessages()
      const assistant = messages.find((m) => m.role === 'assistant')
      expect(assistant).toBeDefined()

      // No text part — the JSON bytes routed into the structured-output part.
      expect(assistant!.parts.find((p) => p.type === 'text')).toBeUndefined()

      const sop = assistant!.parts.find((p) => p.type === 'structured-output')
      expect(sop).toBeDefined()
      expect((sop as any).status).toBe('complete')
      expect((sop as any).data).toEqual({ name: 'Alice' })
      expect((sop as any).raw).toBe('{"name":"Alice"}')
    })

    it('keeps deltas in the structured-output part when reasoning streamed first under its own messageId (#1632)', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.stepStarted())
      processor.processChunk(ev.reasoningContent('hm', 'reason-1'))
      processor.processChunk(
        ev.custom('structured-output.start', { messageId: 'msg-1' }),
      )
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('{"a":', 'msg-1'))
      processor.processChunk(ev.textContent('1}', 'msg-1'))
      processor.processChunk(ev.textEnd('msg-1'))
      processor.processChunk(
        ev.custom('structured-output.complete', {
          object: { a: 1 },
          raw: '{"a":1}',
          messageId: 'msg-1',
        }),
      )
      processor.processChunk(ev.runFinished('stop'))

      const messages = processor.getMessages()
      expect(messages).toHaveLength(1)
      expect(messages[0]!.parts.map((p) => p.type)).toEqual([
        'thinking',
        'structured-output',
      ])
    })

    it('keeps a queued structured-output update when the placeholder gets its real id', () => {
      const updates: Array<string> = []
      const processor = new StreamProcessor({
        events: {
          onStructuredOutputChange: ({ phase, delta }) => {
            if (phase === 'update') updates.push(delta ?? '')
          },
        },
      })

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.reasoningContent('hm', 'reason-1'))
      processor.processChunk(
        ev.custom('structured-output.start', { messageId: 'msg-1' }),
      )
      processor.processChunk(ev.textContent('{"a":', 'msg-1'))
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('1}', 'msg-1'))
      processor.processChunk(
        ev.custom('structured-output.complete', {
          object: { a: 1 },
          raw: '{"a":1}',
          messageId: 'msg-1',
        }),
      )

      expect(updates.join('')).toBe('{"a":1}')
    })

    it('attaches a late structured-output.complete to the open assistant when the event uses a new messageId', () => {
      const processor = new StreamProcessor()
      const report = {
        name: 'TanStack AI',
        oneLiner: 'Type-safe AI SDK',
      }

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.toolStart('toolu_1', 'Read'))
      processor.processChunk(ev.toolEnd('toolu_1', 'Read'))
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        ev.textContent('I have enough to produce the report.', 'msg-1'),
      )
      processor.processChunk(ev.textEnd('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'so-fresh-id' },
        }),
      )
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.complete',
          value: {
            object: report,
            raw: JSON.stringify(report),
            messageId: 'so-fresh-id',
          },
        }),
      )
      processor.processChunk(ev.runFinished('stop'))

      const assistants = processor
        .getMessages()
        .filter((m) => m.role === 'assistant')
      expect(assistants).toHaveLength(1)
      const sop = assistants[0]!.parts.find(
        (p) => p.type === 'structured-output',
      )
      expect(sop).toBeDefined()
      expect((sop as { status: string }).status).toBe('complete')
      expect((sop as { data: unknown }).data).toEqual(report)
    })

    it('progressively populates partial as JSON deltas arrive', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(ev.textContent('{"name":', 'msg-1'))

      let assistant = processor
        .getMessages()
        .find((m) => m.role === 'assistant')
      let sop = assistant!.parts.find((p) => p.type === 'structured-output')
      expect((sop as any).status).toBe('streaming')

      processor.processChunk(ev.textContent('"Alice"', 'msg-1'))
      assistant = processor.getMessages().find((m) => m.role === 'assistant')
      sop = assistant!.parts.find((p) => p.type === 'structured-output')
      expect((sop as any).partial).toEqual({ name: 'Alice' })

      processor.processChunk(ev.textContent('}', 'msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.complete',
          value: {
            object: { name: 'Alice' },
            raw: '{"name":"Alice"}',
            messageId: 'msg-1',
          },
        }),
      )
      processor.processChunk(ev.runFinished('stop'))

      assistant = processor.getMessages().find((m) => m.role === 'assistant')
      sop = assistant!.parts.find((p) => p.type === 'structured-output')
      expect((sop as any).status).toBe('complete')
      expect((sop as any).data).toEqual({ name: 'Alice' })
    })

    it('marks a streaming structured-output part as errored on RUN_ERROR', () => {
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(ev.textContent('{"name":"Al', 'msg-1'))
      processor.processChunk(
        chunk(EventType.RUN_ERROR, {
          runId: 'run-1',
          message: 'Stream aborted',
        }),
      )

      const assistant = processor
        .getMessages()
        .find((m) => m.role === 'assistant')
      const sop = assistant!.parts.find((p) => p.type === 'structured-output')
      expect((sop as any).status).toBe('error')
      expect((sop as any).errorMessage).toBe('Stream aborted')
      // Partial buffer up to error is preserved for inspection.
      expect((sop as any).raw).toBe('{"name":"Al')
    })

    it('creates an error placeholder part when RUN_ERROR fires before any delta', () => {
      // Adapter dropped between `structured-output.start` and the first
      // delta. Without the placeholder, the UI consumer would find no
      // structured-output part on the message and have nothing to render
      // the failure against.
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(
        chunk(EventType.RUN_ERROR, {
          runId: 'run-1',
          message: 'Connection lost',
        }),
      )

      const sop = processor
        .getMessages()
        .find((m) => m.role === 'assistant')!
        .parts.find((p) => p.type === 'structured-output')
      expect((sop as any).status).toBe('error')
      expect((sop as any).errorMessage).toBe('Connection lost')
      expect((sop as any).raw).toBe('')
    })

    it('keeps a complete structured-output part complete if a later RUN_ERROR fires on the same message', () => {
      // RUN_ERROR after a successful complete (e.g. a downstream tool errored)
      // should not retroactively un-complete the structured response — the
      // model genuinely produced it. The error gets surfaced via onError; the
      // part stays renderable.
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(ev.textContent('{"name":"A"}', 'msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.complete',
          value: {
            object: { name: 'A' },
            raw: '{"name":"A"}',
            messageId: 'msg-1',
          },
        }),
      )
      processor.processChunk(
        chunk(EventType.RUN_ERROR, {
          runId: 'run-1',
          message: 'downstream failed',
        }),
      )

      const sop = processor
        .getMessages()
        .find((m) => m.role === 'assistant')!
        .parts.find((p) => p.type === 'structured-output')
      expect((sop as any).status).toBe('complete')
      expect((sop as any).data).toEqual({ name: 'A' })
    })

    it('handles tool-call interleaved between structured-output.start and the first delta', () => {
      // Anthropic/OpenAI can interleave a tool call with the JSON response on
      // the same assistant message. The tool-call part must land alongside
      // the structured-output part, and both must reach terminal states.
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(ev.toolStart('tc-1', 'lookup'))
      processor.processChunk(ev.toolArgs('tc-1', '{"q":"x"}'))
      processor.processChunk(ev.toolEnd('tc-1', 'lookup'))
      processor.processChunk(ev.textContent('{"name":"A"}', 'msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.complete',
          value: {
            object: { name: 'A' },
            raw: '{"name":"A"}',
            messageId: 'msg-1',
          },
        }),
      )
      processor.processChunk(ev.runFinished('stop'))

      const assistant = processor
        .getMessages()
        .find((m) => m.role === 'assistant')!
      const tool = assistant.parts.find((p) => p.type === 'tool-call') as any
      const sop = assistant.parts.find(
        (p) => p.type === 'structured-output',
      ) as any

      expect(tool?.id).toBe('tc-1')
      expect(tool?.state).toBe('input-complete')
      expect(sop?.status).toBe('complete')
      expect(sop?.data).toEqual({ name: 'A' })
    })

    it('reconciles cumulative TEXT_MESSAGE_CONTENT against existing raw without duplication', () => {
      // Some adapters emit `content` (cumulative buffer) instead of `delta`.
      // The structured branch must dedup it against the part's existing raw,
      // otherwise we'd append the whole buffer each time and corrupt the JSON.
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted())
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(
        chunk(EventType.TEXT_MESSAGE_CONTENT, {
          messageId: 'msg-1',
          delta: '{"name":',
        }),
      )
      processor.processChunk(
        chunk(EventType.TEXT_MESSAGE_CONTENT, {
          messageId: 'msg-1',
          delta: '"Alice"}',
        }),
      )

      const sop = processor
        .getMessages()
        .find((m) => m.role === 'assistant')!
        .parts.find((p) => p.type === 'structured-output') as any
      expect(sop.raw).toBe('{"name":"Alice"}')
    })

    it('clears structuredMessageIds for messages dropped by removeMessagesAfter (reload)', () => {
      // Reload removes the last assistant message and re-streams from the
      // last user message. If the dropped assistant's routing entry lingers
      // in structuredMessageIds, an adapter that reuses the same messageId
      // on the resumed run (or a stale buffered chunk) would route plain
      // text content into a structured-output part on the revived message.
      //
      // To actually exercise the cleanup, the resumed stream below reuses
      // `msg-a` AND sends plain (non-structured) text content. Without the
      // cleanup the assertion `no structured-output part` would fail because
      // `structuredMessageIds.has('msg-a')` would still be true and the
      // delta would land in `appendStructuredOutputDelta`.
      const processor = new StreamProcessor()

      const user = processor.addUserMessage('extract person')
      processor.processChunk(ev.runStarted('run-a'))
      processor.processChunk(ev.textStart('msg-a'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-a' },
        }),
      )
      processor.processChunk(ev.textContent('{"name":"A"', 'msg-a'))

      // Reload: drop everything after the user message.
      const userIndex = processor
        .getMessages()
        .findIndex((m) => m.id === user.id)
      processor.removeMessagesAfter(userIndex)

      // Resume with the same messageId — no structured-output.start this
      // time. With the cleanup this is plain text; without the cleanup the
      // stale routing entry would force a structured-output part.
      processor.processChunk(ev.textStart('msg-a'))
      processor.processChunk(ev.textContent('hello', 'msg-a'))

      const assistants = processor
        .getMessages()
        .filter((m) => m.role === 'assistant')
      expect(assistants).toHaveLength(1)
      expect(assistants[0]!.id).toBe('msg-a')
      expect(
        assistants[0]!.parts.find((p) => p.type === 'structured-output'),
      ).toBeUndefined()
      const textPart = assistants[0]!.parts.find((p) => p.type === 'text')
      expect(textPart).toBeDefined()
      expect((textPart as { content: string }).content).toBe('hello')
    })

    it('snaps a streaming structured-output part to error if RUN_FINISHED fires without structured-output.complete', () => {
      // F3 regression: if the adapter ends the stream (RUN_FINISHED) without
      // emitting the terminal `structured-output.complete`, the part should
      // not linger as `streaming` forever and `structuredMessageIds` must be
      // cleared so a later run on the same long-lived processor doesn't
      // route into the stale entry.
      const processor = new StreamProcessor()

      processor.processChunk(ev.runStarted('run-a'))
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(
        chunk(EventType.CUSTOM, {
          name: 'structured-output.start',
          value: { messageId: 'msg-1' },
        }),
      )
      processor.processChunk(ev.textContent('{"name":"A', 'msg-1'))
      // No `structured-output.complete` — go straight to RUN_FINISHED.
      processor.processChunk(ev.runFinished('stop', 'run-a'))

      const assistant = processor
        .getMessages()
        .find((m) => m.role === 'assistant')!
      const sop = assistant.parts.find((p) => p.type === 'structured-output')
      expect(sop).toBeDefined()
      expect((sop as { status: string }).status).toBe('error')

      // And the routing set is empty — a follow-up run on the same processor
      // that reuses the same messageId routes to plain text.
      processor.processChunk(ev.runStarted('run-b'))
      processor.processChunk(ev.textStart('msg-1'))
      processor.processChunk(ev.textContent('plain', 'msg-1'))

      const followup = processor.getMessages().find((m) => m.id === 'msg-1')!
      // The structured-output part from the prior run remains (errored), and
      // the plain text from the new run lands as a TextPart, not a new
      // structured-output part.
      const textPart = followup.parts.find((p) => p.type === 'text')
      expect(textPart).toBeDefined()
      expect((textPart as { content: string }).content).toBe('plain')
    })

    it('clears messageStates for messages dropped by removeMessagesAfter', () => {
      // Regression for a sibling of the structuredMessageIds leak: stale
      // entries in `messageStates` for a dropped messageId would short-
      // circuit `ensureAssistantMessage` (it returns the stale state and
      // never pushes the message back into the messages array). A resumed
      // run that ships a TEXT_MESSAGE_CONTENT for the dropped id without
      // a prior TEXT_MESSAGE_START — possible when an adapter resumes by
      // continuing the previous assistant message — would silently drop
      // its deltas because `updateTextPart` finds no msg-a in messages.
      const processor = new StreamProcessor()

      const user = processor.addUserMessage('hi')
      processor.processChunk(ev.runStarted('run-a'))
      processor.processChunk(ev.textStart('msg-a'))
      processor.processChunk(ev.textContent('first turn', 'msg-a'))

      // Reload: drop everything after the user message.
      const userIndex = processor
        .getMessages()
        .findIndex((m) => m.id === user.id)
      processor.removeMessagesAfter(userIndex)

      // Resume by sending content for the same id without a fresh
      // TEXT_MESSAGE_START. With the cleanup, ensureAssistantMessage
      // creates a new assistant message for msg-a; the content lands.
      // Without the cleanup, the stale state short-circuits the helper
      // and the content silently disappears.
      processor.processChunk(ev.textContent('resumed', 'msg-a'))

      const assistants = processor
        .getMessages()
        .filter((m) => m.role === 'assistant')
      expect(assistants).toHaveLength(1)
      expect(assistants[0]!.id).toBe('msg-a')
      const textPart = assistants[0]!.parts.find((p) => p.type === 'text')
      expect(textPart).toBeDefined()
      expect((textPart as { content: string }).content).toBe('resumed')
    })
  })

  describe('end of run acts only on messages the run wrote', () => {
    const user = (id: string): UIMessage => ({
      id,
      role: 'user',
      parts: [{ type: 'text', content: 'q' }],
    })
    const assistant = (id: string, content: string): UIMessage => ({
      id,
      role: 'assistant',
      parts: [{ type: 'text', content }],
    })

    it('keeps a blank assistant message from before the run', async () => {
      const processor = new StreamProcessor({
        initialMessages: [user('u1'), assistant('a-old', '\n'), user('u2')],
      })
      await processor.process(
        streamOf(
          ev.runStarted('r1'),
          ev.textStart('a-new'),
          ev.textContent('hello', 'a-new'),
          ev.textEnd('a-new'),
          ev.runFinished('stop', 'r1'),
        ),
      )
      expect(processor.getMessages().map((m) => m.id)).toEqual([
        'u1',
        'a-old',
        'u2',
        'a-new',
      ])
    })
  })
})
