import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  SmoothStrategy,
  fetchServerSentEvents,
  useChat,
} from '@tanstack/ai-react'

/**
 * Harness page for `SmoothStrategy`. The reply is text, a tool call, and more
 * text. `screens` lists the reply after each change on screen.
 */
export const Route = createFileRoute('/smooth-text')({
  component: SmoothTextPage,
  validateSearch: (search: Record<string, unknown>) => ({
    testId: typeof search.testId === 'string' ? search.testId : undefined,
  }),
})

const streamProcessor = {
  chunkStrategy: new SmoothStrategy({ delayMs: 100 }),
}

function SmoothTextPage() {
  const { testId } = Route.useSearch()
  const [screens, setScreens] = useState<Array<string>>([])
  const { messages, sendMessage, status } = useChat({
    threadId: 'smooth-text',
    connection: fetchServerSentEvents('/api/chat'),
    forwardedProps: { provider: 'openai', feature: 'text-tool-text', testId },
    streamProcessor,
  })

  const reply = messages
    .filter((message) => message.role === 'assistant')
    .flatMap((message) =>
      message.parts.map((part) =>
        part.type === 'text' ? part.content : `<${part.type}>`,
      ),
    )
    .join('\n')
  useEffect(() => {
    setScreens((previous) => [...previous, reply])
  }, [reply])

  return (
    <div>
      <button
        data-testid="send"
        // The first effect fills `screens`, so this is off until hydration.
        disabled={screens.length === 0}
        onClick={() =>
          void sendMessage('[text-tool-text] check what guitars we have')
        }
      >
        Send
      </button>
      <div data-testid="status">{status}</div>
      <pre data-testid="reply">{reply}</pre>
      <pre data-testid="screens">{JSON.stringify(screens)}</pre>
    </div>
  )
}
