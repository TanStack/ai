import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
} from 'solid-js'

import { ChatClient } from '@tanstack/ai-client'
import { createChatDevtoolsBridge } from '@tanstack/ai-client/devtools'
import type {
  ResolvableChatInterrupt,
  ChatResumeState,
  InferredClientContext,
  SendMessageOptions,
  StructuredOutputPart,
} from '@tanstack/ai-client'
import type {
  AnyActivityTypeDefinition,
  AnyClientTool,
  InterruptDefinition,
  InferSchemaType,
  ModelMessage,
  RunAgentResumeItem,
  SchemaInput,
  StreamChunk,
} from '@tanstack/ai'
import type {
  DeepPartial,
  MultimodalContent,
  UIMessage,
  UseChatOptions,
  UseChatReturn,
} from './types'

export function useChat<
  const TTools extends ReadonlyArray<AnyClientTool> = any,
  TSchema extends SchemaInput | undefined = undefined,
  TContext = InferredClientContext<TTools>,
  const TInterrupts extends ReadonlyArray<
    InterruptDefinition<any, any, any, any>
  > = readonly [],
  const TActivities extends ReadonlyArray<AnyActivityTypeDefinition> =
    readonly [],
>(
  options: UseChatOptions<TTools, TSchema, TContext, TInterrupts, TActivities>,
): UseChatReturn<TTools, TSchema, TInterrupts, TActivities> {
  // The hook's identity is its `threadId`. Reload with the same `threadId`
  // restores the same conversation.

  // Structured-output `partial` / `final` are derived from `messages` —
  // specifically from the structured-output part on the latest assistant
  // message (the one after the most recent user message). Per-turn parts
  // keep history coherent without a separate reset signal.
  type Partial = DeepPartial<InferSchemaType<NonNullable<TSchema>>>
  type Final = InferSchemaType<NonNullable<TSchema>>

  // Build the client once per threadId. User callbacks read latest options.
  // Every user-provided callback is wrapped so the LATEST `options.xxx` value
  // is read at call time. Direct assignment would freeze the callback to the
  // reference we saw at creation; the wrapper lets reactive `options` or
  // in-place mutations propagate. When the user clears a callback (sets it to
  // undefined), `?.` no-ops.
  const createClient = () => {
    // Build options with conditional spreads for fields whose source
    // type is `T | undefined` but the ChatClient target uses a strict
    // optional (`field?: T`) — `exactOptionalPropertyTypes` rejects
    // assigning `undefined` to those, so we omit the key when absent.
    const transport = options.connection
      ? { connection: options.connection }
      : { fetcher: options.fetcher }
    const initialState = {
      ...(options.initialMessages !== undefined && {
        initialMessages: options.initialMessages,
      }),
      ...(options.initialResumeSnapshot !== undefined && {
        initialResumeSnapshot: options.initialResumeSnapshot,
      }),
    }
    // ponytail:`activities` only types `messages`. The client does not read
    // it, so it is not passed on.
    return new ChatClient<TTools, TContext, TInterrupts, TActivities>({
      devtoolsBridgeFactory: createChatDevtoolsBridge,
      ...transport,
      threadId: options.threadId,
      ...(options.outputSchema !== undefined && {
        outputSchema: options.outputSchema,
      }),
      // A thread from `initialHydration` replaces `initialMessages` and
      // `initialResumeSnapshot`. The client type does not allow them together.
      ...(options.persistence === true
        ? {
            persistence: true,
            ...(options.history !== undefined && {
              history: options.history,
            }),
            ...(options.initialHydration !== undefined
              ? { initialHydration: options.initialHydration }
              : initialState),
          }
        : { persistence: options.persistence, ...initialState }),
      ...(options.forwardedProps !== undefined && {
        forwardedProps: options.forwardedProps,
      }),
      ...(options.byok !== undefined && { byok: options.byok }),
      byokProvider: () => options.byokProvider?.(),
      ...(options.context !== undefined && { context: options.context }),
      devtools: {
        ...options.devtools,
        framework: 'solid',
        hookName: 'useChat',
        outputKind: options.outputSchema ? 'structured' : 'chat',
      },
      onResponse: (response) => options.onResponse?.(response),
      onChunk: (chunk: StreamChunk) => {
        options.onChunk?.(chunk)
      },
      onFinish: (message) => {
        options.onFinish?.(message)
      },
      onError: (err) => {
        options.onError?.(err)
      },
      // Untracked: a tools change must not rebuild the client. The effect
      // below syncs it instead.
      tools: untrack(() => options.tools),
      ...(options.interrupts !== undefined && {
        interrupts: options.interrupts,
      }),
      onCustomEvent: (eventType, data, context) =>
        options.onCustomEvent?.(eventType, data, context),
      ...(options.streamProcessor !== undefined && {
        streamProcessor: options.streamProcessor,
      }),
      ...(options.queue !== undefined && { queue: options.queue }),
      onInterruptStateChange: (nextInterruptState, context) => {
        options.onInterruptStateChange?.(nextInterruptState, context)
      },
    })
  }
  // Rebuild the client only when `threadId` changes. `on` runs `createClient`
  // untracked, so a reactive `forwardedProps` change does not start a
  // new client and drop the transcript. The effects below sync those values.
  const client = createMemo(on(() => options.threadId, createClient))

  // One signal: the snapshot is frozen and replaced on every change. Seeded
  // here so constructor hydration (a sync store) is on the first paint.
  const [snapshot, setSnapshot] = createSignal(client().getSnapshot())
  createEffect(() => {
    const target = client()
    setSnapshot(target.getSnapshot())
    onCleanup(target.subscribeSnapshot(() => setSnapshot(target.getSnapshot())))
  })
  const pick = <TKey extends keyof ReturnType<typeof snapshot>>(key: TKey) =>
    createMemo(() => snapshot()[key])
  const messages = pick('messages')
  const interruptState = pick('interruptState')

  // Sync forwardedProps changes to the client.
  createEffect(() => {
    // Conditional spread: `updateOptions` declares strict-optional
    // fields and rejects explicit `undefined` under EOPT.
    client().updateOptions({
      ...(options.forwardedProps !== undefined && {
        forwardedProps: options.forwardedProps,
      }),
      context: options.context,
      ...(options.queue !== undefined && { queue: options.queue }),
    })
  })

  // Sync tools, so a getter such as `get tools() { return pageTools() }`
  // updates the client.
  createEffect(() => {
    const tools = options.tools
    if (tools !== undefined) client().updateOptions({ tools })
  })

  // Track which client instance we subscribed so initial `live: false` never
  // calls `unsubscribe()` and cancels an in-flight resume.
  let subscribedClient: ChatClient<
    TTools,
    TContext,
    TInterrupts,
    TActivities
  > | null = null

  // Apply initial live mode immediately on hook creation.
  if (options.live) {
    const target = client()
    target.subscribe()
    subscribedClient = target
  }

  // First paint must see constructor hydration (sync store / resume snapshot)
  // and the live subscribe above. `createEffect` runs after paint, so the
  // subscribe effect cannot be the first apply.
  setSnapshot(client().getSnapshot())

  createEffect(() => {
    const target = client()
    if (options.live) {
      target.subscribe()
      subscribedClient = target
    } else if (subscribedClient === target) {
      target.unsubscribe()
      subscribedClient = null
    }
  })

  // Attach on client mount and on every threadId swap. Detach and dispose
  // without calling `stop()` so durable runs and pending interrupts survive
  // navigation and thread switching.
  createEffect(() => {
    const target = client()
    untrack(() => {
      target.attach()
      target.mountDevtools()
    })
    onCleanup(() => {
      target.detach()
      if (subscribedClient === target) {
        target.unsubscribe()
        subscribedClient = null
      }
      target.dispose()
    })
  })

  // Callback options are read through `options.xxx` at call time, so reactive
  // or mutated options propagate without recreating the client.

  const sendMessage = async (
    content: string | MultimodalContent,
    sendOptions?: SendMessageOptions,
  ) => {
    await client().sendMessage(content, undefined, sendOptions)
  }

  const append = async (message: ModelMessage | UIMessage<TTools>) => {
    await client().append(message)
  }

  const reload = async () => {
    await client().reload()
  }

  const loadOlderMessages = async () => {
    await client().loadOlderMessages()
  }

  const stop = () => {
    client().stop()
  }

  const clear = () => {
    client().clear()
  }

  const setMessagesManually = (
    newMessages: ReadonlyArray<UIMessage<TTools>>,
  ) => {
    client().setMessagesManually(newMessages)
  }

  const addToolResult = async (result: {
    toolCallId: string
    tool: string
    output: any
    state?: 'output-available' | 'output-error'
    errorText?: string
  }) => {
    await client().addToolResult(result)
  }

  const respondToSandboxApproval = (approvalId: string, granted: boolean) =>
    client().respondToSandboxApproval(approvalId, granted)

  const cancelQueued = (id: string) => client().cancelQueued(id)

  const resolveInterrupts = (
    resolution:
      | boolean
      | ((
          interrupt: ResolvableChatInterrupt<TTools, TInterrupts>,
        ) => undefined),
  ) => {
    if (typeof resolution === 'boolean') {
      client().resolveInterrupts(resolution)
    } else {
      client().resolveInterrupts(resolution)
    }
  }

  const cancelInterrupts = () => {
    client().cancelInterrupts()
  }

  const retryInterrupts = () => {
    client().retryInterrupts()
  }

  const resumeInterruptsUnsafe = (
    resumeItems: Array<RunAgentResumeItem>,
    state?: ChatResumeState,
  ) => client().resumeInterruptsUnsafe(resumeItems, state)

  const interrupts = () => interruptState().interrupts
  const interruptErrors = () => interruptState().interruptErrors
  const hasPendingInterrupts = () => interruptState().hasPendingInterrupts
  const resuming = () => interruptState().resuming

  // The "active" structured-output part is on the assistant message after
  // the latest user message. When no user message exists yet, return null
  // rather than scanning history — otherwise a stale `final` from
  // `initialMessages` would leak into the value on first render.
  const activeStructuredPart = createMemo<StructuredOutputPart | null>(() => {
    const list = messages()
    let lastUserIndex = -1
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.role === 'user') {
        lastUserIndex = i
        break
      }
    }
    if (lastUserIndex === -1) return null
    for (let i = list.length - 1; i > lastUserIndex; i--) {
      const m = list[i]
      if (m?.role !== 'assistant') continue
      const part = m.parts.find(
        (p): p is StructuredOutputPart => p.type === 'structured-output',
      )
      if (part) return part
    }
    return null
  })

  const partial = createMemo<Partial>(() => {
    const part = activeStructuredPart()
    if (!part) return {} as Partial
    const v = part.partial ?? part.data
    return (v ?? {}) as Partial
  })

  const final = createMemo<Final | null>(() => {
    const part = activeStructuredPart()
    if (!part || part.status !== 'complete') return null
    return part.data as Final
  })

  // partial / final are runtime-tracked unconditionally; the conditional
  // return type hides them when no `outputSchema` is supplied.
  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- primitive return shape diverges from generic UseChatReturn<TTools, TSchema>; TS can't structurally narrow the conditional partial/final fields
  return {
    messages,
    queue: pick('queue'),
    sendMessage,
    append,
    reload,
    stop,
    isLoading: pick('isLoading'),
    hasOlderMessages: pick('hasOlderMessages'),
    loadOlderMessages,
    error: pick('error'),
    status: pick('status'),
    isSubscribed: pick('isSubscribed'),
    connectionStatus: pick('connectionStatus'),
    sessionGenerating: pick('sessionGenerating'),
    isHydrating: pick('isHydrating'),
    setMessages: setMessagesManually,
    clear,
    addToolResult,
    respondToSandboxApproval,
    cancelQueued,
    runId: pick('runId'),
    interrupts,
    interruptErrors,
    hasPendingInterrupts,
    resuming,
    resolveInterrupts,
    cancelInterrupts,
    retryInterrupts,
    resumeInterruptsUnsafe,
    partial,
    final,
  } as unknown as UseChatReturn<TTools, TSchema, TInterrupts, TActivities>
}
