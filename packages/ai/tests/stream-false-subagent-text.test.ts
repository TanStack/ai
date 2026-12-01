import { describe, expect, it } from 'vitest'
import { chat } from '../src/activities/chat/index'
import { defineAgent } from '../src/activities/chat/agents/define-agent'
import { streamToText } from '../src/stream-to-response'
import { EventType } from '../src/types'
import { createMockAdapter, ev } from './test-utils'
import type { StreamChunk } from '../src/types'

async function* streamOf(chunks: Array<StreamChunk>) {
  yield* chunks
}

function parentAdapter(secondText: string) {
  return createMockAdapter({
    iterations: [
      [
        ev.runStarted(),
        ev.textStart(),
        ev.textContent('Delegating. '),
        ev.textEnd(),
        ev.toolStart('call-1', 'researcher'),
        ev.toolArgs('call-1', '{}'),
        ev.runFinished('tool_calls'),
      ],
      [
        ev.runStarted(),
        ev.textStart(),
        ev.textContent(secondText),
        ev.textEnd(),
        ev.runFinished('stop'),
      ],
    ],
  }).adapter
}

describe('streamToText', () => {
  it('leaves child deltas out of text and keeps the chunks', async () => {
    const child = {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'child',
      timestamp: 2,
      delta: 'Report.',
      subagentRunId: 'child-1',
    } as StreamChunk

    const result = await streamToText(
      streamOf([
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'parent',
          timestamp: 1,
          delta: 'Delegating. ',
        },
        child,
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'parent',
          timestamp: 3,
          delta: 'All done.',
        },
      ]),
    )

    expect(result.text).toBe('Delegating. All done.')
    expect(result.chunks).toContain(child)
  })
})

describe('chat({ stream: false }) with subagents', () => {
  it('omits a streaming child from the parent text', async () => {
    const { adapter: childAdapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted('child-run', 'child-thread'),
          ev.textStart('child-message'),
          ev.textContent('Report.', 'child-message'),
          ev.textEnd('child-message'),
          ev.runFinished('stop', 'child-run', undefined, 'child-thread'),
        ],
      ],
    })
    const researcher = defineAgent({
      name: 'researcher',
      description: 'Looks up facts',
      run(ctx) {
        return chat({
          adapter: childAdapter,
          messages: ctx.messages,
          threadId: ctx.threadId,
          runId: ctx.runId,
        })
      },
    })

    const result = await chat({
      threadId: 'thread-1',
      adapter: parentAdapter('All done.'),
      messages: [{ role: 'user', content: 'Research this' }],
      subagents: { agents: [researcher] },
      stream: false,
    })

    expect(result.text).toBe('Delegating. All done.')
    expect(result.chunks).toContainEqual(
      expect.objectContaining({
        type: 'TEXT_MESSAGE_CONTENT',
        delta: 'Report.',
        subagentRunId: expect.any(String),
      }),
    )
  })

  it('omits a string child result from the parent text', async () => {
    const researcher = defineAgent({
      name: 'researcher',
      description: 'Looks up facts',
      run: () => 'Report for task 1.',
    })

    const result = await chat({
      threadId: 'thread-1',
      adapter: parentAdapter('All done.'),
      messages: [{ role: 'user', content: 'Research this' }],
      subagents: { agents: [researcher] },
      stream: false,
    })

    expect(result.text).toBe('Delegating. All done.')
    expect(result.chunks).toContainEqual(
      expect.objectContaining({
        type: 'TEXT_MESSAGE_CONTENT',
        delta: 'Report for task 1.',
        subagentRunId: expect.any(String),
      }),
    )
  })
})
