import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EventType,
  INTERRUPT_BINDING_VERSION,
  hashSchemaInput,
  toolDefinition,
} from '@tanstack/ai/client'
import { z } from 'zod'
import { ChatClient } from '../src/chat-client'
import { createUIMessage } from './test-utils'
import type { StreamChunk } from '@tanstack/ai/client'
import type {
  ChatHydrationResult,
  ResumableConnectConnectionAdapter,
} from '../src/connection-adapters'

const outputSchema = z.object({ accountId: z.string() })
const outputSchemaHash = hashSchemaInput(outputSchema)

const question = createUIMessage('u1', 'look up the account', 'user')
const waiting: ChatHydrationResult = {
  messages: [question],
  activeRun: null,
  interrupts: {
    runId: 'run-paused',
    pending: [
      {
        id: 'client-1',
        reason: 'tanstack:client_tool_execution',
        toolCallId: 'call-1',
        metadata: {
          'tanstack:interruptBinding': {
            v: INTERRUPT_BINDING_VERSION,
            kind: 'client-tool-execution',
            interruptId: 'client-1',
            interruptedRunId: 'run-paused',
            generation: 0,
            toolName: 'lookup',
            toolCallId: 'call-1',
            outputSchemaHash,
            responseSchemaHash: outputSchemaHash,
          },
        },
      },
    ],
  },
}
const answered: ChatHydrationResult = {
  messages: [question, createUIMessage('a1', 'Found it', 'assistant')],
  activeRun: null,
  interrupts: null,
}

/** A client whose resume loses to another client on the same thread. */
function losingClient(
  retryable = true,
  firstConflictRead?: ChatHydrationResult,
) {
  const server = { state: waiting, hydrates: 0, sends: 0 }
  const execute = vi.fn(async () => ({ accountId: 'account-1' }))
  const connection: ResumableConnectConnectionAdapter = {
    async *connect(
      _messages,
      _data,
      _signal,
      context,
    ): AsyncGenerator<StreamChunk> {
      const runId = context?.runId ?? 'run'
      if (!context?.resume) {
        server.sends++
        yield { type: EventType.RUN_STARTED, runId, threadId: 't1' }
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId: 't1',
          outcome: { type: 'success' },
        }
        return
      }
      yield {
        type: EventType.RUN_ERROR,
        runId,
        threadId: 't1',
        message: 'A resume is already in flight.',
        metadata: {
          tanstack: {
            interruptErrors: [
              {
                scope: 'batch',
                threadId: 't1',
                interruptedRunId: 'run-paused',
                generation: 0,
                interruptIds: ['client-1'],
                code: 'conflict',
                message: 'A resume is already in flight.',
                source: 'server',
                retryable,
              },
            ],
          },
        },
      }
    },
    async *joinRun() {},
    hydrate: () => {
      server.hydrates++
      if (server.hydrates === 2 && firstConflictRead) server.state = answered
      return Promise.resolve(
        server.hydrates === 2 && firstConflictRead
          ? firstConflictRead
          : server.state,
      )
    },
  }
  const onHydratingChange = vi.fn()
  const client = new ChatClient({
    threadId: 't1',
    onHydratingChange,
    connection,
    persistence: true,
    tools: [
      toolDefinition({
        name: 'lookup',
        description: 'Look up an account',
        outputSchema,
      }).client(execute),
    ],
  })
  return { client, execute, onHydratingChange, server }
}

describe('resume conflict with another client', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('takes the outcome of the winning client and can send again', async () => {
    const { client, execute, onHydratingChange, server } = losingClient()
    client.attach()
    await vi.advanceTimersByTimeAsync(10)
    expect(client.getError()?.message).toContain('already in flight')
    onHydratingChange.mockClear()
    // The winner is still in flight, so the server reports the same batch.
    await vi.advanceTimersByTimeAsync(600)
    expect(server.hydrates).toBeGreaterThan(1)
    await expect(client.sendMessage('Continue')).rejects.toThrow(
      'pending interrupts',
    )

    // The server settles the batch before the winning run generates its answer.
    server.state = {
      ...answered,
      messages: [question],
      activeRun: { runId: 'run-winner' },
    }
    await vi.advanceTimersByTimeAsync(30_000)

    server.state = answered
    await vi.advanceTimersByTimeAsync(8000)
    expect(client.getMessages().map((message) => message.id)).toEqual([
      'u1',
      'a1',
    ])
    expect(client.getError()).toBeUndefined()
    expect(client.getStatus()).toBe('ready')
    expect(onHydratingChange).not.toHaveBeenCalled()
    await client.sendMessage('Continue')
    expect(server.sends).toBe(1)
    expect(execute).toHaveBeenCalledTimes(1)
    client.dispose()
  })

  it('rechecks a stale transcript when the winning run settles between reads', async () => {
    const { client, execute, server } = losingClient(true, {
      ...answered,
      messages: [question],
    })
    client.attach()
    await vi.advanceTimersByTimeAsync(10)
    expect(server.hydrates).toBe(3)
    await vi.advanceTimersByTimeAsync(1000)
    expect(client.getMessages().map((message) => message.id)).toEqual([
      'u1',
      'a1',
    ])
    expect(client.getError()).toBeUndefined()
    expect(execute).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30000)
    expect(server.hydrates).toBe(3)
    client.dispose()
  })

  it('clears the interrupt on a re-attach while the winning run streams', async () => {
    const { client, execute, server } = losingClient()
    client.attach()
    await vi.advanceTimersByTimeAsync(10)
    client.detach()
    server.state = {
      ...answered,
      messages: [question],
      activeRun: { runId: 'run-winner' },
    }
    client.attach()
    await vi.advanceTimersByTimeAsync(10)
    await client.sendMessage('Continue')
    expect(server.sends).toBe(1)
    expect(execute).toHaveBeenCalledTimes(1)
    client.dispose()
  })

  it('does not ask again for a conflict that no other client caused', async () => {
    const { client, server } = losingClient(false)
    client.attach()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.hydrates).toBe(1)
    client.dispose()
  })

  it('keeps a batch that stays pending, and stops asking', async () => {
    const { client, execute, server } = losingClient()
    client.attach()
    await vi.advanceTimersByTimeAsync(60_000)
    const { hydrates } = server
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.hydrates).toBe(hydrates)
    expect(client.getInterruptDescriptors()).toHaveLength(1)
    expect(execute).toHaveBeenCalledTimes(1)
    client.dispose()
  })

  it('stops asking when the view detaches', async () => {
    const { client, server } = losingClient()
    client.attach()
    await vi.advanceTimersByTimeAsync(10)
    client.detach()
    const { hydrates } = server
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.hydrates).toBe(hydrates)
    client.dispose()
  })
})
