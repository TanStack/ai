import { ChatClient } from '@tanstack/ai-client'
import { expect, test } from '@playwright/test'
import { EventType } from '@tanstack/ai'
import type { StreamChunk } from '@tanstack/ai'
import type { ChatPersistedState, UIMessage } from '@tanstack/ai-client'

const threadId = 'structured-output-stop'
const raw = JSON.stringify({ story: '0123456789'.repeat(60) })

function rawOf(messages: ReadonlyArray<UIMessage> = []) {
  return messages
    .flatMap((message) => message.parts)
    .find((part) => part.type === 'structured-output')?.raw
}

// The in-memory connection sends all of `raw` and then waits, like a slow
// model. No LLM call is made.
test('stop() keeps every received structured output delta', async () => {
  let shown: Array<UIMessage> = []
  let stored: ChatPersistedState | undefined
  let received = ''
  const client = new ChatClient({
    threadId,
    onMessagesChange: (messages) => {
      shown = messages
    },
    onChunk: (chunk) => {
      if (chunk.type === EventType.TEXT_MESSAGE_CONTENT) received += chunk.delta
    },
    persistence: {
      getItem: () => undefined,
      setItem: (_key, value) => {
        stored = value
      },
      removeItem: () => {},
    },
    connection: {
      async *connect(_messages, _data, signal): AsyncIterable<StreamChunk> {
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
        await new Promise((resolve) =>
          signal?.addEventListener('abort', resolve),
        )
      },
    },
  })

  try {
    const sent = client.sendMessage('Write a story')
    await expect.poll(() => received).toBe(raw)
    client.stop()
    await sent

    expect(rawOf(shown)).toBe(raw)
    expect(rawOf(stored?.messages)).toBe(raw)
  } finally {
    client.dispose()
  }
})
