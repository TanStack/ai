import { describe, expect, it } from 'vitest'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { EventType } from '../src/types'

describe('StreamProcessor approval interrupt targeting', () => {
  it('attaches approval state to the owning assistant message when a later assistant message is active', () => {
    const processor = new StreamProcessor()

    processor.processChunk({
      type: EventType.RUN_STARTED,
      runId: 'run-1',
      threadId: 'thread-1',
      timestamp: 1,
    })
    processor.processChunk({
      type: EventType.TOOL_CALL_START,
      toolCallId: 'tc-1',
      toolCallName: 'delete_item',
      parentMessageId: 'msg-1',
      timestamp: 2,
    })
    processor.processChunk({
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: 'tc-1',
      delta: '{"id":"1"}',
      timestamp: 3,
    })
    processor.processChunk({
      type: EventType.TOOL_CALL_END,
      toolCallId: 'tc-1',
      input: { id: '1' },
      timestamp: 4,
    })
    processor.processChunk({
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'msg-2',
      role: 'assistant',
      timestamp: 5,
    })
    processor.processChunk({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'msg-2',
      delta: 'Waiting for approval...',
      timestamp: 6,
    })
    processor.processChunk({
      type: EventType.RUN_FINISHED,
      runId: 'run-1',
      threadId: 'thread-1',
      timestamp: 7,
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: 'int-1',
            reason: 'approval',
            message: 'Approve delete_item?',
            toolCallId: 'tc-1',
            metadata: {
              kind: 'approval',
              toolName: 'delete_item',
              input: { id: '1' },
            },
          },
        ],
      },
    })

    const msg1 = processor.getMessages().find((m) => m.id === 'msg-1')
    const part = msg1?.parts.find(
      (p) => p.type === 'tool-call' && p.id === 'tc-1',
    )
    expect(part).toMatchObject({
      type: 'tool-call',
      id: 'tc-1',
      state: 'approval-requested',
      approval: { id: 'int-1', needsApproval: true },
    })
  })
})
