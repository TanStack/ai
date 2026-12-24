import { ChatClient } from '@tanstack/ai-client'
import { createChatDevtoolsBridge } from '@tanstack/ai-client/devtools'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AnyActivityTypeDefinition,
  AnyClientTool,
  InferSchemaType,
  InterruptDefinition,
  ModelMessage,
  RunAgentResumeItem,
  SchemaInput,
  StreamChunk,
} from '@tanstack/ai/client'
import type {
  ChatClientPersistence,
  ResolvableChatInterrupt,
  ChatResumeState,
  InferredClientContext,
  SendMessageOptions,
  StructuredOutputPart,
} from '@tanstack/ai-client'

import type {
  DeepPartial,
  MultimodalContent,
  UIMessage,
  UseChatOptions,
  UseChatReturn,
} from './types'

const EMPTY_SUBAGENTS: ReturnType<ChatClient['getSubagents']> = []

export function useChat<
  const TTools extends ReadonlyArray<AnyClientTool> = any,
  TSchema extends SchemaInput | undefined = undefined,
  TContext = InferredClientContext<TTools>,
  const TInterrupts extends ReadonlyArray<
    InterruptDefinition<any, any, any, any>
  > = readonly [],
  const TSubagents extends ReadonlyArray<{ name: string }> | undefined =
    undefined,
  const TActivities extends ReadonlyArray<AnyActivityTypeDefinition> =
    readonly [],
