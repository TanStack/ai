import { describe, expect, it, vi } from 'vitest'
import { ChatClient } from '../src/chat-client'
import { createTextChunks, createUIMessage } from './test-utils'
import type { ModelMessage } from '@tanstack/ai/client'
import type {
  ChatHydrationResult,
  ResumableConnectConnectionAdapter,
} from '../src/connection-adapters'
import type { UIMessage } from '../src/types'

// Issue #2228: a server-rendered page seeds the thread's active run with
// `initialResumeSnapshot` in server-authoritative mode.
const user = createUIMessage('u1', 'Question')

function seededClient(options: {
  initialMessages?: Array<UIMessage>
  hydrate: () => Promise<ChatHydrationResult>
  cancelRun?: ResumableConnectConnectionAdapter['cancelRun']
}) {
  const calls: Array<string> = []
  const sent: Array<Array<string>> = []
  const connection: ResumableConnectConnectionAdapter = {
    async *connect(messages: Array<UIMessage> | Array<ModelMessage>) {
      sent.push(messages.map((m) => ('id' in m ? String(m.id) : m.role)))
      yield* createTextChunks('ok', 'a2')
    },
    async *joinRun(runId) {
      calls.push(`join:${runId}`)
      yield* createTextChunks('Answer', 'a1')
    },
    hydrate: () => {
      calls.push('hydrate')
      return options.hydrate()
    },
    ...(options.cancelRun && { cancelRun: options.cancelRun }),
  }
  const client = new ChatClient({
    threadId: 't1',
    persistence: true,
    history: { pageSize: 500 },
    initialMessages: options.initialMessages ?? [user],
    initialResumeSnapshot: { resumeState: { threadId: 't1', runId: 'r1' } },
    connection,
  })
  return { client, calls, sent }
}

