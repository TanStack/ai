import { describe, expect, it, vi } from 'vitest'
import { EventType } from '@tanstack/ai/client'
import { ChatClient } from '../src/chat-client'
import { stream } from '../src/connection-adapters'
import type { ChatPersistedState, UIMessage } from '../src/types'

const threadId = 'structured-cancel'
const raw = JSON.stringify({ story: '0123456789'.repeat(60) })

function rawOf(messages: ReadonlyArray<UIMessage> = []) {
  return messages
    .flatMap((message) => message.parts)
    .find((part) => part.type === 'structured-output')?.raw
}

/** A client whose run sent all of `raw` and then waits for the model. */
async function startRun() {
  let shown: Array<UIMessage> = []
  let stored: ChatPersistedState | undefined
  let received = ''
  const client = new ChatClient({
    threadId,
    onMessagesChange: (messages) => {
      shown = messages
    },
    persistence: {
      getItem: () => undefined,
      setItem: (_key, value) => {
        stored = value
      },
      removeItem: () => {},
    },
    onChunk: (chunk) => {
      if (chunk.type === EventType.TEXT_MESSAGE_CONTENT) received += chunk.delta
    },
    connection: stream(async function* (_messages, _data, signal) {
      const timestamp = Date.now()
      const messageId = 'answer'
      yield { type: EventType.RUN_STARTED, runId: 'run', threadId, timestamp }
      yield {
        type: EventType.CUSTOM,
        name: 'structured-output.start',
        value: { messageId },
        timestamp,
      }
      yield {
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: 'assistant',
        timestamp,
      }
      for (let i = 0; i < raw.length; i += 4) {
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: raw.slice(i, i + 4),
          timestamp,
        }
      }
      await new Promise((resolve) => signal?.addEventListener('abort', resolve))
    }),
  })
  void client.sendMessage('Write a story')
  await vi.waitFor(() => expect(received).toBe(raw))
  return {
    client,
    shown: () => rawOf(shown),
    stored: () => rawOf(stored?.messages),
  }
}

describe('ChatClient: cancel during a streamed structured output', () => {
  it('stop() reports and stores every received delta', async () => {
    const run = await startRun()

    run.client.stop()

    expect(run.shown()).toBe(raw)
    expect(run.stored()).toBe(raw)
  })

  it('dispose() stores every received delta', async () => {
    const run = await startRun()

    run.client.dispose()

    expect(run.stored()).toBe(raw)
  })
})
