import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createChatUI } from '../../src/chat-ui/create-ui'
import { createChatHook } from '../../src/chat-ui/create-chat-hook'
import { createChatHookContexts } from '../../src/chat-ui/create-ui-contexts'
import type {
  ChatUIFactoryConfig,
  ChatUIHost,
  SubagentProps,
} from '../../src/chat-ui/create-ui'
import {
  chatOptions,
  createChatResult,
  genericInterrupt,
  messageWithToolResults,
  orphanResultMessage,
  purchaseApprovalInterrupt,
  purchaseApprovalMessage,
  unboundInterrupt,
  unknownToolMessage,
} from '../../../ai-client/tests/ui-fixtures'
import type { ToolCallState, UIMessage } from '@tanstack/ai-client'

function activityMessage(
  activityType: string,
  content: Record<string, unknown>,
): UIMessage {
  return {
    id: `activity-${activityType}`,
    role: 'activity',
    parts: [{ type: 'activity', activityType, content }],
  }
}

function host(
  init?: Parameters<typeof createChatResult>[0],
): ChatUIHost<typeof chatOptions> {
  return createChatResult(init ?? {}) as unknown as ChatUIHost<
    typeof chatOptions
  >
}

const baseConfig: ChatUIFactoryConfig<typeof chatOptions> = {
  components: {
    layout: ({ Messages, Interrupts }) => (
      <>
        <Messages />
        <Interrupts />
      </>
    ),
    message: ({ Parts }) => (
      <article>
        <Parts />
      </article>
    ),
  },
  partsComponents: { fallback: ({ part }) => <span>{part.type}</span> },
  toolsComponents: {
    getWeather: ({ part }) => <strong>{part.input?.city}</strong>,
    purchaseItem: () => null,
  },
  interruptsComponents: {
    generic: {
      choosePlan: () => null,
      fallback: ({ interrupt }) => <i>{interrupt.reason}</i>,
    },
  },
}

type Config = ChatUIFactoryConfig<typeof chatOptions>

// The helper keeps `layout` / `message` / `input` flat for brevity and
// assembles them into `components`; the shape under test is what reaches
// `createChatUI`.
function makeUI(patch?: {
  context?: Config['context']
  layout?: Config['components']['layout']
  message?: Config['components']['message']
  input?: Config['components']['input']
  queue?: Config['components']['queue']
  partsComponents?: Config['partsComponents']
  subagentsComponents?: Config['subagentsComponents']
  activitiesComponents?: Config['activitiesComponents']
  toolsComponents?: Config['toolsComponents']
  interruptsComponents?: {
    tools?: Config['interruptsComponents']['tools']
    generic?: Partial<Config['interruptsComponents']['generic']>
  }
}) {
  return createChatUI(chatOptions, {
    ...(patch?.context ? { context: patch.context } : {}),
    components: {
      ...baseConfig.components,
      ...(patch?.layout ? { layout: patch.layout } : {}),
      ...(patch?.message ? { message: patch.message } : {}),
      ...(patch?.input ? { input: patch.input } : {}),
      ...(patch?.queue ? { queue: patch.queue } : {}),
    },
    partsComponents: {
      ...baseConfig.partsComponents,
      ...patch?.partsComponents,
    },
    toolsComponents: {
      ...baseConfig.toolsComponents,
      ...patch?.toolsComponents,
    },
    interruptsComponents: {
      tools: {
        ...baseConfig.interruptsComponents.tools,
        ...patch?.interruptsComponents?.tools,
      },
      generic: {
        ...baseConfig.interruptsComponents.generic,
        ...patch?.interruptsComponents?.generic,
      },
    },
    ...(patch?.subagentsComponents
      ? { subagentsComponents: patch.subagentsComponents }
      : {}),
    ...(patch?.activitiesComponents
      ? { activitiesComponents: patch.activitiesComponents }
      : {}),
  })
}

describe('createChatHook', () => {
  it('mixes AppChat onto the instance from options and chatComponents', () => {
    const { useAppChat, useChatContext } = createChatHook({
      options: chatOptions,
      ...baseConfig,
    })
    expect(typeof useAppChat).toBe('function')
    expect(typeof useChatContext).toBe('function')

    function Screen() {
      const chat = useAppChat({
        threadId: 'thread-1',
        initialMessages: [messageWithToolResults] as Array<
          ChatUIHost<typeof chatOptions>['messages'][number]
        >,
      })
      return <chat.AppChat />
    }

    const markup = renderToStaticMarkup(<Screen />)
    expect(markup).toContain('<strong>Paris</strong>')
  })
})

