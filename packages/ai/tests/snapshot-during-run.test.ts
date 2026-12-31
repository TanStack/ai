import { describe, expect, it, vi } from 'vitest'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { EventType } from '../src/types'
import type { StreamChunk, ToolCallPart } from '../src/types'

/**
 * A MESSAGES_SNAPSHOT while a run is open replaces the transcript.
 * The run itself stays open: the RUN_FINISHED after the snapshot still
 * ends that run, a sibling run stays unfinished, and tool-argument
 * deltas after the snapshot still append.
 */
function chunk(
  type: StreamChunk['type'],
  fields: Record<string, unknown>,
): StreamChunk {
  return { type, timestamp: 1, ...fields } as StreamChunk
}

const runStarted = (runId: string) =>
  chunk(EventType.RUN_STARTED, { runId, threadId: 'thread-1' })

const text = (messageId: string, delta: string): Array<StreamChunk> => [
  chunk(EventType.TEXT_MESSAGE_START, { messageId, role: 'assistant' }),
  chunk(EventType.TEXT_MESSAGE_CONTENT, { messageId, delta }),
  chunk(EventType.TEXT_MESSAGE_END, { messageId }),
]

function snapshot(messages: Array<Record<string, unknown>>): StreamChunk {
  return chunk(EventType.MESSAGES_SNAPSHOT, { messages })
}

function assistantWithCall(messageId: string, args: string) {
  return {
    id: messageId,
    role: 'assistant',
    toolCalls: [
      {
        id: 'tc-1',
        type: 'function',
        function: { name: 'ask', arguments: args },
      },
    ],
  }
}

describe('MESSAGES_SNAPSHOT during an open run', () => {
  it('ends the run and keeps the model identity from RUN_FINISHED', () => {
    const onStreamEnd = vi.fn()
    const processor = new StreamProcessor({ events: { onStreamEnd } })
    const steps: Array<StreamChunk> = [
      runStarted('run-1'),
      ...text('msg-1', 'Ask first.'),
      chunk(EventType.TOOL_CALL_START, {
        toolCallId: 'tc-1',
        toolCallName: 'ask',
        parentMessageId: 'msg-1',
      }),
      chunk(EventType.TOOL_CALL_ARGS, { toolCallId: 'tc-1', delta: '{"q":' }),
      snapshot([
        { id: 'user-1', role: 'user', content: 'File a task.' },
        assistantWithCall('msg-1', '{"q":'),
      ]),
      chunk(EventType.TOOL_CALL_ARGS, { toolCallId: 'tc-1', delta: '"x"}' }),
      chunk(EventType.TOOL_CALL_END, { toolCallId: 'tc-1' }),
      chunk(EventType.RUN_FINISHED, {
        runId: 'run-1',
        threadId: 'thread-1',
        model: 'gpt-test',
        responseId: 'resp-1',
        metadata: { tanstack: { finishReason: 'stop' } },
      }),
    ]
    for (const step of steps) processor.processChunk(step)

    expect(onStreamEnd).toHaveBeenCalledTimes(1)
    expect(onStreamEnd.mock.calls[0]?.[0].id).toBe('msg-1')
    const message = processor.getMessages().find((m) => m.id === 'msg-1')
    expect(message?.metadata).toMatchObject({
      tanstack: {
        finishReason: 'stop',
        model: 'gpt-test',
        responseId: 'resp-1',
      },
    })
    const call = message?.parts.find(
      (part): part is ToolCallPart => part.type === 'tool-call',
    )
    expect(call?.arguments).toBe('{"q":"x"}')
    expect(call?.input).toEqual({ q: 'x' })
  })

  it('leaves a second run unfinished when the first one ends after the snapshot', () => {
    const processor = new StreamProcessor()
    const steps: Array<StreamChunk> = [
      runStarted('run-a'),
      ...text('msg-a', 'A'),
      runStarted('run-b'),
      ...text('msg-b', 'B'),
      snapshot([
        { id: 'msg-a', role: 'assistant', content: 'A' },
        { id: 'msg-b', role: 'assistant', content: 'B' },
      ]),
      chunk(EventType.RUN_FINISHED, {
        runId: 'run-a',
        threadId: 'thread-1',
        metadata: { tanstack: { finishReason: 'stop' } },
      }),
    ]
    for (const step of steps) processor.processChunk(step)

    expect(processor.getState().done).toBe(false)
  })
})
