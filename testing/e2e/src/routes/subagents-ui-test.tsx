import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents } from '@tanstack/ai-react'
import { createChatHook } from '@tanstack/ai-react/ui'
import type { SubagentPartsProps, SubagentProps } from '@tanstack/ai-react/ui'
import { parseAimockPort } from '@/lib/devtools-test'
import { SUBAGENT_PROMPTS, lookupFacts } from '@/lib/subagents-test'

/**
 * The chat UI kit on the `route` scenario. The root registers `thinking`,
 * `text`, and a `lookupFacts` tool widget. The researcher card overrides
 * `thinking` only, so its tool call and text still use the root widgets.
 */
const chatOptions = {
  connection: fetchServerSentEvents('/api/subagents-test'),
  subagents: [{ name: 'researcher', tools: [lookupFacts] }] as const,
}

const researcherParts: SubagentPartsProps<
  typeof chatOptions,
  'researcher'
>['partsComponents'] = {
  thinking: ({ part }) => <p data-testid="card-thinking">{part.content}</p>,
}

function Researcher({
  Parts,
}: SubagentProps<typeof chatOptions, 'researcher'>) {
  return (
    <section data-testid="card-researcher">
      <Parts partsComponents={researcherParts} />
    </section>
  )
}

// A saved thread. `oldResearcher` is a renamed agent with no component.
const savedThread = [
  {
    id: 'saved-1',
    role: 'assistant' as const,
    parts: [
      {
        type: 'subagent' as const,
        subagent: {
          id: 'saved-old',
          name: 'oldResearcher',
          status: 'finished' as const,
          messages: [
            {
              id: 'saved-old-1',
              role: 'assistant' as const,
              parts: [{ type: 'text' as const, content: 'Old notes.' }],
            },
          ],
        },
      },
      {
        type: 'subagent' as const,
        subagent: {
          id: 'saved-new',
          name: 'researcher' as const,
          status: 'finished' as const,
          messages: [
            {
              id: 'saved-new-1',
              role: 'assistant' as const,
              parts: [
                { type: 'text' as const, content: 'Squids have three hearts.' },
              ],
            },
          ],
        },
      },
      { type: 'text' as const, content: 'Research is done.' },
    ],
  },
]

const { useAppChat } = createChatHook({
  options: chatOptions,
  components: {
    layout: function Layout({ Messages, Subagents }) {
      const { saved } = Route.useSearch()
      return (
        <>
          <Messages />
          {saved ? (
            <div data-testid="subagent-list">
              <Subagents />
            </div>
          ) : null}
        </>
      )
    },
    message: ({ Parts }) => (
      <div>
        <Parts />
      </div>
    ),
  },
  partsComponents: {
    text: ({ part }) => <p data-testid="root-text">{part.content}</p>,
    thinking: ({ part }) => <p data-testid="root-thinking">{part.content}</p>,
    fallback: () => null,
  },
  toolsComponents: {
    lookupFacts: ({ part }) => (
      <p data-testid="root-tool">
        {part.name}:{part.state}
      </p>
    ),
  },
  subagentsComponents: { researcher: Researcher },
})

function SubagentsUITestPage() {
  const { testId, aimockPort, saved } = Route.useSearch()
  const chat = useAppChat({
    threadId: `subagents-ui-${testId ?? 'manual'}`,
    forwardedProps: { scenario: 'route', testId, aimockPort },
    ...(saved ? { initialMessages: savedThread } : {}),
  })
  return (
    <div data-testid="subagents-ui-page">
      <button
        data-testid="run"
        onClick={() => void chat.sendMessage(SUBAGENT_PROMPTS.route)}
      >
        Run
      </button>
      <div data-testid="message-count">{chat.messages.length}</div>
      <chat.AppChat />
    </div>
  )
}

export const Route = createFileRoute('/subagents-ui-test')({
  component: SubagentsUITestPage,
  validateSearch: (search: Record<string, unknown>) => ({
    testId: typeof search.testId === 'string' ? search.testId : undefined,
    aimockPort: parseAimockPort(search.aimockPort),
    saved: search.saved === true || search.saved === 'true',
  }),
})
