import type {
  AnyActivityTypeDefinition,
  AnyClientTool,
  InterruptDefinition,
  InferSchemaType,
  ModelMessage,
  RunAgentResumeItem,
  SchemaInput,
} from '@tanstack/ai/client'
import type {
  AIDevtoolsDisplayOptions,
  BoundInterrupts,
  ChatClientOptions,
  ChatClientState,
  ResolvableChatInterrupt,
  ChatInterruptState,
  ChatRequestBody,
  ChatResumeState,
  ClientContextOptionFromTools,
  ConnectionStatus,
  DistributedOmit,
  InferredClientContext,
  MultimodalContent,
  QueueConfig,
  QueueOption,
  QueueStrategy,
  QueuedMessage,
  SendMessageOptions,
  UIMessage,
  WhenBusy,
  SubagentClientAgent,
  SubagentHandles,
} from '@tanstack/ai-client'

// Re-export types from ai-client
export type {
  ChatRequestBody,
  MultimodalContent,
  QueueConfig,
  QueuedMessage,
  QueueOption,
  QueueStrategy,
  SendMessageOptions,
  UIMessage,
  WhenBusy,
}

/**
 * Recursive partial — every property and every nested array element is optional.
 * Used to type the in-flight `partial` value the hook exposes while a structured
 * output stream is still arriving (the JSON has shape but is incomplete).
 */
export type DeepPartial<T> =
  T extends ReadonlyArray<infer U>
    ? Array<DeepPartial<U>>
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T

/**
 * Options for the useChat hook.
 *
 * Pass either `connection` or `fetcher` — the XOR is enforced at the type
 * level via `ChatTransport`.
 *
 * This extends ChatClientOptions but omits the state change callbacks that are
 * managed internally by React state:
 * - `onMessagesChange` - Managed by React state (exposed as `messages`)
 * - `onLoadingChange` - Managed by React state (exposed as `isLoading`)
 * - `onErrorChange` - Managed by React state (exposed as `error`)
 * - `onStatusChange` - Managed by React state (exposed as `status`)
 *
 * All other callbacks (onResponse, onChunk, onFinish, onError) are
 * passed through to the underlying ChatClient and can be used for side effects.
 *
 * When `outputSchema` is supplied, the hook returns a typed `partial` (live
 * progressive object, updated from `TEXT_MESSAGE_CONTENT` deltas via
 * `parsePartialJSON`) and `final` (validated terminal payload from the
 * `structured-output.complete` event). The schema is used purely for type
 * inference on the client — server-side validation still runs against the
 * schema you pass to `chat({ outputSchema })` on the server route.
 *
 * Note: Connection changes will recreate the ChatClient instance.
 * To update these options, remount the component or use a key prop.
 */
export type UseChatOptions<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TSchema extends SchemaInput | undefined = undefined,
  TContext = InferredClientContext<TTools>,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
  TSubagents extends ReadonlyArray<SubagentClientAgent> | undefined = undefined,
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> = readonly [],
> = DistributedOmit<
  ChatClientOptions<TTools, TContext, TInterrupts, TActivities>,
  | 'onMessagesChange'
  | 'onLoadingChange'
  | 'onErrorChange'
  | 'onStatusChange'
  | 'onSubscriptionChange'
  | 'onConnectionStatusChange'
  | 'onSessionGeneratingChange'
  | 'onHydratingChange'
  | 'onQueueChange'
  | 'onResumeStateChange'
  | 'onRunIdChange'
  | 'context'
  | 'devtools'
  | 'subagents'
  | 'outputSchema'
> & {
  /** Display options for TanStack AI Devtools. */
  devtools?: AIDevtoolsDisplayOptions
  /**
   * Opt into mount-time live subscription behavior.
   * When enabled, the hook subscribes on mount and unsubscribes on unmount.
   */
  live?: boolean
  /**
   * Standard-schema-compatible schema (Zod, Valibot, ArkType, or a plain JSON
   * Schema). Used to infer the shape of `partial` and `final` in the return.
   * The schema is **not** sent to the server — server-side validation runs
   * against the schema passed to `chat({ outputSchema })` on the server route.
   */
  outputSchema?: TSchema
  /**
   * Agents from `defineAgent`. This types `messages` parts and `subagents`.
   * The hook does not call `run` and does not send the agents to the server.
   * Pass the same array you give to `chat({ subagents: { agents } })`.
   */
  subagents?: TSubagents
} & ClientContextOptionFromTools<TTools, TContext>

/**
 * Discriminated return shape: when `outputSchema` is supplied, the hook adds
 * typed `partial` / `final` fields; when it is omitted (default), the return
 * is unchanged.
 */
export type UseChatReturn<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TSchema extends SchemaInput | undefined = undefined,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
  TSubagents extends ReadonlyArray<SubagentClientAgent> | undefined = undefined,
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> = readonly [],
> = BaseUseChatReturn<
  TTools,
  TSchema extends SchemaInput ? InferSchemaType<TSchema> : unknown,
  TInterrupts,
  TSubagents,
  TActivities
> &
  (TSchema extends SchemaInput
    ? {
        /**
         * Live, progressively-parsed structured output. Updated from
         * `TEXT_MESSAGE_CONTENT` deltas via `parsePartialJSON` while the stream
         * is still arriving, and snapped to the validated payload when
         * `structured-output.complete` fires. Resets on every new run
         * (`sendMessage` / `reload`).
         */
        partial: DeepPartial<InferSchemaType<TSchema>>
        /**
         * Final, schema-validated structured output. `null` until the terminal
         * `structured-output.complete` event arrives. Resets on every new run.
         */
        final: InferSchemaType<TSchema> | null
      }
    : Record<never, never>)

