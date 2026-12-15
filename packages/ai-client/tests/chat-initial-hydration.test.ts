import { describe, expect, it, vi } from 'vitest'
import {
  INTERRUPT_BINDING_VERSION,
  hashSchemaInput,
  toolDefinition,
} from '@tanstack/ai/client'
import { z } from 'zod'
import { ChatClient } from '../src/chat-client'
import { createTextChunks, createUIMessage } from './test-utils'
import type {
  ChatHydrateOptions,
  ChatHydrationResult,
  ResumableConnectConnectionAdapter,
} from '../src/connection-adapters'

// `initialHydration`: a route loader already loaded the server-owned thread.
const user = createUIMessage('u1', 'Question')
const reply = createUIMessage('a0', 'Earlier answer', 'assistant')

function seededClient(
  seed: ChatHydrationResult,
  hydrate: (
    threadId: string,
    options?: ChatHydrateOptions,
  ) => Promise<ChatHydrationResult> = () => Promise.resolve(seed),
  extra?: { tools?: ConstructorParameters<typeof ChatClient>[0]['tools'] },
) {
  const calls: Array<string> = []
  const hydrateOptions: Array<ChatHydrateOptions | undefined> = []
  const joinSignals: Array<AbortSignal | undefined> = []
  const connection: ResumableConnectConnectionAdapter = {
    async *connect() {},
    async *joinRun(runId, signal) {
      calls.push(`join:${runId}`)
      joinSignals.push(signal)
      yield* createTextChunks('Answer', 'a1')
    },
    hydrate: (threadId, options) => {
      calls.push('hydrate')
      hydrateOptions.push(options)
      return hydrate(threadId, options)
    },
  }
  const client = new ChatClient({
    threadId: 't1',
    persistence: true,
    history: { pageSize: 2 },
    initialHydration: seed,
    connection,
    ...(extra?.tools !== undefined ? { tools: extra.tools } : {}),
  })
  return { client, calls, hydrateOptions, joinSignals }
}

/** Wait one macrotask, so a same-tick re-attach window is over. */
function nextTask() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function messageIds(client: ChatClient) {
  return client.getMessages().map((message) => message.id)
}

