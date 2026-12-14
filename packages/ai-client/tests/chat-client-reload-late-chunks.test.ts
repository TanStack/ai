import { describe, expect, it, vi } from 'vitest'
import { ChatClient } from '../src/chat-client'
import { createTextChunks } from './test-utils'
import type { ConnectConnectionAdapter } from '../src/connection-adapters'
import type { StreamChunk } from '@tanstack/ai/client'

function runStarted(runId: string): StreamChunk {
  return {
    type: 'RUN_STARTED',
    runId,
    threadId: 't1',
    timestamp: Date.now(),
  } as StreamChunk
}

function textDelta(messageId: string, delta: string): StreamChunk {
  return {
    type: 'TEXT_MESSAGE_CONTENT',
    messageId,
    timestamp: Date.now(),
    delta,
  } as StreamChunk
}

function assistantText(client: ChatClient): string {
  return client
    .getMessages()
    .filter((message) => message.role === 'assistant')
    .map((message) =>
      message.parts
        .filter((part) => part.type === 'text')
        .map((part) => ('content' in part ? String(part.content) : ''))
        .join(''),
    )
    .join('')
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { wait, open }
}

describe('ChatClient reload', () => {
  it('ignores chunks the superseded stream delivers after the reload', async () => {
    let calls = 0
    const old = gate()

    const connection: ConnectConnectionAdapter = {
      async *connect() {
        calls++
        if (calls === 1) {
          yield runStarted('run-a1')
          yield* createTextChunks('old', 'a1')
          await old.wait
          yield textDelta('a1', '!')
        } else {
          yield runStarted('run-a1-replacement')
          yield* createTextChunks('new', 'a1')
        }
      },
    }

    const client = new ChatClient({ threadId: 't1', connection })
    client.attach()

    const first = client.sendMessage('ask')
    await vi.waitFor(() => {
      expect(JSON.stringify(client.getMessages())).toContain('old')
    })

    const reloading = client.reload()
    await vi.waitFor(() => {
      expect(JSON.stringify(client.getMessages())).toContain('new')
    })

    old.open()
    await Promise.allSettled([first, reloading])

    expect(assistantText(client)).toBe('new')
  })

  it('ignores late chunks of a run that stop() ended before the reload, when the new run reuses the message id', async () => {
    let calls = 0
    const old = gate()

    const connection: ConnectConnectionAdapter = {
      async *connect() {
        calls++
        if (calls === 1) {
          yield runStarted('run-old')
          yield textDelta('old-msg', 'old')
          await old.wait
          yield textDelta('old-msg', '-late')
          return
        }
        yield runStarted('run-new')
        yield* createTextChunks('new', 'old-msg')
      },
    }

    const client = new ChatClient({ threadId: 't1', connection })
    client.attach()

    const first = client.sendMessage('ask')
    await vi.waitFor(() => expect(assistantText(client)).toBe('old'))

    client.stop()
    const reloading = client.reload()
    await vi.waitFor(() => expect(assistantText(client)).toBe('new'))

    old.open()
    await Promise.allSettled([first, reloading])
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(calls).toBe(2)
    expect(assistantText(client)).toBe('new')
  })

  it('keeps the new answer when an old chunk arrives between two chunks of a run that reuses the message id', async () => {
    let calls = 0
    const old = gate()
    const more = gate()

    const connection: ConnectConnectionAdapter = {
      async *connect() {
        calls++
        if (calls === 1) {
          yield runStarted('run-old')
          yield textDelta('a1', 'old')
          await old.wait
          yield textDelta('a1', '-late')
          return
        }
        yield runStarted('run-new')
        yield textDelta('a1', 'new')
        await more.wait
        yield* createTextChunks('-more', 'a1')
      },
    }

    const client = new ChatClient({ threadId: 't1', connection })
    client.attach()

    const first = client.sendMessage('ask')
    await vi.waitFor(() => expect(assistantText(client)).toBe('old'))

    const reloading = client.reload()
    await vi.waitFor(() => expect(assistantText(client)).toBe('new'))

    old.open()
    await new Promise((resolve) => setTimeout(resolve, 50))
    more.open()
    await Promise.allSettled([first, reloading])

    expect(assistantText(client)).toBe('new-more')
  })
})
