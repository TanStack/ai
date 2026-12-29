import { describe, expect, it } from 'vitest'
import { provideMetadata } from '@tanstack/ai'
import type {
  ChatMiddlewareConfig,
  ChatMiddlewareContext,
  MetadataStore,
  ModelMessage,
} from '@tanstack/ai'
import {
  clearToolResults,
  composeStrategies,
  estimateMessageTokens,
  evictOldest,
  withCompaction,
} from './index'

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

    const withTools: Array<ModelMessage> = [
      { role: 'user', content: 'go' },
      toolResult('a', 'first'),
      toolResult('b', 'second'),
    ]
    expect(
      await clearToolResults({ keepRecentToolResults: Number.NaN })(
        withTools,
        ctx,
      ),
    ).toBeNull()
    expect(
      await clearToolResults({ keepRecentToolResults: 1.5 })(withTools, ctx),
    ).toBeNull()
  })

  it('uses a distinct automatic checkpoint key for keepRecentToolResults 0 so upgraded composed strategies do not reuse stale checkpoints', async () => {
    const values = new Map<string, unknown>()
    const store: MetadataStore = {
      get: async (namespace, key) => values.get(`${namespace}:${key}`) ?? null,
      set: async (namespace, key, value) => {
        values.set(`${namespace}:${key}`, value)
      },
      delete: async (namespace, key) => {
        values.delete(`${namespace}:${key}`)
      },
    }
    const makeCtx = (): ChatMiddlewareContext => {
      // oxlint-disable-next-line eslint-js/no-restricted-syntax -- focused hook stub
      const mCtx = {
        requestId: 'req-1',
        runId: 'run-1',
        threadId: 'thread-1',
        phase: 'beforeModel' as const,
        iteration: 0,
        messages: [],
        systemPrompts: [],
        tools: [],
        provider: 'test',
        model: 'test',
        capabilities: { markProvided: () => undefined },
        emitCustomEvent: () => undefined,
        defer: () => undefined,
      } as unknown as ChatMiddlewareContext
      provideMetadata(mCtx, store)
      return mCtx
    }
    const messages: Array<ModelMessage> = [
      { role: 'user', content: 'old '.repeat(400) },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'run it' },
      toolCall('a'),
      toolResult('a', 'LAST_OUTPUT'),
      { role: 'user', content: 'done?' },
    ]
    const config: ChatMiddlewareConfig = {
      messages,
      systemPrompts: [],
      tools: [],
    }

    // Seed a pre-fix checkpoint written under the old `clear-tool-results:0:...` key
    // when clearToolResults({ keepRecentToolResults: 0 }) returned null and evictOldest ran.
    const oldMw = withCompaction({
      maxTokens: 300,
      strategy: evictOldest(),
      strategyKey:
        'clear-tool-results:0:[tool output cleared to save context]|evict-oldest:half',
    })
    await oldMw.onConfig?.(makeCtx(), config)

    let compactions = 0
    const upgraded = withCompaction({
      maxTokens: 300,
      strategy: composeStrategies(
        clearToolResults({ keepRecentToolResults: 0 }),
        evictOldest(),
      ),
      onCompact: () => {
        compactions++
      },
    })

    const first = await upgraded.onConfig?.(makeCtx(), config)
    expect(compactions).toBe(1)
    expect(
      first?.providerMessages?.find((m) => m.role === 'tool')?.content,
    ).toBe('[tool output cleared to save context]')

    const second = await upgraded.onConfig?.(makeCtx(), config)
    expect(compactions).toBe(1)
    expect(
      second?.providerMessages?.find((m) => m.role === 'tool')?.content,
    ).toBe('[tool output cleared to save context]')
  })
})
