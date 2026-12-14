import { describe, expect, it } from 'vitest'
import { EventType } from '@tanstack/ai/client'
import { ChatClient } from '../src/chat-client'
import { createToolCallChunks } from './test-utils'
import type { ConnectConnectionAdapter } from '../src/connection-adapters'
import type { StreamChunk } from '@tanstack/ai/client'

function createEmptyStopChunks(runId: string): Array<StreamChunk> {
  return [
    {
      type: EventType.RUN_STARTED,
      runId,
      threadId: 'thread-1',
      timestamp: Date.now(),
    },
    {
      type: EventType.RUN_FINISHED,
      runId,
      threadId: 'thread-1',
      timestamp: Date.now(),
      metadata: { tanstack: { finishReason: 'stop' } },
    } as StreamChunk,
  ]
}

describe('empty stop continuation after parallel client tools (issue #2464)', () => {
  it('sends only one continuation when two client tools finish in the same round and the continuation ends with a bare stop', async () => {
    const executed: Array<string> = []
    const payloads: Array<string> = []
    let calls = 0

    const round1 = createToolCallChunks([
      { id: 'tc-a', name: 'echo', arguments: '{"value":"a"}' },
      { id: 'tc-b', name: 'echo', arguments: '{"value":"b"}' },
    ])

    const adapter: ConnectConnectionAdapter = {
      async *connect(messages, _data, abortSignal) {
        calls += 1
        payloads.push(JSON.stringify(messages))
        const chunks =
          calls === 1 ? round1 : createEmptyStopChunks(`run-${calls}`)
        for (const chunk of chunks) {
          if (abortSignal?.aborted) return
          yield chunk
        }
      },
    }

    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
      tools: [
        {
          __toolSide: 'client' as const,
          name: 'echo',
          description: 'Echo a value',
          execute: async (input: { value: string }) => {
            executed.push(input.value)
            return { echoed: input.value }
          },
        },
      ],
    })

    await client.sendMessage('Run both echo calls')

    expect(executed).toEqual(['a', 'b'])
    expect(calls).toBe(2)
    expect(payloads).toHaveLength(2)
    expect(client.getIsLoading()).toBe(false)
    expect(client.getStatus()).toBe('ready')
  })

  it('sends only one continuation when a second addToolResult overlaps an in-flight empty-stop continuation', async () => {
    let calls = 0
    let releaseContinuation!: () => void
    const continuationStarted = new Promise<void>((resolve) => {
      releaseContinuation = resolve
    })
    let finishContinuation!: () => void
    const continuationGate = new Promise<void>((resolve) => {
      finishContinuation = resolve
    })

    const round1 = createToolCallChunks([
      { id: 'tc-a', name: 'manual_echo', arguments: '{"value":"a"}' },
      { id: 'tc-b', name: 'manual_echo', arguments: '{"value":"b"}' },
    ])

    const adapter: ConnectConnectionAdapter = {
      async *connect(_messages, _data, abortSignal) {
        calls += 1
        if (calls === 1) {
          for (const chunk of round1) {
            if (abortSignal?.aborted) return
            yield chunk
          }
          return
        }
        if (calls === 2) {
          releaseContinuation()
          await continuationGate
        }
        for (const chunk of createEmptyStopChunks(`run-${calls}`)) {
          if (abortSignal?.aborted) return
          yield chunk
        }
      },
    }

    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
    })

    await client.sendMessage('Run manual tools')
    expect(calls).toBe(1)

    await client.addToolResult({
      toolCallId: 'tc-a',
      tool: 'manual_echo',
      output: { echoed: 'a' },
    })
    const secondResult = client.addToolResult({
      toolCallId: 'tc-b',
      tool: 'manual_echo',
      output: { echoed: 'b' },
    })

    await continuationStarted
    const overlapping = client.addToolResult({
      toolCallId: 'tc-b',
      tool: 'manual_echo',
      output: { echoed: 'b' },
    })
    finishContinuation()
    await Promise.all([secondResult, overlapping])

    expect(calls).toBe(2)
    expect(client.getStatus()).toBe('ready')
  })

  it('still sends a follow-up continuation when the continuation emits a new chained client tool call', async () => {
    const executed: Array<string> = []
    let calls = 0

    const round1 = createToolCallChunks([
      { id: 'tc-a', name: 'echo', arguments: '{"value":"a"}' },
      { id: 'tc-b', name: 'echo', arguments: '{"value":"b"}' },
    ])
    const round2 = createToolCallChunks([
      { id: 'tc-c', name: 'echo', arguments: '{"value":"c"}' },
    ])

    const adapter: ConnectConnectionAdapter = {
      async *connect(_messages, _data, abortSignal) {
        calls += 1
        const chunks =
          calls === 1
            ? round1
            : calls === 2
              ? round2
              : createEmptyStopChunks(`run-${calls}`)
        for (const chunk of chunks) {
          if (abortSignal?.aborted) return
          yield chunk
        }
      },
    }

    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
      tools: [
        {
          __toolSide: 'client' as const,
          name: 'echo',
          description: 'Echo a value',
          execute: async (input: { value: string }) => {
            executed.push(input.value)
            return { echoed: input.value }
          },
        },
      ],
    })

    await client.sendMessage('Run chained client tools')

    expect(executed).toEqual(['a', 'b', 'c'])
    expect(calls).toBe(3)
    expect(client.getStatus()).toBe('ready')
  })

  it('continues again after reload even when the reloaded run reuses the same tool call IDs', async () => {
    const executed: Array<string> = []
    let calls = 0

    const round1 = createToolCallChunks([
      { id: 'tc-a', name: 'echo', arguments: '{"value":"a"}' },
      { id: 'tc-b', name: 'echo', arguments: '{"value":"b"}' },
    ])

    const adapter: ConnectConnectionAdapter = {
      async *connect(_messages, _data, abortSignal) {
        calls += 1
        const chunks =
          calls === 1 || calls === 3
            ? round1
            : createEmptyStopChunks(`run-${calls}`)
        for (const chunk of chunks) {
          if (abortSignal?.aborted) return
          yield chunk
        }
      },
    }

    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
      tools: [
        {
          __toolSide: 'client' as const,
          name: 'echo',
          description: 'Echo a value',
          execute: async (input: { value: string }) => {
            executed.push(input.value)
            return { echoed: input.value }
          },
        },
      ],
    })

    await client.sendMessage('Initial turn')
    expect(calls).toBe(2)

    await client.reload()
    expect(calls).toBe(4)
    expect(executed).toEqual(['a', 'b', 'a', 'b'])
    expect(client.getStatus()).toBe('ready')
  })

  it('does not suppress continuation when setMessagesManually replaces the transcript mid-continuation', async () => {
    let calls = 0
    const payloads: Array<string> = []
    let replaced = false

    const round1 = createToolCallChunks([
      { id: 'tc-a', name: 'manual_echo', arguments: '{"value":"a"}' },
      { id: 'tc-b', name: 'manual_echo', arguments: '{"value":"b"}' },
    ])

    const adapter: ConnectConnectionAdapter = {
      async *connect(messages, _data, abortSignal) {
        calls += 1
        payloads.push(JSON.stringify(messages))
        const chunks =
          calls === 1 ? round1 : createEmptyStopChunks(`run-${calls}`)
        for (const chunk of chunks) {
          if (abortSignal?.aborted) return
          yield chunk
        }
      },
    }

    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
      onResponse: () => {
        if (calls === 1 && !replaced) {
          replaced = true
          // Replace the transcript during the continuation's onResponse hook
          // with edited user content while preserving the same assistant/tool IDs.
          const current = client.getMessages()
          const edited = current.map((msg) => {
            if (msg.role === 'user') {
              return {
                ...msg,
                parts: [{ type: 'text' as const, content: 'Edited prompt' }],
              }
            }
            return {
              ...msg,
              parts: msg.parts.filter(
                (p) => !(p.type === 'tool-result' && p.toolCallId === 'tc-b'),
              ),
            }
          })
          client.setMessagesManually(edited)
        }
      },
    })

    await client.sendMessage('Original prompt')
    expect(calls).toBe(1)

    await client.addToolResult({
      toolCallId: 'tc-a',
      tool: 'manual_echo',
      output: { echoed: 'a' },
    })
    await client.addToolResult({
      toolCallId: 'tc-b',
      tool: 'manual_echo',
      output: { echoed: 'b' },
    })
    expect(calls).toBe(2)

    // Now supply tc-b's result for the manually replaced transcript B;
    // the stale continuation from transcript A must not suppress it.
    await client.addToolResult({
      toolCallId: 'tc-b',
      tool: 'manual_echo',
      output: { echoed: 'b' },
    })

    expect(calls).toBe(3)
    expect(payloads[2]).toContain('Edited prompt')
    expect(client.getStatus()).toBe('ready')
  })
})
