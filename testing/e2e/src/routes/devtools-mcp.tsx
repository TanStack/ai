import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { DevtoolsHarness } from '@/components/DevtoolsHarness'
import { parseDevtoolsRouteSearch } from '@/lib/devtools-test'

export const Route = createFileRoute('/devtools-mcp')({
  component: DevtoolsMcpRoute,
  validateSearch: parseDevtoolsRouteSearch,
})

/** Two chats with a broken MCP server: the first skips it, the second stops. */
function DevtoolsMcpRoute() {
  return (
    <DevtoolsHarness>
      <McpChat name="Lenient Shop" skipFailed={true} />
      <McpChat name="Strict Shop" skipFailed={false} />
    </DevtoolsHarness>
  )
}

function McpChat({ name, skipFailed }: { name: string; skipFailed: boolean }) {
  const { testId, aimockPort } = Route.useSearch()
  const chat = useChat({
    threadId: `devtools-mcp:${name}`,
    connection: fetchServerSentEvents('/api/devtools-mcp'),
    forwardedProps: { testId, aimockPort, skipFailed },
    devtools: { name },
  })

  return (
    <section aria-label={name} className="mb-4 border-b border-gray-800 pb-4">
      <button
        type="button"
        className="rounded bg-orange-500 px-3 py-1.5 text-sm font-medium text-white"
        onClick={() =>
          void chat.sendMessage('[mcp] how much is the strat guitar')
        }
      >
        Ask {name}
      </button>
      <button
        type="button"
        className="ml-2 rounded border border-gray-600 px-3 py-1.5 text-sm"
        onClick={() =>
          void chat.sendMessage('[chat] recommend a guitar', {
            body: { noMcp: true },
          })
        }
      >
        Ask without MCP
      </button>
      <p>
        {chat.messages
          .flatMap((message) => message.parts)
          .map((part) => (part.type === 'text' ? `${part.content} ` : ''))}
        {chat.error?.message}
      </p>
    </section>
  )
}
