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
const user = createUIMessage('u1', 'user', 'Question')

function seededClient(options: {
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
    initialMessages: [user],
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
  })
})
