import { describe, expect, it, vi } from 'vitest'
import { ChatClient } from '../src/chat-client'
import { createTextChunks } from './test-utils'
import type { ConnectConnectionAdapter } from '../src/connection-adapters'
import type { StreamChunk } from '@tanstack/ai/client'

describe('ChatClient reload', () => {
  it('ignores chunks the superseded stream delivers after the reload', async () => {
    let calls = 0
    let releaseOld!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseOld = resolve
    })

    const connection: ConnectConnectionAdapter = {
      async *connect() {
        calls++
        if (calls === 1) {
          yield {
            type: 'RUN_STARTED',
            runId: 'run-a1',
            threadId: 't1',
            timestamp: Date.now(),
          } as StreamChunk
          yield* createTextChunks('old', 'a1')
          await gate
          yield {
            type: 'TEXT_MESSAGE_CONTENT',
            messageId: 'a1',
            timestamp: Date.now(),
            delta: '!',
          } as StreamChunk
        } else {
          yield {
            type: 'RUN_STARTED',
            runId: 'run-a1-replacement',
            threadId: 't1',
            timestamp: Date.now(),
          } as StreamChunk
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

    releaseOld()
    await Promise.allSettled([first, reloading])

    const assistantText = client
      .getMessages()
      .filter((message) => message.role === 'assistant')
      .map((message) =>
        message.parts
          .filter((part) => part.type === 'text')
          .map((part) => ('content' in part ? String(part.content) : ''))
          .join(''),
      )
      .join('')
    expect(assistantText).toBe('new')
  })
})
