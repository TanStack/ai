import { useEffect, useMemo, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { EventType } from '@tanstack/ai'
import { useChat } from '@tanstack/ai-react'
import type { StreamChunk } from '@tanstack/ai'
import type { ConnectConnectionAdapter } from '@tanstack/ai-react'

export const Route = createFileRoute('/chat-client-reload-late-chunks')({
  component: ChatClientReloadLateChunksPage,
})

const threadId = 'reload-late-chunks'

// The first run streams `old`, then waits for the page to release one more
// delta. That delta arrives after `reload()` removed the old answer. The new
// run reuses the old message id. It streams `new`, then waits for the page to
// release the rest, so the old delta can arrive between two new chunks.
function createGatedConnection(onOldRunDrained: () => void) {
  let calls = 0
  let releaseOld!: () => void
  const oldRunGate = new Promise<void>((resolve) => {
    releaseOld = resolve
  })
  let releaseRest!: () => void
  const restGate = new Promise<void>((resolve) => {
    releaseRest = resolve
  })
  const connection: ConnectConnectionAdapter = {
    async *connect() {
      calls++
      const timestamp = Date.now()
      if (calls === 1) {
        try {
          yield {
            type: EventType.RUN_STARTED,
            runId: 'old-run',
            threadId,
            timestamp,
          } satisfies StreamChunk
          yield {
            type: EventType.TEXT_MESSAGE_START,
            messageId: 'old-answer',
            role: 'assistant',
            timestamp,
          } satisfies StreamChunk
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'old-answer',
            delta: 'old',
            timestamp,
          } satisfies StreamChunk
          await oldRunGate
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'old-answer',
            delta: '-late',
            timestamp,
          } satisfies StreamChunk
        } finally {
          onOldRunDrained()
        }
        return
      }
      yield {
        type: EventType.RUN_STARTED,
        runId: 'new-run',
        threadId,
        timestamp,
      } satisfies StreamChunk
      yield {
        type: EventType.TEXT_MESSAGE_START,
        messageId: 'old-answer',
        role: 'assistant',
        timestamp,
      } satisfies StreamChunk
      yield {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'old-answer',
        delta: 'new',
        timestamp,
      } satisfies StreamChunk
      await restGate
      yield {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'old-answer',
        delta: '-more',
        timestamp,
      } satisfies StreamChunk
      yield {
        type: EventType.TEXT_MESSAGE_END,
        messageId: 'old-answer',
        timestamp,
      } satisfies StreamChunk
      yield {
        type: EventType.RUN_FINISHED,
        runId: 'new-run',
        threadId,
        finishReason: 'stop',
        timestamp,
      } satisfies StreamChunk
    },
  }
  return { connection, releaseOld, releaseRest }
}

function ChatClientReloadLateChunksPage() {
  const [oldRunDrained, setOldRunDrained] = useState(false)
  const { connection, releaseOld, releaseRest } = useMemo(
    () => createGatedConnection(() => setOldRunDrained(true)),
    [],
  )
  const [hydrated, setHydrated] = useState(false)
  const { messages, sendMessage, reload, stop } = useChat({
    threadId,
    connection,
  })

  useEffect(() => {
    setHydrated(true)
  }, [])

  return (
    <main className="p-6">
      <button
        type="button"
        disabled={!hydrated}
        onClick={() => void sendMessage('Ask')}
      >
        Send
      </button>
      <button type="button" onClick={stop}>
        Stop
      </button>
      <button type="button" onClick={() => void reload()}>
        Reload
      </button>
      <button type="button" onClick={releaseOld}>
        Release old chunk
      </button>
      <button type="button" onClick={releaseRest}>
        Release rest of new answer
      </button>
      <output data-testid="old-run-drained">{String(oldRunDrained)}</output>
      <ul data-testid="transcript">
        {messages.map((message) => (
          <li key={message.id} data-role={message.role}>
            {message.parts
              .flatMap((part) => (part.type === 'text' ? [part.content] : []))
              .join('')}
          </li>
        ))}
      </ul>
    </main>
  )
}