>(
  options: UseChatOptions<
    TTools,
    TSchema,
    TContext,
    TInterrupts,
    TSubagents,
    TActivities
  >,
): UseChatReturn<TTools, TSchema, TInterrupts, TSubagents, TActivities> {
  type Partial = DeepPartial<InferSchemaType<NonNullable<TSchema>>>
  type Final = InferSchemaType<NonNullable<TSchema>>

  // Typed activity messages do not fit a plain `ChatClient`.
  const subscribedClientRef = useRef<ChatClient<any, any, any, any> | null>(
    null,
  )
  const activeClientRef = useRef<ChatClient<any, any, any, any> | null>(null)
  const cleanupInvalidationRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )
  const cleanupDisposalRef = useRef<{
    client: ChatClient<any, any, any, any>
    timeout: ReturnType<typeof setTimeout>
  } | null>(null)
  // A client the deferred teardown disposed while the hook stayed mounted: a
  // hidden `<Activity>` keeps state and memos, runs the effect cleanups, and
  // runs the effects again when it shows. The teardown replaces the client,
  // which starts from the messages it had on screen for the same thread, so
  // the hook never renders a disposed client.
  const disposedClientRef = useRef<{
    client: ChatClient<any, any, any, any>
    threadId: string | undefined
  } | null>(null)
  const [clientRevision, setClientRevision] = useState(0)

  // Track current options in a ref to avoid recreating client when options change
  const optionsRef =
    useRef<
      UseChatOptions<
        TTools,
        TSchema,
        TContext,
        TInterrupts,
        TSubagents,
        TActivities
      >
    >(options)
  optionsRef.current = options

  // Create ChatClient once per threadId. Reload with the same threadId
  // restores the same conversation. User callbacks read latest options.
  const { client, initialization, serverSnapshot, startPersistenceHydration } =
    useMemo(() => {
      const disposed = disposedClientRef.current
      const sameThreadDisposed =
        disposed && disposed.threadId === options.threadId
          ? disposed.client
          : undefined
      const messagesToUse = sameThreadDisposed
        ? sameThreadDisposed.getMessages()
        : options.initialMessages || []

      const initialOptions = optionsRef.current
      const carriedResumeState = sameThreadDisposed?.getResumeState() ?? null
      // Raw descriptors, so client-tool executions carry over too.
      const carriedPendingInterrupts = [
        ...(sameThreadDisposed?.getInterruptDescriptors() ?? []),
      ]
      const resumeSnapshotToUse = sameThreadDisposed
        ? carriedResumeState
          ? {
              resumeState: carriedResumeState,
              ...(carriedPendingInterrupts.length > 0
                ? { pendingInterrupts: carriedPendingInterrupts }
                : {}),
            }
          : undefined
        : initialOptions.initialResumeSnapshot
      const { persistence, release: releasePersistenceHydration } =
        gatePersistence(initialOptions.persistence)
      const transport = initialOptions.connection
        ? { connection: initialOptions.connection }
        : { fetcher: initialOptions.fetcher }

      const instanceHolder: {
        current:
          | ChatClient<TTools, TContext, TInterrupts, TActivities>
          | undefined
      } = { current: undefined }
      const getActiveInstance = () => {
        const currentInstance = instanceHolder.current
        if (!currentInstance || activeClientRef.current !== currentInstance) {
          return undefined
        }
        return currentInstance
      }
      // Queue user callbacks until this instance is the committed client.
      // Invoking them here would run onChunk/onFinish/onError for a client
      // React may abandon. Browser persistence is gated until attach so the
      // first paint stays on initialMessages / initialResumeSnapshot.
      const initializationState = {
        ready: false,
        callbacks: [] as Array<() => void>,
      }
      const runOrQueueForActiveInstance = (callback: () => void) => {
        if (!initializationState.ready) {
          initializationState.callbacks.push(callback)
          return
        }
        const currentInstance = instanceHolder.current
        if (!currentInstance || activeClientRef.current !== currentInstance)
          return
        callback()
      }
      const instance = new ChatClient<
        TTools,
        TContext,
        TInterrupts,
        TActivities
      >({
        ...(process.env.NODE_ENV !== 'production' && {
          devtoolsBridgeFactory: createChatDevtoolsBridge,
        }),
        ...transport,
        initialMessages: messagesToUse,
        threadId: initialOptions.threadId,
        ...(initialOptions.outputSchema !== undefined && {
          outputSchema: initialOptions.outputSchema,
        }),
        ...(persistence === true
          ? {
              persistence: true,
              ...(initialOptions.history !== undefined && {
                history: initialOptions.history,
              }),
            }
          : { persistence }),
        ...(initialOptions.forwardedProps !== undefined && {
          forwardedProps: initialOptions.forwardedProps,
        }),
        ...(initialOptions.byok !== undefined && { byok: initialOptions.byok }),
        byokProvider: () => optionsRef.current.byokProvider?.(),
        ...(resumeSnapshotToUse !== undefined && {
          initialResumeSnapshot: resumeSnapshotToUse,
        }),
        ...(initialOptions.context !== undefined && {
          context: initialOptions.context,
        }),
        devtools: {
          ...initialOptions.devtools,
          framework: 'react',
          hookName: 'useChat',
          outputKind: initialOptions.outputSchema ? 'structured' : 'chat',
        },
        onResponse: (response) => {
          // ChatClient awaits this return value. Queuing would drop the promise.
          if (!getActiveInstance()) return
          return optionsRef.current.onResponse?.(response)
        },
        onChunk: (chunk: StreamChunk) => {
          runOrQueueForActiveInstance(() => {
            optionsRef.current.onChunk?.(chunk)
          })
        },
        onFinish: (message: UIMessage<TTools>) => {
          runOrQueueForActiveInstance(() => {
            optionsRef.current.onFinish?.(message)
          })
        },
        onError: (error: Error) => {
          runOrQueueForActiveInstance(() => {
            optionsRef.current.onError?.(error)
          })
        },
        ...(initialOptions.tools !== undefined && {
          tools: initialOptions.tools,
        }),
        ...(initialOptions.interrupts !== undefined && {
          interrupts: initialOptions.interrupts,
        }),
        ...(initialOptions.genUi !== undefined && {
          genUi: initialOptions.genUi,
        }),
        onCustomEvent: (eventType, data, context) => {
          runOrQueueForActiveInstance(() => {
            optionsRef.current.onCustomEvent?.(eventType, data, context)
          })
        },
        ...(options.streamProcessor !== undefined && {
          streamProcessor: options.streamProcessor,
        }),
        ...(optionsRef.current.queue !== undefined && {
          queue: optionsRef.current.queue,
        }),
        onInterruptStateChange: (nextInterruptState, context) => {
          runOrQueueForActiveInstance(() => {
            optionsRef.current.onInterruptStateChange?.(
              nextInterruptState,
              context,
            )
          })
        },
      })
      instanceHolder.current = instance
      const capturedServerSnapshot = instance.getSnapshot()
      return {
        client: instance,
        initialization: initializationState,
        serverSnapshot: capturedServerSnapshot,
        startPersistenceHydration: releasePersistenceHydration,
      }
    }, [options.threadId, clientRevision])

  useEffect(() => {
    activeClientRef.current = client
    try {
      // Keep initialization closed while draining so callbacks published by a
      // queued callback are appended and delivered in the same commit.
      while (initialization.callbacks.length > 0) {
        if (activeClientRef.current !== client) {
          initialization.callbacks.length = 0
          break
        }
        initialization.callbacks.shift()?.()
      }
    } finally {
      // A throw from a queued user callback must not leave the queue closed.
      initialization.ready = true
    }
  }, [client, initialization])

  // Plain state, not useSyncExternalStore: that renders synchronously on every
  // change, so a buffered stream rendered once per chunk. setState batches the
  // changes into one render per task.
  const [held, setHeld] = useState(() => ({ client, snapshot: serverSnapshot }))
  useEffect(() => {
    const sync = () => {
      const next = client.getSnapshot()
      setHeld((prev) => {
        const current = prev.client === client ? prev.snapshot : serverSnapshot
        return current === next ? prev : { client, snapshot: next }
      })
    }
    sync()
    return client.subscribeSnapshot(sync)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- serverSnapshot is the initial snapshot for `client`
  }, [client])
  const snapshot = held.client === client ? held.snapshot : serverSnapshot

  const mountedClientRef = useRef<typeof client | null>(null)

  // Sync each wire-payload slot in its own effect so an unrelated option
  // changing doesn't re-run the others. `updateOptions` declares strict-optional
  // fields and rejects explicit `undefined` under EOPT, so guard the optional
  // slots before passing them.
  useEffect(() => {
    if (mountedClientRef.current !== client) return
    if (options.forwardedProps !== undefined) {
      client.updateOptions({ forwardedProps: options.forwardedProps })
    }
  }, [client, options.forwardedProps])

  useEffect(() => {
    if (mountedClientRef.current !== client) return
    if (options.tools !== undefined) {
      client.updateOptions({ tools: options.tools })
    }
  }, [client, options.tools])

  useEffect(() => {
    if (mountedClientRef.current !== client) return
    if (options.genUi !== undefined) {
      client.updateOptions({ genUi: options.genUi })
    }
  }, [client, options.genUi])

  useEffect(() => {
    if (mountedClientRef.current !== client) return
    client.updateOptions({ context: options.context })
  }, [client, options.context])

  useEffect(() => {
    if (mountedClientRef.current !== client) return
    if (options.queue !== undefined) {
      client.updateOptions({ queue: options.queue })
    }
  }, [client, options.queue])

  useEffect(() => {
    mountedClientRef.current = client
  }, [client])

  useEffect(() => {
    if (options.live) {
      client.subscribe()
      subscribedClientRef.current = client
    } else if (subscribedClientRef.current === client) {
      // Only tear down a subscription we actually started on this client.
      // Calling `unsubscribe()` on initial mount (when `live` was never enabled)
      // would abort an in-flight delivery resume.
      client.unsubscribe()
      subscribedClientRef.current = null
    }
  }, [client, options.live])

  // ONLY THE VIEW ON SCREEN HOLDS A STREAM.
  //
  // A page can own many chats — 40 sandboxes, 40 conversations — and a browser
  // allows only ~6 connections per origin. One long-lived stream per chat reaches
  // that ceiling after a handful of views, and every request after it QUEUES:
  // measured, an in-page fetch took over two minutes while the same request from
  // outside the browser took 17ms. So the connection follows the view.
  //
  // Immediate, not deferred: the deferred teardown below can be skipped when the
  // same client remounts, which is right for disposal but useless for a
  // connection. `attach` is idempotent and `detach` keeps the transcript and the
  // resume pointer, so a Strict Mode remount is just detach-then-attach and the
  // run is picked straight back up from the durable log.
  useEffect(() => {
    client.attach()
    startPersistenceHydration()
    return () => {
      client.detach()
    }
  }, [client, startPersistenceHydration])

  useEffect(() => {
    disposedClientRef.current = null
    // The options this client was made with, as committed alongside it.
    const threadId = optionsRef.current.threadId
    if (cleanupDisposalRef.current?.client === client) {
      clearTimeout(cleanupDisposalRef.current.timeout)
      cleanupDisposalRef.current = null
    }
    if (cleanupInvalidationRef.current) {
      clearTimeout(cleanupInvalidationRef.current)
      cleanupInvalidationRef.current = null
    }
    client.mountDevtools()

    return () => {
      cleanupInvalidationRef.current = setTimeout(() => {
        if (activeClientRef.current === client) {
          activeClientRef.current = null
        }
        cleanupInvalidationRef.current = null
      }, 0)
      // Soft cleanup only: do NOT stop/unsubscribe here. React Strict Mode
      // remounts fire this cleanup then re-attach the same client one tick
      // later; calling `stop()` would abort a constructor rejoin
      // (`resumeInFlightRun`) and can wipe the durable resume pointer before
      // the first chunk. Real teardown lives in the deferred dispose path
      // below, which only runs when the client is not remounted. A hidden
      // `<Activity>` runs it too and keeps the hook: the teardown then replaces
      // the disposed client.
      // Subscribe/unsubscribe on `options.live` is still owned by the
      // dedicated effect above for live toggles.
      const disposal = {
        client,
        timeout: setTimeout(() => {
          // Detach already ran synchronously above. Dispose tears down the
          // local stream and listeners without calling `stop()`, so durable
          // runs and pending interrupts survive navigation, thread switches,
          // and `<Activity>` hide/show cycles.
          if (subscribedClientRef.current === client) {
            client.unsubscribe()
            subscribedClientRef.current = null
          }
          client.dispose()
          // Replace it only if the hook has no newer client: on a new
          // threadId the new client is active by now, and stays.
          if (activeClientRef.current === null) {
            disposedClientRef.current = { client, threadId }
            setClientRevision((revision) => revision + 1)
          }
          if (cleanupDisposalRef.current === disposal) {
            cleanupDisposalRef.current = null
          }
        }, 0),
      }
      cleanupDisposalRef.current = disposal
    }
  }, [client])

  const sendMessage = useCallback(
    async (
      content: string | MultimodalContent,
      sendOptions?: SendMessageOptions,
    ) => {
      await client.sendMessage(content, undefined, sendOptions)
    },
    [client],
  )

  const cancelQueued = useCallback(
    (id: string) => {
      client.cancelQueued(id)
    },
    [client],
  )

  const append = useCallback(
    async (message: ModelMessage | UIMessage) => {
      await client.append(message)
    },
    [client],
  )

  const reload = useCallback(async () => {
    await client.reload()
  }, [client])

  const loadOlderMessages = useCallback(async () => {
    await client.loadOlderMessages()
  }, [client])

  const stop = useCallback(() => {
    client.stop()
  }, [client])

  const clear = useCallback(() => {
    client.clear()
  }, [client])

  const setMessagesManually = useCallback(
    (newMessages: ReadonlyArray<UIMessage<TTools>>) => {
      client.setMessagesManually(newMessages)
    },
    [client],
  )

  const addToolResult = useCallback(
    async (result: {
      toolCallId: string
      tool: string
      output: any
      state?: 'output-available' | 'output-error'
      errorText?: string
    }) => {
      await client.addToolResult(result)
    },
    [client],
  )

  const respondToSandboxApproval = useCallback(
    (approvalId: string, granted: boolean) =>
      client.respondToSandboxApproval(approvalId, granted),
    [client],
  )

  const resolveInterrupts = useCallback(
    (
      resolution:
        | boolean
        | ((
            interrupt: ResolvableChatInterrupt<TTools, TInterrupts>,
          ) => undefined),
    ) => {
      if (typeof resolution === 'boolean') {
        client.resolveInterrupts(resolution)
      } else {
        client.resolveInterrupts(resolution)
      }
    },
    [client],
  )

  const cancelInterrupts = useCallback(() => {
    client.cancelInterrupts()
  }, [client])

  const retryInterrupts = useCallback(() => {
    client.retryInterrupts()
  }, [client])

  const resumeInterruptsUnsafe = useCallback(
    (resumeItems: Array<RunAgentResumeItem>, state?: ChatResumeState) =>
      client.resumeInterruptsUnsafe(resumeItems, state),
    [client],
  )

  // The "active" structured-output part is the one on the assistant message
  // that follows the latest user message. No such message exists between
  // sendMessage() and the first chunk, so partial/final naturally read as
  // cleared. Historical parts on earlier assistant messages remain available
  // via `messages` directly.
  //
  // When there is NO user message yet (e.g. `initialMessages` contains only
  // a stale assistant turn or a system prompt) we deliberately return null
  // rather than scanning historical assistants — otherwise a `final` from a
  // previous session would leak into the hook value on first render.
  const renderedMessages = snapshot.messages
  const hasOutputSchema = options.outputSchema !== undefined

  const activeStructuredPart = useMemo<StructuredOutputPart | null>(() => {
    if (!hasOutputSchema) return null
    let lastUserIndex = -1
    for (let i = renderedMessages.length - 1; i >= 0; i--) {
      if (renderedMessages[i]?.role === 'user') {
        lastUserIndex = i
        break
      }
    }
    if (lastUserIndex === -1) return null
    for (let i = renderedMessages.length - 1; i > lastUserIndex; i--) {
      const m = renderedMessages[i]
      if (m?.role !== 'assistant') continue
      const part = m.parts.find(
        (p): p is StructuredOutputPart => p.type === 'structured-output',
      )
      if (part) return part
    }
    return null
  }, [hasOutputSchema, renderedMessages])

  const partial = useMemo<Partial>(() => {
    if (!activeStructuredPart) return {} as Partial
    const v = activeStructuredPart.partial ?? activeStructuredPart.data
    return (v ?? {}) as Partial
  }, [activeStructuredPart])

  const final = useMemo<Final | null>(() => {
    if (!activeStructuredPart || activeStructuredPart.status !== 'complete') {
      return null
    }
    return activeStructuredPart.data as Final
  }, [activeStructuredPart])

  const subagents = useMemo(() => {
    const list = client.getSubagents()
    return list.length === 0 ? EMPTY_SUBAGENTS : list
    // eslint-disable-next-line react-hooks/exhaustive-deps -- subagents change alongside `renderedMessages`
  }, [client, renderedMessages])

  // The runtime shape unconditionally exposes partial/final; the public
  // return type hides them when no outputSchema was supplied. TS can't
  // structurally narrow across that conditional, so the `as` is the seam.
  return useMemo(
    () =>
      // oxlint-disable-next-line eslint-js/no-restricted-syntax -- hook return shape diverges from generic UseChatReturn<TTools, TSchema> due to conditional type on TSchema; TS can't structurally narrow
      ({
        messages: renderedMessages,
        subagents,
        sendMessage,
        append,
        reload,
        stop,
        isLoading: snapshot.isLoading,
        hasOlderMessages: snapshot.hasOlderMessages,
        loadOlderMessages,
        error: snapshot.error,
        status: snapshot.status,
        isSubscribed: snapshot.isSubscribed,
        connectionStatus: snapshot.connectionStatus,
        sessionGenerating: snapshot.sessionGenerating,
        isHydrating: snapshot.isHydrating,
        setMessages: setMessagesManually,
        clear,
        addToolResult,
        respondToSandboxApproval,
        queue: snapshot.queue,
        cancelQueued,
        runId: snapshot.runId,
        interrupts: snapshot.interruptState.interrupts,
        interruptErrors: snapshot.interruptState.interruptErrors,
        hasPendingInterrupts: snapshot.interruptState.hasPendingInterrupts,
        resuming: snapshot.interruptState.resuming,
        resolveInterrupts,
        cancelInterrupts,
        retryInterrupts,
        resumeInterruptsUnsafe,
        partial,
        final,
      }) as unknown as UseChatReturn<
        TTools,
        TSchema,
        TInterrupts,
        TSubagents,
        TActivities
      >,
    [
      renderedMessages,
      subagents,
      sendMessage,
      append,
      reload,
      stop,
      snapshot,
      loadOlderMessages,
      setMessagesManually,
      clear,
      addToolResult,
      respondToSandboxApproval,
      cancelQueued,
      resolveInterrupts,
      cancelInterrupts,
      retryInterrupts,
      resumeInterruptsUnsafe,
      partial,
      final,
    ],
  )
}

/**
 * Hold a browser store's first read until `release()`. React's first commit
 * then matches the server snapshot (`initialMessages`), and the stored
 * transcript applies after the hook attaches.
 */
function gatePersistence<TTools extends ReadonlyArray<AnyClientTool>>(
  source: boolean | ChatClientPersistence<TTools> | undefined,
): {
  persistence: boolean | ChatClientPersistence<TTools> | undefined
  release: () => void
} {
  if (!source || source === true) {
    return { persistence: source, release: () => {} }
  }
  const store = source
  let released = false
  let startRead: (() => void) | undefined
  let read: ReturnType<ChatClientPersistence<TTools>['getItem']> | undefined
  return {
    persistence: {
      getItem(id) {
        read ??= new Promise((resolve, reject) => {
          startRead = () => {
            startRead = undefined
            try {
              resolve(store.getItem(id))
            } catch (error) {
              reject(error)
            }
          }
        })
        if (released) startRead?.()
        return read
      },
      setItem: (id, state) => store.setItem(id, state),
      removeItem: (id) => store.removeItem(id),
    },
    release: () => {
      released = true
      startRead?.()
    },
  }
}