interface BaseUseChatReturn<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TData = unknown,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
  TSubagents extends ReadonlyArray<SubagentClientAgent> | undefined = undefined,
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> = readonly [],
> {
  /**
   * Current messages in the conversation. When `outputSchema` is supplied,
   * `messages[i].parts.find(p => p.type === 'structured-output')` is typed
   * with the schema's inferred shape — `data: T`, `partial: DeepPartial<T>`.
   * When `subagents` is supplied, a `type: 'subagent'` part narrows on
   * `subagent.name`, and that child's `messages` use the agent's tools.
   * On an activity part, `part.activityType === 'sandbox.status'` narrows
   * `content` for a built-in type, and for each type in `activities`.
   */
  messages: ReadonlyArray<UIMessage<TTools, TData, TSubagents, TActivities>>

  /**
   * Live child-agent invocations, nested cards included. Each entry is the
   * same object as the matching `part.subagent`, including `stop()`.
   * When `subagents` is supplied, `name` is one of those agent names.
   */
  subagents: Array<SubagentHandles<TSubagents>>

  /**
   * Send a message and get a response.
   * Can be a simple string or multimodal content with images, audio, etc.
   * By default, sends while busy are queued until the run settles successfully
   * (`queue: 'drop'` restores the old drop-while-busy behavior).
   * Pass `{ whenBusy }` to override the policy for a single send, or
   * `{ body }` to merge per-call JSON into this request's `forwardedProps`.
   */
  sendMessage: (
    content: string | MultimodalContent,
    options?: SendMessageOptions,
  ) => Promise<void>

  /**
   * Pending messages queued while the client is busy (streaming, claiming a
   * send, or draining). Separate from `messages` until they drain.
   */
  queue: ReadonlyArray<QueuedMessage>

  /**
   * Cancel a queued message before it drains. No-op if already sent.
   */
  cancelQueued: (id: string) => void

  /**
   * Append a message to the conversation
   */
  append: (message: ModelMessage | UIMessage<TTools, TData>) => Promise<void>

  /**
   * Add the result of a client-side tool execution
   */
  addToolResult: (result: {
    toolCallId: string
    tool: string
    output: any
    state?: 'output-available' | 'output-error'
    errorText?: string
  }) => Promise<void>

  /**
   * Answer a pending `sandbox.approval` row, then continue the run.
   */
  respondToSandboxApproval: (
    approvalId: string,
    granted: boolean,
  ) => Promise<void>

  /**
   * The id of the run this client has in flight — one it started or rejoined —
   * or `null` when there is none (including while a run sits paused on an
   * interrupt, waiting on approval).
   *
   * A run is one turn of the conversation, so this changes from turn to turn. A
   * whole tool loop stays inside one run, while resuming after an interrupt
   * continues the turn under a new id — so one user message can produce several
   * run ids. Use it to talk to your own server about that run (cancel it, poll
   * it, correlate a log line).
   */
  runId: string | null
  interrupts: BoundInterrupts<TTools, TInterrupts>
  interruptErrors: ChatInterruptState<TTools, TInterrupts>['interruptErrors']
  /** True while an interrupt blocks normal input, including a pending client tool. */
  hasPendingInterrupts: boolean
  resuming: boolean
  resolveInterrupts: {
    (approved: boolean): void
    (
      resolver: (
        interrupt: ResolvableChatInterrupt<TTools, TInterrupts>,
      ) => undefined,
    ): void
  }
  cancelInterrupts: () => void
  retryInterrupts: () => void
  resumeInterruptsUnsafe: (
    resume: Array<RunAgentResumeItem>,
    state?: ChatResumeState,
  ) => Promise<boolean>

  /**
   * Reload the last assistant message
   */
  reload: () => Promise<void>

  /**
   * Stop the current response generation
   */
  stop: () => void

  /**
   * Whether a response is currently being generated
   */
  isLoading: boolean

  /**
   * True when the last hydrate or older-page response said more messages exist.
   */
  hasOlderMessages: boolean

  /**
   * Fetch the next older window and put it in front of the painted messages.
   */
  loadOlderMessages: () => Promise<void>

  /**
   * Current error, if any
   */
  error: Error | undefined

  /**
   * Current status of the chat client
   */
  status: ChatClientState

  /**
   * Whether the subscription loop is currently active
   */
  isSubscribed: boolean

  /**
   * Current connection lifecycle status
   */
  connectionStatus: ConnectionStatus

  /**
   * Whether the shared session is actively generating.
   * Derived from stream run events (RUN_STARTED / RUN_FINISHED / RUN_ERROR).
   * Unlike `isLoading` (request-local), this reflects shared generation
   * activity visible to all subscribers (e.g. across tabs/devices).
   */
  sessionGenerating: boolean

  /**
   * Whether the chat is being rebuilt from persistence (the server hydrate, or
   * an async storage adapter). While it is true, show a loading state instead
   * of an empty chat. It turns false when the transcript is in place and any
   * in-flight run is re-joined. From then on `isLoading` covers the stream.
   */
  isHydrating: boolean

  /**
   * Set messages manually
   */
  setMessages: (messages: ReadonlyArray<UIMessage<TTools, TData>>) => void

  /**
   * Clear all messages
   */
  clear: () => void
}

// Note: createChatClientOptions and InferChatMessages are now in @tanstack/ai-client
// and re-exported from there for convenience
