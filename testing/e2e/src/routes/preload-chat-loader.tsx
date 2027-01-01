import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { PRELOAD_THREAD_ID, getPreloadedChat } from './api.preload-chat-loader'

/**
 * A server-authoritative chat (`persistence: true`) with messages from the
 * route loader, like `docs/persistence/load-chat-in-loader.md`. The server
 * render shows the messages. The client then sends its usual hydrate GET.
 */
const connection = fetchServerSentEvents('/api/preload-chat-loader')

export const Route = createFileRoute('/preload-chat-loader')({
  loader: () => getPreloadedChat({ data: PRELOAD_THREAD_ID }),
  component: PreloadChatLoaderPage,
})

function PreloadChatLoaderPage() {
  const preloaded = Route.useLoaderData()
  // `true` only after React hydrates the server HTML on the client.
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])
  const { messages, isHydrating } = useChat({
    threadId: PRELOAD_THREAD_ID,
    connection,
    persistence: true,
    initialMessages: preloaded.messages,
  })
  return (
    <div
      data-testid="preload-chat-loader-page"
      data-hydrated={String(hydrated)}
      style={{ padding: 16 }}
    >
      <div data-testid="is-hydrating">{String(isHydrating)}</div>
      <div data-testid="message-list">
        {messages.map((message) => (
          <div key={message.id} data-testid={`message-${message.role}`}>
            {message.parts.map((part, index) =>
              part.type === 'text' ? (
                <span key={index} data-testid="text-part">
                  {part.content}
                </span>
              ) : null,
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
