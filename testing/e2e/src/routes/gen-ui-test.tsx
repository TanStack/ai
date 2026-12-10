import { useMemo, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat, useGenUi } from '@tanstack/ai-react'
import { createGenUiAdapter, parseGenUiMode } from '@/lib/gen-ui-adapters'
import { parseAimockPort } from '@/lib/devtools-test'

export const Route = createFileRoute('/gen-ui-test')({
  component: GenUiTestPage,
  validateSearch: (search: Record<string, unknown>) => ({
    mode: parseGenUiMode(search.mode),
    testId: typeof search.testId === 'string' ? search.testId : 'gen-ui',
    aimockPort: parseAimockPort(search.aimockPort),
  }),
})

function GenUiTestPage() {
  const { mode, testId, aimockPort } = Route.useSearch()
  const [input, setInput] = useState('')

  const adapter = useMemo(() => createGenUiAdapter(mode), [mode])
  const apiUrl = useMemo(() => {
    const qs = new URLSearchParams({ mode, testId })
    if (aimockPort) qs.set('aimockPort', String(aimockPort))
    return `/api/gen-ui-test?${qs.toString()}`
  }, [aimockPort, mode, testId])

  const { messages, sendMessage, isLoading, error } = useChat({
    threadId: `gen-ui-${mode}-${testId}`,
    connection: fetchServerSentEvents(apiUrl),
  })

  const surfaces = useGenUi({ adapter, messages })

  const handleSubmit = () => {
    const text = input.trim()
    if (!text) return
    setInput('')
    void sendMessage(text)
  }

  return (
    <div data-testid="gen-ui-test-page" style={{ padding: 16 }}>
      <div data-testid="gen-ui-mode">{mode}</div>
      <div data-testid="gen-ui-surfaces">
        {surfaces.map((surface, index) => (
          <pre
            key={index}
            data-testid="gen-ui-surface"
            data-surface-id={String(
              (surface as { surfaceId?: string }).surfaceId ?? index,
            )}
          >
            {JSON.stringify(surface)}
          </pre>
        ))}
      </div>

      <div data-testid="message-list">
        {messages.map((message) => {
          if (message.role === 'activity') {
            const part = message.parts[0]
            const activity = part && part.type === 'activity' ? part : undefined
            return (
              <div
                key={message.id}
                data-testid="activity-message"
                data-activity-id={message.id}
                data-activity-type={activity?.activityType ?? ''}
              >
                {activity ? JSON.stringify(activity.content) : ''}
              </div>
            )
          }
          return (
            <div
              key={message.id}
              data-testid={
                message.role === 'user' ? 'user-message' : 'assistant-message'
              }
            >
              {message.parts.map((part, index) =>
                part.type === 'text' ? (
                  <span key={`${message.id}-${index}`}>{part.content}</span>
                ) : null,
              )}
            </div>
          )
        })}
      </div>

      {error && <div data-testid="chat-error">{error.message}</div>}
      {isLoading && <div data-testid="loading-indicator">Generating...</div>}

      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <input
          data-testid="chat-input"
          type="text"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Type a message..."
        />
        <button
          data-testid="send-button"
          type="button"
          onClick={handleSubmit}
          disabled={isLoading || !input.trim()}
        >
          Send
        </button>
      </div>
    </div>
  )
}