describe('createChatUI', () => {
  it('renders automatic and manual trees', () => {
    const UI = makeUI()
    const chat = host({ messages: [messageWithToolResults] })
    const automatic = renderToStaticMarkup(<UI.Chat chat={chat} />)
    expect(automatic).toContain('<strong>Paris</strong>')

    const manual = renderToStaticMarkup(
      <UI.Provider chat={chat}>
        <UI.Messages>
          {(messages) => <span>{messages.length}</span>}
        </UI.Messages>
      </UI.Provider>,
    )
    expect(manual).toContain('<span>1</span>')
  })

  it('warns once for a missing runtime key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const UI = makeUI()
    const chat = host({ messages: [unknownToolMessage] })
    renderToStaticMarkup(<UI.Chat chat={chat} />)
    renderToStaticMarkup(<UI.Chat chat={chat} />)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('renders a tool call with no entry with partsComponents.toolCall', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const UI = makeUI({
      partsComponents: {
        toolCall: ({ part, result }) => (
          <code>
            {`${part.name}: ${result ? String(result.content) : 'running'}`}
          </code>
        ),
      },
    })
    const finished: UIMessage = {
      id: 'message-finished',
      role: 'assistant',
      parts: [
        {
          type: 'tool-call',
          id: 'call-finished',
          name: 'lookupStock',
          arguments: '{}',
          state: 'complete',
        },
        {
          type: 'tool-result',
          toolCallId: 'call-finished',
          content: 'three left',
          state: 'complete',
        },
      ],
    }
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          messages: [messageWithToolResults, unknownToolMessage, finished],
        })}
      />,
    )
    expect(markup).toContain('<code>notConfigured: running</code>')
    expect(markup).toContain('<code>lookupStock: three left</code>')
    // The bound component from `children` gets the result too.
    const bound = renderToStaticMarkup(
      <UI.Provider chat={host({ messages: [finished] })}>
        <UI.Messages>
          {(messages) =>
            messages.map((message) => (
              <UI.Message key={message.id} message={message}>
                {(parts) =>
                  parts.map((part, index) => (
                    <UI.Part key={index} part={part}>
                      {(p) => (p.toolCall ? <p.toolCall /> : null)}
                    </UI.Part>
                  ))
                }
              </UI.Message>
            ))
          }
        </UI.Messages>
      </UI.Provider>,
    )
    expect(bound).toContain('<code>lookupStock: three left</code>')
    // A registered tool keeps its own component.
    expect(markup).toContain('<strong>Paris</strong>')
    expect(markup).not.toContain('<code>getWeather')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it.each(['constructor', 'toString', '__proto__'])(
    'renders an unregistered tool named %s with partsComponents.toolCall',
    (name) => {
      const UI = makeUI({
        partsComponents: { toolCall: ({ part }) => <code>{part.name}</code> },
      })
      const message: UIMessage = {
        id: 'message-inherited',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'call-inherited',
            name,
            arguments: '{}',
            state: 'complete',
          },
        ],
      }
      const markup = renderToStaticMarkup(
        <UI.Chat chat={host({ messages: [message] })} />,
      )
      expect(markup).toContain(`<code>${name}</code>`)
    },
  )

  it('uses a toolsComponents Proxy that answers for every tool name', () => {
    const UI = createChatUI(chatOptions, {
      ...baseConfig,
      partsComponents: {
        ...baseConfig.partsComponents,
        toolCall: () => <code>fallback</code>,
      },
      toolsComponents: new Proxy(baseConfig.toolsComponents, {
        get: () => () => <em>proxy</em>,
      }),
    })
    const names = ['notConfigured', 'constructor', 'toString', '__proto__']
    const message: UIMessage = {
      id: 'message-proxy',
      role: 'assistant',
      parts: names.map((name) => ({
        type: 'tool-call',
        id: `call-${name}`,
        name,
        arguments: '{}',
        state: 'complete',
      })),
    }
    const markup = renderToStaticMarkup(
      <UI.Chat chat={host({ messages: [message] })} />,
    )
    expect(markup.split('<em>proxy</em>')).toHaveLength(names.length + 1)
    expect(markup).not.toContain('<code>fallback</code>')
  })

  it('renders nested subagent text through Parts', () => {
    const handle = {
      id: 'sub-1',
      name: 'researcher',
      status: 'running' as const,
      messages: [
        {
          id: 'child-1',
          role: 'assistant' as const,
          parts: [{ type: 'text' as const, content: 'Notes from the child' }],
        },
      ],
    }
    const UI = makeUI({
      partsComponents: {
        text: ({ part }) => <p>{part.content}</p>,
      },
      subagentsComponents: {
        researcher: ({
          subagent,
          Parts,
        }: SubagentProps<typeof chatOptions>) => (
          <section>
            <strong>{subagent.name}</strong>
            <Parts />
          </section>
        ),
      },
    })
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          messages: [
            {
              id: 'parent-1',
              role: 'assistant',
              parts: [{ type: 'subagent', subagent: handle }],
            },
          ],
        })}
      />,
    )
    expect(markup).toContain('researcher')
    expect(markup).toContain('Notes from the child')
  })

  it('lets a card override part and tool widgets for its subtree', () => {
    const thinking = { type: 'thinking' as const, content: 'plan' }
    const weather = {
      type: 'tool-call' as const,
      id: 'call-1',
      name: 'getWeather' as const,
      arguments: '{"city":"Rome"}',
      input: { city: 'Rome' },
      state: 'input-complete' as const,
    }
    const nested = {
      id: 'sub-2',
      name: 'writer',
      status: 'running' as const,
      messages: [
        { id: 'grandchild', role: 'assistant' as const, parts: [thinking] },
      ],
    }
    const handle = {
      id: 'sub-1',
      name: 'researcher',
      status: 'running' as const,
      messages: [
        {
          id: 'child-1',
          role: 'assistant' as const,
          parts: [
            thinking,
            weather,
            { type: 'text' as const, content: 'child text' },
            { type: 'subagent' as const, subagent: nested },
          ],
        },
      ],
    }
    const cardParts = {
      thinking: ({ part }: { part: { content: string } }) => (
        <em>card:{part.content}</em>
      ),
    }
    const cardTools = {
      getWeather: ({ part }: { part: { arguments: string } }) => (
        <b>card:{part.arguments}</b>
      ),
    }
    const UI = makeUI({
      partsComponents: {
        text: ({ part }) => <p>root:{part.content}</p>,
        thinking: ({ part }) => <i>root:{part.content}</i>,
      },
      subagentsComponents: {
        researcher: ({ Parts }: SubagentProps<typeof chatOptions>) => (
          <section>
            <Parts partsComponents={cardParts} toolsComponents={cardTools} />
          </section>
        ),
        writer: ({ Parts }: SubagentProps<typeof chatOptions>) => (
          <aside>
            <Parts />
          </aside>
        ),
      },
    })
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          messages: [
            {
              id: 'parent-1',
              role: 'assistant',
              parts: [
                thinking,
                weather,
                { type: 'subagent', subagent: handle },
              ],
            },
          ],
        })}
      />,
    )
    // The root message keeps the root widgets.
    expect(markup).toContain('<i>root:plan</i>')
    expect(markup).toContain('<strong>Rome</strong>')
    // The card uses its overrides, and the root for keys it does not set.
    expect(markup).toContain('<b>card:{&quot;city&quot;:&quot;Rome&quot;}</b>')
    expect(markup).toContain('<p>root:child text</p>')
    // A nested child inherits the card overrides.
    expect(markup).toContain('<aside><em>card:plan</em></aside>')
    expect(markup.match(/<em>card:plan<\/em>/g)).toHaveLength(2)
  })

  it('renders the live subagent list through Subagents', () => {
    const handle = {
      id: 'sub-1',
      name: 'writer',
      status: 'running' as const,
      messages: [],
    }
    const UI = makeUI({
      layout: ({ Subagents }) => <Subagents />,
      subagentsComponents: {
        writer: ({ subagent }: SubagentProps<typeof chatOptions>) => (
          <p>
            {subagent.name}:{subagent.status}
          </p>
        ),
      },
    })
    const markup = renderToStaticMarkup(
      <UI.Chat chat={host({ subagents: [handle] })} />,
    )
    expect(markup).toContain('writer:running')
  })

  it('warns once and skips a subagent card with no component', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const card = (id: string, name: string) => ({
      id,
      name,
      status: 'finished' as const,
      messages: [],
    })
    const UI = makeUI({
      partsComponents: { text: ({ part }) => <p>{part.content}</p> },
      subagentsComponents: {
        writer: ({ subagent }: SubagentProps<typeof chatOptions>) => (
          <section>{subagent.name}</section>
        ),
      },
    })
    const chat = host({
      messages: [
        {
          id: 'parent-1',
          role: 'assistant',
          parts: [
            { type: 'subagent', subagent: card('sub-1', 'researcher') },
            { type: 'subagent', subagent: card('sub-2', 'writer') },
            { type: 'text', content: 'Saved reply' },
          ],
        },
      ],
    })
    renderToStaticMarkup(<UI.Chat chat={chat} />)
    const markup = renderToStaticMarkup(<UI.Chat chat={chat} />)
    expect(markup).toBe(
      '<article><section>writer</section><p>Saved reply</p></article>',
    )
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '[tanstack-ai-ui] Missing subagentsComponents.researcher component',
    )
    warn.mockRestore()
  })

  it('warns once and skips a listed subagent with no component', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const handle = (id: string, name: string) => ({
      id,
      name,
      status: 'running' as const,
      messages: [],
    })
    const UI = makeUI({
      layout: ({ Subagents }) => <Subagents />,
      subagentsComponents: {
        writer: ({ subagent }: SubagentProps<typeof chatOptions>) => (
          <p>{subagent.name}</p>
        ),
      },
    })
    const chat = host({
      subagents: [handle('sub-1', 'researcher'), handle('sub-2', 'writer')],
    })
    renderToStaticMarkup(<UI.Chat chat={chat} />)
    const markup = renderToStaticMarkup(<UI.Chat chat={chat} />)
    expect(markup).toBe('<p>writer</p>')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '[tanstack-ai-ui] Missing subagentsComponents.researcher component',
    )
    warn.mockRestore()
  })

  it('renders the activitiesComponents entry for the activity type', () => {
    const UI = makeUI({
      partsComponents: { activity: () => <i>generic</i> },
      activitiesComponents: {
        'sandbox.status': ({ part }) => <b>{part.content.status}</b>,
      },
    })
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          messages: [
            activityMessage('sandbox.status', {
              status: 'starting',
              provider: 'e2b',
            }),
          ],
        })}
      />,
    )
    expect(markup).toContain('<b>starting</b>')
  })

  it('renders an activity type with no entry with partsComponents.activity', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const UI = makeUI({
      partsComponents: {
        activity: ({ part }) => <i>{part.activityType}</i>,
      },
      activitiesComponents: { 'sandbox.status': () => <b>status</b> },
    })
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          messages: [activityMessage('deploy.progress', { step: 1 })],
        })}
      />,
    )
    expect(markup).toContain('<i>deploy.progress</i>')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('keeps unmatched tool results and suppresses matched ones', () => {
    const UI = makeUI({
      partsComponents: {
        toolResult: ({ part }) =>
          part.type === 'tool-result' ? <em>{String(part.content)}</em> : null,
        fallback: () => null,
      },
      toolsComponents: {
        getWeather: () => <strong>weather</strong>,
        purchaseItem: () => null,
      },
    })

    const matched = renderToStaticMarkup(
      <UI.Chat chat={host({ messages: [messageWithToolResults] })} />,
    )
    expect(matched).toContain('<strong>weather</strong>')
    expect(matched).not.toContain('<em>')

    const unmatched = renderToStaticMarkup(
      <UI.Chat chat={host({ messages: [orphanResultMessage] })} />,
    )
    expect(unmatched).toContain('<em>standalone</em>')
  })

  it('puts list approvals in Interrupts when interrupts.tools has the tool', () => {
    const UI = makeUI({
      toolsComponents: {
        getWeather: () => null,
        purchaseItem: () => <div>tool</div>,
      },
      interruptsComponents: {
        tools: {
          purchaseItem: () => <b>list-approval</b>,
        },
        generic: { choosePlan: () => null, fallback: () => null },
      },
    })

    const listMarkup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          messages: [purchaseApprovalMessage],
          interrupts: [purchaseApprovalInterrupt],
        })}
      />,
    )
    expect(listMarkup).toContain('list-approval')
    expect(listMarkup).toContain('tool')
  })

  it('lets a tool render its approval from interrupt without a registered interrupt component', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const UI = makeUI({
      toolsComponents: {
        getWeather: () => null,
        purchaseItem: ({ interrupt }) =>
          interrupt ? <b>{interrupt.toolName}</b> : <span>tool</span>,
      },
      interruptsComponents: {
        generic: { choosePlan: () => null, fallback: () => <i>list</i> },
      },
    })
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          messages: [purchaseApprovalMessage],
          interrupts: [purchaseApprovalInterrupt],
        })}
      />,
    )
    expect(markup).toContain('<b>purchaseItem</b>')
    expect(markup).not.toContain('<i>list</i>')
    expect(
      warn.mock.calls.filter((call) =>
        String(call[0]).includes('[tanstack-ai-ui]'),
      ),
    ).toHaveLength(0)
    warn.mockRestore()
  })

  it('renders registered generic interrupts and sends the rest to fallback', () => {
    const UI = makeUI({
      layout: ({ Interrupts }) => <Interrupts />,
      interruptsComponents: {
        generic: {
          choosePlan: () => <span>plan</span>,
          fallback: () => <span>fallback</span>,
        },
      },
    })

    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          interrupts: [genericInterrupt, unboundInterrupt],
        })}
      />,
    )
    expect(markup).toContain('plan')
    expect(markup).toContain('fallback')
  })

  it('warns once when layout renders an Input that was never registered', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const UI = makeUI({
      layout: ({ Input }) => (
        <main>
          <Input />
        </main>
      ),
    })
    // Twice: the warning is once per kit, not once per render.
    renderToStaticMarkup(<UI.Chat chat={host({})} />)
    const markup = renderToStaticMarkup(<UI.Chat chat={host({})} />)
    expect(markup).toBe('<main></main>')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      'no `input` component is registered',
    )
    warn.mockRestore()
  })

  it('passes Input to layout when an input component is registered', () => {
    const UI = createChatUI(chatOptions, {
      ...baseConfig,
      components: {
        ...baseConfig.components,
        input: () => <textarea defaultValue="prompt" />,
        layout: ({ Input }) => (
          <main>
            <Input />
          </main>
        ),
      },
    })
    const markup = renderToStaticMarkup(<UI.Chat chat={host({})} />)
    expect(markup).toContain('prompt')
  })

  it('mixes Input onto the UI kit when one is registered', () => {
    const UI = makeUI({
      input: () => <textarea defaultValue="prompt" />,
    })
    const Input = UI.Input
    if (!Input) throw new Error('expected Input')
    const markup = renderToStaticMarkup(
      <UI.Provider chat={host({})}>
        <Input />
      </UI.Provider>,
    )
    expect(markup).toContain('prompt')
  })

  it('lets Message children pick a mixed part or tool widget', () => {
    const UI = makeUI({
      partsComponents: {
        fallback: () => <span>fallback</span>,
        text: ({ part }) =>
          part.type === 'text' ? <em>{part.content}</em> : null,
      },
    })
    const chat = host({ messages: [messageWithToolResults] })
    const markup = renderToStaticMarkup(
      <UI.Provider chat={chat}>
        <UI.Messages>
          {(messages) =>
            messages.map((message) => (
              <UI.Message key={message.id} message={message}>
                {(parts) =>
                  parts.map((part, index) => (
                    <UI.Part key={index} part={part}>
                      {(p) =>
                        part.key === 'toolCall' ? (
                          <p.getWeather />
                        ) : (
                          <p.Render />
                        )
                      }
                    </UI.Part>
                  ))
                }
              </UI.Message>
            ))
          }
        </UI.Messages>
      </UI.Provider>,
    )
    expect(markup).toContain('<strong>Paris</strong>')
  })

  it('lets Interrupt children pick a mixed interrupt widget', () => {
    const UI = makeUI({
      layout: ({ Interrupts }) => <Interrupts />,
      interruptsComponents: {
        generic: {
          choosePlan: () => <span>plan</span>,
          fallback: () => <span>fallback</span>,
        },
      },
    })
    const markup = renderToStaticMarkup(
      <UI.Provider
        chat={host({
          interrupts: [genericInterrupt],
        })}
      >
        <UI.Interrupts>
          {(interrupts) =>
            interrupts.map((interrupt) => (
              <UI.Interrupt key={interrupt.id} interrupt={interrupt}>
                {(item) => {
                  const ChoosePlan = item.choosePlan
                  return <ChoosePlan />
                }}
              </UI.Interrupt>
            ))
          }
        </UI.Interrupts>
      </UI.Provider>,
    )
    expect(markup).toContain('plan')
  })

  it('reads chat from nested provider context and throws outside a provider', () => {
    const UI = makeUI({
      layout: () => {
        const chat = UI.useChatContext()
        return <p>{chat.messages.length}</p>
      },
    })

    const inner = host({ messages: [messageWithToolResults] })
    const outer = host({ messages: [] })
    const markup = renderToStaticMarkup(
      <UI.Provider chat={outer}>
        <UI.Chat chat={inner} />
      </UI.Provider>,
    )
    expect(markup).toContain('<p>1</p>')

    function Broken() {
      UI.useChatContext()
      return null
    }
    expect(() => renderToStaticMarkup(<Broken />)).toThrow(/useChatContext/)
  })

  it('isolates nested chats when createChatHookContexts is passed in', () => {
    const innerContexts = createChatHookContexts()
    const Outer = makeUI({
      layout: () => {
        const chat = Outer.useChatContext()
        return <p data-outer="">{chat.messages.length}</p>
      },
    })
    const Inner = makeUI({
      context: {
        chatContext: innerContexts.chatContext,
        partContext: innerContexts.partContext,
        interruptContext: innerContexts.interruptContext,
      },
      layout: () => {
        const chat = Inner.useChatContext()
        return <p data-inner="">{chat.messages.length}</p>
      },
    })

    const markup = renderToStaticMarkup(
      <Outer.Provider chat={host({ messages: [] })}>
        <Inner.Chat chat={host({ messages: [messageWithToolResults] })} />
      </Outer.Provider>,
    )
    expect(markup).toContain('data-inner')
    expect(markup).toContain('<p data-inner="">1</p>')
  })

  it('renders a tool component for every ToolCallState', () => {
    const states: Array<ToolCallState> = [
      'awaiting-input',
      'input-streaming',
      'input-complete',
      'approval-requested',
      'approval-responded',
      'complete',
      'error',
    ]
    const UI = makeUI({
      toolsComponents: {
        getWeather: ({ part }) => <span>{part.state}</span>,
        purchaseItem: () => null,
      },
    })

    for (const state of states) {
      const markup = renderToStaticMarkup(
        <UI.Chat
          chat={host({
            messages: [
              {
                id: state,
                role: 'assistant',
                parts: [
                  {
                    type: 'tool-call',
                    id: `call-${state}`,
                    name: 'getWeather',
                    arguments: '{}',
                    state,
                  },
                ],
              },
            ],
          })}
        />,
      )
      expect(markup).toContain(`<span>${state}</span>`)
    }
  })

  it('renders each queued item and binds cancelQueued', () => {
    const cancelled: Array<string> = []
    const UI = makeUI({
      layout: ({ Queue }) => <Queue />,
      queue: ({ item }) => {
        item.cancelQueued()
        return <em>{typeof item.content === 'string' ? item.content : ''}</em>
      },
    })
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          queue: [
            { id: 'q1', content: 'later', createdAt: 1 },
            { id: 'q2', content: 'after', createdAt: 2 },
          ],
          cancelQueued: (id) => {
            cancelled.push(id)
          },
        })}
      />,
    )
    expect(markup).toContain('<em>later</em>')
    expect(markup).toContain('<em>after</em>')
    expect(cancelled).toEqual(['q1', 'q2'])
  })

  it('renders nothing from Queue when no queue component exists', () => {
    const UI = makeUI({
      layout: ({ Queue }) => (
        <main>
          <Queue />
        </main>
      ),
    })
    const markup = renderToStaticMarkup(
      <UI.Chat
        chat={host({
          queue: [{ id: 'q1', content: 'later', createdAt: 1 }],
        })}
      />,
    )
    expect(markup).toBe('<main></main>')
  })
})
