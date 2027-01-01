import { createSignal } from 'solid-js'
import { useChat } from '@tanstack/ai-solid2'
import type { UIMessage } from '@tanstack/ai-solid2'
import { createChatUI } from '@tanstack/ai-solid2/ui'

const UI = createChatUI(
  {},
  {
    components: {
      layout: (props) => <props.Messages />,
      message: (props) => <props.Parts />,
    },
    activitiesComponents: {
      'sandbox.status': (props) => (
        <output data-testid="sandbox-status">
          {props.part.content.status}
        </output>
      ),
    },
    partsComponents: {
      activity: (props) => (
        <output data-testid="other-activity">{props.part.activityType}</output>
      ),
      text: (props) => {
        const [draft, setDraft] = createSignal('')
        return (
          <div>
            <input
              aria-label="Part draft"
              value={draft()}
              onInput={(event) => setDraft(event.currentTarget.value)}
            />
            <span data-testid="part-content">{props.part.content}</span>
          </div>
        )
      },
    },
  },
)

export function PartState(props: { threadId: string }) {
  const activity = (status: string) => ({
    id: 'sandbox',
    role: 'activity' as const,
    parts: [
      {
        type: 'activity' as const,
        activityType: 'sandbox.status',
        content: { status, provider: 'e2b' },
      },
      {
        type: 'activity' as const,
        activityType: 'deploy.progress',
        content: { step: 1 },
      },
    ],
  })
  const chat = useChat({
    get threadId() {
      return props.threadId
    },
    connection: { async *connect() {} },
    get initialMessages(): Array<UIMessage> {
      return [
        activity('starting'),
        {
          id: 'streaming-part',
          role: 'assistant',
          parts: [{ type: 'text', content: props.threadId }],
        },
      ]
    },
  })
  const finish = () =>
    chat.setMessages([
      activity('ready'),
      {
        id: 'streaming-part',
        role: 'assistant',
        parts: [{ type: 'text', content: 'partial complete' }],
      },
    ])
  return (
    <section aria-label="Part state fixture">
      <UI.Chat chat={chat} />
      <button type="button" onClick={finish}>
        Update part
      </button>
    </section>
  )
}
