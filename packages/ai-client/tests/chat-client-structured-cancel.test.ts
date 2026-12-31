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

/** A client whose run sends all of `raw` and then waits for the model. */
function startRun({
  otherIds = [],
  onRaw,
  trackResume = false,
}: {
  /** Answers that start before `raw` and get no text. */
  otherIds?: Array<string>
  onRaw?: (length: number, client: ChatClient) => void
  /** Give the connection `joinRun`, so RUN_STARTED stores a resume pointer. */
  trackResume?: boolean
} = {}) {
  let shown: Array<UIMessage> = []
  let stored: ChatPersistedState | undefined
  let received = ''
  const client: ChatClient = new ChatClient({
    threadId,
    onMessagesChange: (messages) => {
      shown = messages
      onRaw?.(rawOf(messages)?.length ?? 0, client)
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
    connection: stream(
      async function* (_messages, _data, signal) {
        const timestamp = Date.now()
        const answerId = 'answer'
        yield { type: EventType.RUN_STARTED, runId: 'run', threadId, timestamp }
        for (const messageId of [answerId, ...otherIds]) {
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
        }
        for (let i = 0; i < raw.length; i += 4) {
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: answerId,
            delta: raw.slice(i, i + 4),
            timestamp,
          }
        }
        await new Promise((resolve) =>
          signal?.addEventListener('abort', resolve),
        )
      },
      trackResume
        ? {
            async *joinRun() {
              // Present so RUN_STARTED stores a resume pointer.
            },
          }
        : undefined,
    ),
  })
  const sent = client.sendMessage('Write a story')
  return {
    client,
    sent,
    receivedAll: () => vi.waitFor(() => expect(received).toBe(raw)),
    shown: () => rawOf(shown),
    stored: () => rawOf(stored?.messages),
    resume: () => stored?.resume,
  }
}

describe('ChatClient: cancel during a streamed structured output', () => {
  it('stop() reports and stores every received delta', async () => {
    const run = startRun()
    await run.receivedAll()

    run.client.stop()

    expect(run.shown()).toBe(raw)
    expect(run.stored()).toBe(raw)
  })

  it('dispose() stores every received delta', async () => {
    const run = startRun()
    await run.receivedAll()

    run.client.dispose()

    expect(run.stored()).toBe(raw)
  })

  it('stop() reports an answer that is not the last message', async () => {
    const run = startRun({ otherIds: ['other'] })
    await run.receivedAll()

    run.client.stop()

    expect(run.shown()).toBe(raw)
    expect(run.stored()).toBe(raw)
  })

  it('stop() ends the run when onMessagesChange throws', async () => {
    let stopping = false
    const run = startRun({
      trackResume: true,
      onRaw: () => {
        if (stopping) throw new Error('from the app')
      },
    })
    await run.receivedAll()
    expect(run.resume()?.resumeState.runId).toEqual(expect.any(String))

    stopping = true
    expect(() => run.client.stop()).toThrow('from the app')

    expect(run.client.getIsLoading()).toBe(false)
    expect(run.client.getStatus()).toBe('ready')
    expect(run.client.getResumeState()).toBeNull()
    expect(run.resume()).toBeUndefined()
  })

  it('stop() can be called from onMessagesChange', async () => {
    let stops = 0
    const run = startRun({
      onRaw: (length, client) => {
        if (length < 400 || !client.getIsLoading()) return
        stops++
        client.stop()
      },
    })

    await run.sent

    expect(stops).toBe(1)
    expect(run.client.getError()).toBeUndefined()
    expect(run.client.getStatus()).toBe('ready')
    const shown = run.shown()
    expect(shown && raw.startsWith(shown)).toBe(true)
    expect(shown?.length).toBeGreaterThanOrEqual(400)
    expect(run.stored()).toBe(shown)
  })
})
