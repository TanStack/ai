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
function losingClient() {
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
                retryable: true,
              },
            ],
          },
        },
      }
    },
    async *joinRun() {},
    hydrate: () => {
      server.hydrates++
      return Promise.resolve(server.state)
    },
  }
  const client = new ChatClient({
    threadId: 't1',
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
  return { client, execute, server }
}

describe('resume conflict with another client', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('takes the outcome of the winning client and can send again', async () => {
    const { client, execute, server } = losingClient()
    client.attach()
    // The winner is still in flight, so the server reports the same batch.
    await vi.advanceTimersByTimeAsync(600)
    expect(server.hydrates).toBeGreaterThan(1)
    await expect(client.sendMessage('Continue')).rejects.toThrow(
      'pending interrupts',
    )

    server.state = answered
    await vi.advanceTimersByTimeAsync(2000)
    expect(client.getMessages().map((message) => message.id)).toEqual([
      'u1',
      'a1',
    ])
    await client.sendMessage('Continue')
    expect(server.sends).toBe(1)
    expect(execute).toHaveBeenCalledTimes(1)
    client.dispose()
  })

  it('clears the interrupt while the winning run still streams', async () => {
    const { client, execute, server } = losingClient()
    client.attach()
    await vi.advanceTimersByTimeAsync(10)
    server.state = {
      ...answered,
      messages: [question],
      activeRun: { runId: 'run-winner' },
    }
    await vi.advanceTimersByTimeAsync(2000)
    await client.sendMessage('Continue')
    expect(server.sends).toBe(1)
    expect(execute).toHaveBeenCalledTimes(1)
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