describe('ChatClient seeded in-flight run (persistence: true)', () => {
  it('loads the thread, joins the run, and then sends only the new turn', async () => {
    const { client, calls, sent } = seededClient({
      hydrate: () =>
        Promise.resolve({
          messages: [user],
          activeRun: { runId: 'r1' },
          interrupts: null,
        }),
    })

    // The first render shows the run, before any request.
    expect(client.getSnapshot()).toMatchObject({
      isLoading: true,
      status: 'streaming',
      runId: 'r1',
    })
    expect(calls).toEqual([])

    client.attach()
    await vi.waitFor(() => expect(client.getIsLoading()).toBe(false))
    expect(calls).toEqual(['hydrate', 'join:r1'])

    await client.sendMessage('Follow-up')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toHaveLength(2)
    expect(sent[0]?.[0]).toBe('a1')
  })

  it('stops loading when the server reports no active run', async () => {
    const { client, calls } = seededClient({
      hydrate: () =>
        Promise.resolve({
          messages: [user],
          activeRun: null,
          interrupts: null,
        }),
    })
    client.attach()
    await vi.waitFor(() => expect(client.getIsLoading()).toBe(false))
    expect(calls).toEqual(['hydrate'])
    expect(client.getSnapshot()).toMatchObject({ status: 'ready', runId: null })
  })

  it('cancels the seeded run on stop() before attach()', () => {
    const cancelRun = vi.fn(() => Promise.resolve())
    const { client } = seededClient({
      hydrate: () => new Promise(() => {}),
      cancelRun,
    })
    client.stop()
    expect(cancelRun).toHaveBeenCalledWith({ runId: 'r1', threadId: 't1' })
    expect(client.getIsLoading()).toBe(false)
    expect(client.getSnapshot()).toMatchObject({ runId: null })
  })

  it.each([
    [{}, { stopReason: 'aborted' }],
    [{ finishReason: 'stop' }, { finishReason: 'stop' }],
    [{ stopReason: 'error' }, { stopReason: 'error' }],
    [{ modelCallCompleted: true }, { modelCallCompleted: true }],
  ])(
    'hydrates a stopped reply with server metadata %j',
    async (server, expected) => {
      const assistant = {
        ...createUIMessage('a1', 'Partial answer', 'assistant'),
        metadata: { tanstack: { run: { id: 'r1' } } },
      }
      const { client } = seededClient({
        initialMessages: [user, assistant],
        hydrate: async () => ({
          messages: [
            user,
            {
              ...createUIMessage('a1', 'Updated answer', 'assistant'),
              metadata: { tanstack: { runId: 'r1', ...server } },
            },
          ],
          activeRun: { runId: 'r1' },
          interrupts: null,
        }),
      })

      client.stop()

      expect(client.getSnapshot().messages).toEqual([
        user,
        {
          ...assistant,
          metadata: { tanstack: { run: { id: 'r1' }, stopReason: 'aborted' } },
        },
      ])
      client.attach()
      await vi.waitFor(() => expect(client.getIsHydrating()).toBe(false))
      expect(client.getMessages()[1]).toEqual({
        ...createUIMessage('a1', 'Updated answer', 'assistant'),
        metadata: { tanstack: { runId: 'r1', ...expected } },
      })
      client.dispose()
    },
  )

  it.each([
    { run: { id: 'r1' }, finishReason: 'stop' },
    { run: { id: 'other' } },
  ])('preserves a reply with %j when stopped before attach()', (tanstack) => {
    const assistant = {
      ...createUIMessage('a1', 'Answer', 'assistant'),
      metadata: { tanstack },
    }
    const { client } = seededClient({
      initialMessages: [user, assistant],
      hydrate: () => new Promise(() => {}),
    })

    client.stop()

    expect(client.getSnapshot().messages).toEqual([user, assistant])
  })

  it('does not rejoin a seeded run after stop() then attach()', async () => {
    const cancelRun = vi.fn(() => Promise.resolve())
    const { client, calls } = seededClient({
      hydrate: () =>
        Promise.resolve({
          messages: [user],
          activeRun: { runId: 'r1' },
          interrupts: null,
        }),
      cancelRun,
    })
    client.stop()
    client.attach()
    await vi.waitFor(() => expect(client.getIsHydrating()).toBe(false))
    expect(cancelRun).toHaveBeenCalledWith({ runId: 'r1', threadId: 't1' })
    expect(calls).toEqual(['hydrate'])
    expect(client.getSnapshot()).toMatchObject({
      isLoading: false,
      runId: null,
    })
  })

  it('does not rejoin when stop() runs during an in-flight hydrate', async () => {
    let resolveHydrate!: (value: ChatHydrationResult) => void
    const hydratePromise = new Promise<ChatHydrationResult>((resolve) => {
      resolveHydrate = resolve
    })
    const cancelRun = vi.fn(() => Promise.resolve())
    const { client, calls } = seededClient({
      hydrate: () => hydratePromise,
      cancelRun,
    })
    client.attach()
    await vi.waitFor(() => expect(calls).toEqual(['hydrate']))
    client.stop()
    resolveHydrate({
      messages: [user],
      activeRun: { runId: 'r1' },
      interrupts: null,
    })
    await vi.waitFor(() => expect(client.getIsHydrating()).toBe(false))
    expect(cancelRun).toHaveBeenCalledWith({ runId: 'r1', threadId: 't1' })
    expect(calls).toEqual(['hydrate'])
    expect(client.getSnapshot()).toMatchObject({
      isLoading: false,
      runId: null,
    })
  })

  it('sends a turn queued during the seed when hydrate finds no active run', async () => {
    const { client, calls, sent } = seededClient({
      hydrate: () =>
        Promise.resolve({
          messages: [user],
          activeRun: null,
          interrupts: null,
        }),
    })
    void client.sendMessage('Follow-up')
    expect(client.getQueue()).toHaveLength(1)
    client.attach()
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(calls).toEqual(['hydrate'])
    expect(client.getQueue()).toHaveLength(0)
    expect(client.getIsLoading()).toBe(false)
  })

  it('sends a turn queued during the seed after the rejoin finishes', async () => {
    const { client, calls, sent } = seededClient({
      hydrate: () =>
        Promise.resolve({
          messages: [user],
          activeRun: { runId: 'r1' },
          interrupts: null,
        }),
    })
    void client.sendMessage('Follow-up')
    expect(client.getQueue()).toHaveLength(1)
    client.attach()
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(calls).toEqual(['hydrate', 'join:r1'])
    expect(client.getQueue()).toHaveLength(0)
    expect(client.getIsLoading()).toBe(false)
  })
})
