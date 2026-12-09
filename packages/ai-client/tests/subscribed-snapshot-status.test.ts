import { describe, expect, it } from 'vitest'
import { EventType } from '@tanstack/ai/client'
import { ChatClient } from '../src/chat-client'
import type { SubscribeConnectionAdapter } from '../src/connection-adapters'
import type { StreamChunk } from '@tanstack/ai/client'

/**
 * A client that only watches a thread (subscribe, not send) must leave
 * `streaming` when the run pauses. The server sends MESSAGES_SNAPSHOT
 * and then the RUN_FINISHED that carries the interrupt.
 */
describe('subscribed ChatClient after a paused run', () => {
  it('returns to ready once the interrupt is listed', async () => {
    const timestamp = 1
    const chunks: Array<StreamChunk> = [
      {
        type: EventType.RUN_STARTED,
        runId: 'run-1',
        threadId: 'thread-1',
        timestamp,
      },
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: 'msg-1',
        role: 'assistant',
        timestamp,
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'msg-1',
        delta: 'One question.',
        timestamp,
      },
      {
        type: EventType.TEXT_MESSAGE_END,
        messageId: 'msg-1',
        timestamp,
      },
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: 'tc-1',
        toolCallName: 'ask',
        parentMessageId: 'msg-1',
        timestamp,
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'tc-1',
        delta: '{"q":"team"}',
        timestamp,
      },
      {
        type: EventType.TOOL_CALL_END,
        toolCallId: 'tc-1',
        timestamp,
      },
      {
        type: EventType.MESSAGES_SNAPSHOT,
        timestamp,
        messages: [
          { id: 'user-1', role: 'user', content: 'File a task.' },
          {
            id: 'msg-1',
            role: 'assistant',
            content: 'One question.',
            toolCalls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'ask', arguments: '{"q":"team"}' },
              },
            ],
          },
        ],
      } as StreamChunk,
      {
        type: EventType.RUN_FINISHED,
        runId: 'run-1',
        threadId: 'thread-1',
        timestamp,
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'int-1',
              reason: 'approval',
              toolCallId: 'tc-1',
              metadata: {
                kind: 'approval',
                toolName: 'ask',
                input: { q: 'team' },
              },
            },
          ],
        },
      } as StreamChunk,
    ]

    let sawInterrupt!: () => void
    const interruptListed = new Promise<void>((resolve) => {
      sawInterrupt = resolve
    })
    const connection: SubscribeConnectionAdapter = {
      async *subscribe(signal) {
        yield* chunks
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => resolve())
        })
      },
      send: () => Promise.resolve(),
    }
    const client = new ChatClient({
      threadId: 'thread-1',
      connection,
      onInterruptStateChange: (state) => {
        if (state.interrupts.length > 0) sawInterrupt()
      },
    })
    client.subscribe()
    await interruptListed
    expect(client.getInterrupts().length).toBeGreaterThan(0)
    expect(client.getStatus()).toBe('ready')
    client.dispose()
  })
})
