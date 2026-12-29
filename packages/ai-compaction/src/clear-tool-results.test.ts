import { describe, expect, it } from 'vitest'
import type { ModelMessage } from '@tanstack/ai'
import { clearToolResults, estimateMessageTokens } from './index'

const ctx = {
  maxTokens: 100,
  estimate: estimateMessageTokens,
  addUsage: () => undefined,
  threadId: 'thread-1',
}

const toolCall = (id: string): ModelMessage => ({
  role: 'assistant',
  content: '',
  toolCalls: [
    { id, type: 'function', function: { name: 'readFile', arguments: '{}' } },
  ],
})

const toolResult = (id: string, content = 'x'.repeat(400)): ModelMessage => ({
  role: 'tool',
  content,
  toolCallId: id,
})

describe('clearToolResults with keepRecentToolResults <= 0', () => {
  it('clears all tool results when keepRecentToolResults is 0', async () => {
    const messages: Array<ModelMessage> = [
      { role: 'user', content: 'inspect files' },
      toolCall('a'),
      toolResult('a', 'first output'),
      toolCall('b'),
      toolResult('b', 'second output'),
      { role: 'user', content: 'summarize' },
    ]

    const out = await clearToolResults({ keepRecentToolResults: 0 })(
      messages,
      ctx,
    )

    expect(out).not.toBeNull()
    expect(out).toHaveLength(messages.length)
    expect(out?.[0]).toBe(messages[0])
    expect(out?.[1]).toBe(messages[1])
    expect(out?.[2]?.content).toBe('[tool output cleared to save context]')
    expect(out?.[2]?.toolCallId).toBe('a')
    expect(out?.[3]).toBe(messages[3])
    expect(out?.[4]?.content).toBe('[tool output cleared to save context]')
    expect(out?.[4]?.toolCallId).toBe('b')
    expect(out?.[5]).toBe(messages[5])
  })

  it('clamps negative keepRecentToolResults to 0 and supports a custom stub', async () => {
    const messages: Array<ModelMessage> = [
      { role: 'user', content: 'go' },
      toolResult('a', 'secret'),
    ]

    const out = await clearToolResults({
      keepRecentToolResults: -2,
      stub: '[cleared]',
    })(messages, ctx)

    expect(out).toEqual([
      { role: 'user', content: 'go' },
      { role: 'tool', content: '[cleared]', toolCallId: 'a' },
    ])
  })

  it('returns null when there are no tool results or all are already stubbed', async () => {
    const noTools: Array<ModelMessage> = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ]
    expect(
      await clearToolResults({ keepRecentToolResults: 0 })(noTools, ctx),
    ).toBeNull()
    expect(
      await clearToolResults({ keepRecentToolResults: -1 })(noTools, ctx),
    ).toBeNull()

    const alreadyStubbed: Array<ModelMessage> = [
      { role: 'user', content: 'go' },
      toolResult('a', '[cleared]'),
    ]
    expect(
      await clearToolResults({ keepRecentToolResults: 0, stub: '[cleared]' })(
        alreadyStubbed,
        ctx,
      ),
    ).toBeNull()
  })
})
