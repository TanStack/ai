import { describe, expect, it, vi } from 'vitest'
import {
  EventType,
  canonicalInterruptJson,
  convertSchemaToJsonSchema,
  digestInterruptJson,
  hashSchemaInput,
  toolDefinition,
} from '@tanstack/ai/client'
import { z } from 'zod'
import { ChatClient } from '../src/chat-client'
import { createTextChunks, createToolCallChunks } from './test-utils'
import type { ConnectConnectionAdapter } from '../src/connection-adapters'

describe('client tool abortSignal', () => {
  function setup() {
    const signals: Array<AbortSignal | undefined> = []
    let call = 0
    const adapter: ConnectConnectionAdapter = {
      async *connect() {
        call++
        yield* createToolCallChunks([
          { id: `tc-${call}`, name: 'slow_tool', arguments: '{}' },
        ])
      },
    }
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
      tools: [
        {
          __toolSide: 'client' as const,
          name: 'slow_tool',
          description: 'Waits until it is cancelled',
          execute: (
            _input: unknown,
            context?: { abortSignal?: AbortSignal },
          ) => {
            const signal = context?.abortSignal
            signals.push(signal)
            return new Promise((_, reject) => {
              signal?.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              })
            })
          },
        },
      ],
    })
    return { client, signals }
  }

  it('aborts the signal of a running client tool on stop()', async () => {
    const { client, signals } = setup()
    void client.sendMessage('go')
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    expect(signals[0]?.aborted).toBe(false)
    client.stop()
    expect(signals[0]?.aborted).toBe(true)
  })

  it('gives a later tool call a fresh signal after stop()', async () => {
    const { client, signals } = setup()
    void client.sendMessage('go')
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    client.stop()
    void client.sendMessage('again')
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    expect(signals[1]?.aborted).toBe(false)
    client.stop()
  })

  it('aborts the signal of a running client tool on dispose()', async () => {
    const { client, signals } = setup()
    void client.sendMessage('go')
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    client.dispose()
    expect(signals[0]?.aborted).toBe(true)
  })

  it('does not stream again when a client tool finishes after dispose()', async () => {
    let connects = 0
    let finish: (value: unknown) => void = () => {}
    const started = vi.fn()
    const adapter: ConnectConnectionAdapter = {
      async *connect() {
        connects++
        yield* createToolCallChunks([
          { id: `tc-${connects}`, name: 'late_tool', arguments: '{}' },
        ])
      },
    }
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
      tools: [
        {
          __toolSide: 'client' as const,
          name: 'late_tool',
          description: 'Ignores its abort signal',
          execute: () => {
            started()
            return new Promise((resolve) => {
              finish = resolve
            })
          },
        },
      ],
    })
    void client.sendMessage('go')
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1))
    client.dispose()
    finish({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(connects).toBe(1)
  })

  it('ignores sends and reloads after disposal without cancelling the server run', async () => {
    const cancelRun = vi.fn(async () => {})
    const connect = vi.fn(async function* () {
      yield* createTextChunks('Hello')
    })
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: { connect, cancelRun },
    })
    await client.sendMessage('go')
    const messages = client.getMessages()
    client.dispose()
    await client.sendMessage('again')
    await client.append({ role: 'user', content: 'another' })
    await client.reload()
    expect(client.getMessages()).toEqual(messages)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(cancelRun).not.toHaveBeenCalled()
  })

  it('aborts in-flight client tools and ignores late results on reload()', async () => {
    const { client, signals } = setup()
    void client.sendMessage('go')
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    expect(signals[0]?.aborted).toBe(false)

    void client.reload()
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    client.stop()
  })

  it('does not trigger a spurious continuation when a pre-reload client tool resolves after reload()', async () => {
    let connects = 0
    let finishFirst: (value: unknown) => void = () => {}
    const adapter: ConnectConnectionAdapter = {
      async *connect() {
        connects++
        if (connects === 1) {
          yield* createToolCallChunks([
            { id: 'tc-1', name: 'slow_tool', arguments: '{}' },
          ])
          return
        }
        yield* createTextChunks('reloaded', 'msg-2')
      },
    }
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: adapter,
      tools: [
        {
          __toolSide: 'client' as const,
          name: 'slow_tool',
          description: 'Ignores abortSignal and resolves late',
          execute: () =>
            new Promise((resolve) => {
              finishFirst = resolve
            }),
        },
      ],
    })

    void client.sendMessage('go')
    await vi.waitFor(() => expect(connects).toBe(1))
    await client.reload()
    expect(connects).toBe(2)

    finishFirst({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(connects).toBe(2)
  })

  it('aborts in-flight client tools and gives later tools a fresh signal on clear()', async () => {
    const { client, signals } = setup()
    void client.sendMessage('go')
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    expect(signals[0]?.aborted).toBe(false)

    client.clear()
    expect(signals[0]?.aborted).toBe(true)

    void client.sendMessage('after-clear')
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    expect(signals[1]?.aborted).toBe(false)
    client.stop()
  })

  it('does not emit toolResultAdded after clear() when an aborted tool rejects', async () => {
    const { aiEventClient } = await import('@tanstack/ai-event-client')
    const emitted: Array<string> = []
    const unsub = aiEventClient.on('tools:result:added', (e) => {
      emitted.push(e.payload.toolCallId)
    })

    const { client, signals } = setup()
    void client.sendMessage('go')
    await vi.waitFor(() => expect(signals).toHaveLength(1))

    client.clear()
    await new Promise((resolve) => setTimeout(resolve, 20))
    unsub()
    expect(emitted).toEqual([])
  })

  it('does not let an unabortable tool block subsequent runs or re-execute after clear() and reattach', async () => {
    let phase = 1
    let execCount = 0
    let joinedRun: string | undefined
    const outputSchema = z.object({ ok: z.boolean() })
    const outputSchemaHash = hashSchemaInput(outputSchema)
    const responseSchema = convertSchemaToJsonSchema(outputSchema) ?? {}
    const responseSchemaHash = digestInterruptJson(
      canonicalInterruptJson(responseSchema),
    )
    const unabortableTool = toolDefinition({
      name: 'unabortable_tool',
      description: 'Never settles and ignores abortSignal',
      inputSchema: z.object({}),
      outputSchema,
    }).client(() => {
      execCount++
      return new Promise(() => {})
    })
    const makeInterrupt = (runId: string) => ({
      id: 'client_tool_tc-unabortable',
      reason: 'tanstack:client_tool_execution',
      toolCallId: 'tc-unabortable',
      responseSchema,
      metadata: {
        kind: 'client_tool' as const,
        toolName: 'unabortable_tool',
        input: {},
        'tanstack:interruptBinding': {
          kind: 'client-tool-execution' as const,
          interruptId: 'client_tool_tc-unabortable',
          interruptedRunId: runId,
          generation: 0,
          toolName: 'unabortable_tool',
          toolCallId: 'tc-unabortable',
          outputSchemaHash,
          responseSchemaHash,
        },
      },
    })
    const adapter: ConnectConnectionAdapter = {
      async *connect() {},
      hydrate: async () => {
        if (phase === 1) {
          return {
            messages: [],
            activeRun: { runId: 'run-1', status: 'running' as const },
            interrupts: {
              runId: 'run-1',
              pending: [makeInterrupt('run-1')],
            },
          }
        }
        if (phase === 2) {
          return {
            messages: [],
            activeRun: { runId: 'run-2', status: 'running' as const },
            interrupts: {
              runId: 'run-2',
              pending: [makeInterrupt('run-2')],
            },
          }
        }
        return {
          messages: [],
          activeRun: { runId: 'run-3', status: 'running' as const },
          interrupts: null,
        }
      },
      async *joinRun(runId: string) {
        joinedRun = runId
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId: 'thread-1',
          timestamp: Date.now(),
        } as any
      },
    }

    const client = new ChatClient({
      threadId: 'thread-1',
      persistence: true,
      connection: adapter,
      tools: [unabortableTool],
    })

    client.attach()
    await vi.waitFor(() => expect(execCount).toBe(1))

    client.clear()
    client.detach()

    phase = 2
    client.attach()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(execCount).toBe(1)
    client.detach()

    phase = 3
    client.attach()
    await vi.waitFor(() => {
      expect(joinedRun).toBe('run-3')
      expect(client.getStatus()).toBe('ready')
      expect(client.getIsLoading()).toBe(false)
      expect(client.getCurrentRunId()).toBeNull()
    })
    expect(execCount).toBe(1)
    client.detach()
  })

  it('does not retain a stale wait when execute() calls clear() synchronously', async () => {
    let phase = 1
    let execCount = 0
    let joinedRun: string | undefined
    const outputSchema = z.object({ ok: z.boolean() })
    const outputSchemaHash = hashSchemaInput(outputSchema)
    const responseSchema = convertSchemaToJsonSchema(outputSchema) ?? {}
    const responseSchemaHash = digestInterruptJson(
      canonicalInterruptJson(responseSchema),
    )
    const syncClearTool = toolDefinition({
      name: 'sync_clear_tool',
      description: 'Calls clear() synchronously then never settles',
      inputSchema: z.object({}),
      outputSchema,
    }).client(() => {
      execCount++
      clientRef.clear()
      return new Promise(() => {})
    })
    const adapter: ConnectConnectionAdapter = {
      async *connect() {},
      hydrate: async () => {
        if (phase === 1) {
          return {
            messages: [],
            activeRun: { runId: 'run-1', status: 'running' as const },
            interrupts: {
              runId: 'run-1',
              pending: [
                {
                  id: 'client_tool_tc-sync-clear',
                  reason: 'tanstack:client_tool_execution',
                  toolCallId: 'tc-sync-clear',
                  responseSchema,
                  metadata: {
                    kind: 'client_tool' as const,
                    toolName: 'sync_clear_tool',
                    input: {},
                    'tanstack:interruptBinding': {
                      kind: 'client-tool-execution' as const,
                      interruptId: 'client_tool_tc-sync-clear',
                      interruptedRunId: 'run-1',
                      generation: 0,
                      toolName: 'sync_clear_tool',
                      toolCallId: 'tc-sync-clear',
                      outputSchemaHash,
                      responseSchemaHash,
                    },
                  },
                },
              ],
            },
          }
        }
        return {
          messages: [],
          activeRun: { runId: 'run-2', status: 'running' as const },
          interrupts: null,
        }
      },
      async *joinRun(runId: string) {
        joinedRun = runId
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId: 'thread-1',
          timestamp: Date.now(),
        } as any
      },
    }

    const clientRef = new ChatClient({
      threadId: 'thread-1',
      persistence: true,
      connection: adapter,
      tools: [syncClearTool],
    })

    clientRef.attach()
    await vi.waitFor(() => expect(execCount).toBe(1))
    clientRef.detach()

    phase = 2
    clientRef.attach()
    await vi.waitFor(() => {
      expect(joinedRun).toBe('run-2')
      expect(clientRef.getStatus()).toBe('ready')
      expect(clientRef.getIsLoading()).toBe(false)
      expect(clientRef.getCurrentRunId()).toBeNull()
    })
    clientRef.detach()
  })
})