describe('ChatClient initialHydration', () => {
  it('shows the seeded thread on the first snapshot, not hydrating', () => {
    const { client } = seededClient({
      messages: [user, reply],
      activeRun: null,
      interrupts: null,
    })

    const snapshot = client.getSnapshot()
    expect(snapshot.messages.map((message) => message.id)).toEqual(['u1', 'a0'])
    expect(snapshot.isHydrating).toBe(false)
    expect(snapshot.isLoading).toBe(false)

    client.dispose()
  })

  it('ignores initialMessages and initialResumeSnapshot when a seed is set', () => {
    const client = new ChatClient({
      threadId: 't1',
      persistence: true,
      initialHydration: {
        messages: [reply],
        activeRun: null,
        interrupts: null,
      },
      initialMessages: [user],
      initialResumeSnapshot: { resumeState: { threadId: 't1', runId: 'old' } },
      connection: { async *connect() {} },
    })

    const snapshot = client.getSnapshot()
    expect(snapshot.messages.map((message) => message.id)).toEqual(['a0'])
    expect(snapshot.isLoading).toBe(false)
    expect(snapshot.runId).toBeNull()

    client.dispose()
  })

  it('sends no hydrate GET on the first attach', async () => {
    const { client, calls } = seededClient({
      messages: [user, reply],
      activeRun: null,
      interrupts: null,
    })

    client.attach()
    await Promise.resolve()

    expect(calls).toEqual([])
    expect(messageIds(client)).toEqual(['u1', 'a0'])
    expect(client.getIsHydrating()).toBe(false)

    client.dispose()
  })

  it('starts as loading for an active run and streams it after attach', async () => {
    const { client, calls } = seededClient({
      messages: [user],
      activeRun: { runId: 'r1' },
      interrupts: null,
    })

    expect(client.getSnapshot()).toMatchObject({
      isLoading: true,
      status: 'streaming',
      runId: 'r1',
      isHydrating: false,
    })

    client.attach()

    await vi.waitFor(() => expect(client.getIsLoading()).toBe(false))
    expect(calls).toEqual(['join:r1'])
    expect(messageIds(client)).toEqual(['u1', 'a1'])
    expect(client.getStatus()).toBe('ready')

    client.dispose()
  })

  it('restores pending interrupts before attach', () => {
    const { client, calls } = seededClient({
      messages: [user],
      activeRun: null,
      interrupts: {
        runId: 'r1',
        pending: [
          {
            id: 'i1',
            reason: 'confirmation',
            metadata: {
              'tanstack:interruptBinding': {
                v: INTERRUPT_BINDING_VERSION,
                kind: 'generic',
                interruptId: 'i1',
                interruptedRunId: 'r1',
                generation: 1,
                responseSchemaHash: 'none',
              },
            },
          },
        ],
      },
    })

    const [interrupt] = client.getSnapshot().interruptState.interrupts
    expect(interrupt).toMatchObject({
      kind: 'generic',
      canResolve: true,
      interruptedRunId: 'r1',
    })
    expect(client.getIsLoading()).toBe(false)
    expect(calls).toEqual([])

    client.dispose()
  })

  it('loads the thread from the server on a later attach', async () => {
    const newer = createUIMessage('a2', 'Newer answer', 'assistant')
    const { client, calls } = seededClient(
      { messages: [user], activeRun: null, interrupts: null },
      () =>
        Promise.resolve({
          messages: [user, newer],
          activeRun: null,
          interrupts: null,
        }),
    )

    client.attach()
    client.detach()
    await nextTask()
    client.attach()

    await vi.waitFor(() => expect(messageIds(client)).toEqual(['u1', 'a2']))
    expect(calls).toEqual(['hydrate'])

    client.dispose()
  })

  it('reuses the seed on a same-tick re-attach, as in React Strict Mode', async () => {
    const { client, calls } = seededClient({
      messages: [user, reply],
      activeRun: null,
      interrupts: null,
    })

    client.attach()
    client.detach()
    client.attach()
    await nextTask()

    expect(calls).toEqual([])
    expect(client.getIsHydrating()).toBe(false)

    client.dispose()
  })

  it('rejoins again without a GET or a leaked stream on a same-tick re-attach', async () => {
    const { client, calls, joinSignals } = seededClient({
      messages: [user],
      activeRun: { runId: 'r1' },
      interrupts: null,
    })

    client.attach()
    client.detach()
    client.attach()

    await vi.waitFor(() => expect(client.getIsLoading()).toBe(false))
    expect(calls).toEqual(['join:r1', 'join:r1'])
    expect(joinSignals[0]?.aborted).toBe(true)
    expect(messageIds(client)).toEqual(['u1', 'a1'])

    client.dispose()
  })

  it('shows a seed that another client used, then loads it from the server', async () => {
    // A router serves cached loader data on a revisit: the same object.
    const seed: ChatHydrationResult = {
      messages: [user],
      activeRun: null,
      interrupts: null,
    }
    const newer = createUIMessage('a2', 'Newer answer', 'assistant')
    const first = seededClient(seed)
    first.client.attach()
    first.client.dispose()
    await nextTask()

    const second = seededClient(seed, () =>
      Promise.resolve({
        messages: [user, newer],
        activeRun: null,
        interrupts: null,
      }),
    )
    expect(messageIds(second.client)).toEqual(['u1'])

    second.client.attach()

    await vi.waitFor(() =>
      expect(messageIds(second.client)).toEqual(['u1', 'a2']),
    )
    expect(first.calls).toEqual([])
    expect(second.calls).toEqual(['hydrate'])

    second.client.dispose()
  })

  it('replaces a reused seed when the hydrate GET returns no messages', async () => {
    const seed: ChatHydrationResult = {
      messages: [user],
      activeRun: null,
      interrupts: null,
    }
    const first = seededClient(seed)
    first.client.attach()
    first.client.dispose()
    await nextTask()

    const second = seededClient(seed, () =>
      Promise.resolve({
        messages: [],
        activeRun: null,
        interrupts: null,
      }),
    )
    expect(messageIds(second.client)).toEqual(['u1'])

    second.client.attach()

    await vi.waitFor(() => expect(messageIds(second.client)).toEqual([]))
    expect(second.calls).toEqual(['hydrate'])

    second.client.dispose()
  })

  it('lets only the client that attaches use a shared seed', async () => {
    // React Strict Mode builds a client twice and attaches only one of them.
    const seed: ChatHydrationResult = {
      messages: [user],
      activeRun: null,
      interrupts: null,
    }
    const discarded = seededClient(seed)
    const kept = seededClient(seed)

    kept.client.attach()
    await nextTask()

    expect(kept.calls).toEqual([])
    expect(discarded.calls).toEqual([])

    discarded.client.dispose()
    kept.client.dispose()
  })

  it.each([
    ['clear()', (client: ChatClient) => client.clear()],
    [
      'setMessagesManually()',
      (client: ChatClient) => client.setMessagesManually([user]),
    ],
  ])(
    'does not rejoin the seeded run after %s before attach',
    async (_, act) => {
      const { client, calls } = seededClient({
        messages: [user],
        activeRun: { runId: 'r1' },
        interrupts: null,
      })

      act(client)
      client.attach()
      await nextTask()

      expect(calls).toEqual([])
      expect(client.getIsLoading()).toBe(false)

      client.dispose()
    },
  )

  it('seeds history paging from a truncated page', async () => {
    const older = createUIMessage('u0', 'Oldest', 'user')
    const { client, hydrateOptions } = seededClient(
      {
        messages: [user, reply],
        activeRun: null,
        interrupts: null,
        page: { truncated: true, cursor: 'u1' },
      },
      () =>
        Promise.resolve({
          messages: [older],
          activeRun: null,
          interrupts: null,
          page: { truncated: false },
        }),
    )

    expect(client.getSnapshot().hasOlderMessages).toBe(true)

    client.attach()
    await client.loadOlderMessages()

    expect(hydrateOptions).toEqual([{ before: 'u1', limit: 2 }])
    expect(messageIds(client)).toEqual(['u0', 'u1', 'a0'])
    expect(client.getHasOlderMessages()).toBe(false)

    client.dispose()
  })

  it('hydrates from the server after stop() then attach()', async () => {
    const newer = createUIMessage('a2', 'Server answer', 'assistant')
    const { client, calls } = seededClient(
      {
        messages: [user],
        activeRun: { runId: 'r1' },
        interrupts: null,
      },
      () =>
        Promise.resolve({
          messages: [user, newer],
          activeRun: null,
          interrupts: null,
        }),
    )

    client.stop()
    client.attach()

    await vi.waitFor(() => expect(messageIds(client)).toEqual(['u1', 'a2']))
    expect(calls).toEqual(['hydrate'])
    expect(client.getSnapshot()).toMatchObject({
      isLoading: false,
      runId: null,
    })

    client.dispose()
  })

  it('does not throw for a frozen seed with a subagent part', () => {
    const source = new ChatClient({
      threadId: 't1',
      connection: { async *connect() {} },
      initialMessages: [
        {
          id: 'a0',
          role: 'assistant',
          parts: [
            {
              type: 'subagent',
              subagent: {
                id: 'sub-1',
                name: 'researcher',
                status: 'finished',
                messages: [],
              },
            },
          ],
        },
      ],
    })
    const frozen = source.getSnapshot().messages
    expect(Object.isFrozen(frozen[0]?.parts[0])).toBe(true)
    source.dispose()

    expect(() => {
      const { client } = seededClient({
        messages: [...frozen],
        activeRun: null,
        interrupts: null,
      })
      expect(typeof client.getSubagents()[0]?.stop).toBe('function')
      client.dispose()
    }).not.toThrow()
  })

  it('does not mutate a plain seed with a subagent part', () => {
    const subagent = {
      id: 'sub-1',
      name: 'researcher',
      status: 'finished' as const,
      messages: [] as Array<never>,
    }
    const seed: ChatHydrationResult = {
      messages: [
        {
          id: 'a0',
          role: 'assistant',
          parts: [
            {
              type: 'subagent',
              subagent,
            },
          ],
        },
      ],
      activeRun: null,
      interrupts: null,
    }

    const { client } = seededClient(seed)
    expect(typeof client.getSubagents()[0]?.stop).toBe('function')
    expect(subagent).not.toHaveProperty('stop')
    client.dispose()
  })

  it('does not rejoin the stopped run after stop() then sendMessage() then attach()', async () => {
    const { client, calls } = seededClient({
      messages: [user],
      activeRun: { runId: 'r1' },
      interrupts: null,
    })

    client.stop()
    await client.sendMessage('hi')
    client.attach()
    await nextTask()

    expect(calls.filter((call) => call.startsWith('join:'))).toEqual([])

    client.dispose()
  })

  it('does not run a pending client tool on a shared seed before the hydrate GET', async () => {
    const outputSchema = z.object({ ok: z.boolean() })
    const outputSchemaHash = hashSchemaInput(outputSchema)
    const seed: ChatHydrationResult = {
      messages: [user],
      activeRun: null,
      interrupts: {
        runId: 'r1',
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
                interruptedRunId: 'r1',
                generation: 1,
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
    const first = seededClient(seed)
    first.client.attach()
    first.client.dispose()
    await nextTask()

    let releaseHydrate!: (value: ChatHydrationResult) => void
    const hydrateHeld = new Promise<ChatHydrationResult>((resolve) => {
      releaseHydrate = resolve
    })
    const secondExecute = vi.fn(async () => ({ ok: true }))
    const second = seededClient(seed, () => hydrateHeld, {
      tools: [
        toolDefinition({
          name: 'lookup',
          description: 'Look up',
          outputSchema,
        }).client(secondExecute),
      ],
    })
    second.client.attach()
    await Promise.resolve()

    expect(second.calls).toEqual(['hydrate'])
    expect(secondExecute).not.toHaveBeenCalled()

    releaseHydrate({
      messages: [user],
      activeRun: null,
      interrupts: null,
    })
    await nextTask()
    expect(secondExecute).not.toHaveBeenCalled()

    second.client.dispose()
  })
})
