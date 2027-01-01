import type {
  AnyActivityTypeDefinition,
  AnyClientTool,
  InterruptDefinition,
  InferSchemaType,
  ModelMessage,
  RunAgentResumeItem,
  SchemaInput,
} from '@tanstack/ai'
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
} from '@tanstack/ai-client'
import type { Accessor } from 'solid-js'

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
 * Used to type the in-flight `partial` accessor while a structured-output
 * stream is still arriving.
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
 * This extends ChatClientOptions but omits the state change callbacks that are
 * managed internally by Solid signals:
 * - `onMessagesChange` - Managed by Solid signal (exposed as `messages`)
 * - `onLoadingChange` - Managed by Solid signal (exposed as `isLoading`)
 * - `onErrorChange` - Managed by Solid signal (exposed as `error`)
 * - `onStatusChange` - Managed by Solid signal (exposed as `status`)
 *
 * All other callbacks (onResponse, onChunk, onFinish, onError) are
 * passed through to the underlying ChatClient and can be used for side effects.
 *
 * When `outputSchema` is supplied, the hook returns typed `partial` and `final`
 * accessors. The schema is used purely for type inference; server-side
 * validation still runs against the schema passed to `chat({ outputSchema })`
 * on the server route.
 *
 * Only a threadId change recreates the client. Remount the component to
 * change the connection for the same thread.
 */
export type UseChatOptions<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TSchema extends SchemaInput | undefined = undefined,
  TContext = InferredClientContext<TTools>,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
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
  | 'outputSchema'
> & {
  /** Display options for TanStack AI Devtools. */
  devtools?: AIDevtoolsDisplayOptions
  live?: boolean
  /**
   * Standard-schema-compatible schema (Zod, Valibot, ArkType, or plain JSON
   * Schema). Used to infer the shape of `partial` and `final`.
   */
  outputSchema?: TSchema
} & ClientContextOptionFromTools<TTools, TContext>

/**
 * Discriminated return shape: when `outputSchema` is supplied, the hook adds
 * typed `partial` / `final` accessors; otherwise the return is unchanged.
 */
export type UseChatReturn<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TSchema extends SchemaInput | undefined = undefined,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> = readonly [],
> = BaseUseChatReturn<
  TTools,
  TSchema extends SchemaInput ? InferSchemaType<TSchema> : unknown,
  TInterrupts,
  TActivities
> &
  (TSchema extends SchemaInput
    ? {
        /**
         * Live progressively-parsed structured output. Derived from the
         * latest assistant message's structured-output part.
         */
        partial: Accessor<DeepPartial<InferSchemaType<TSchema>>>
        /**
         * Final, schema-validated structured output. `null` until the latest
         * assistant turn's structured-output part transitions to `complete`.
         */
        final: Accessor<InferSchemaType<TSchema> | null>
      }
    : Record<never, never>)

interface BaseUseChatReturn<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TData = unknown,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> = readonly [],
> {
  /** Thread that owns the current messages and chat UI. */
  threadId: Accessor<string>

  /**
   * Current messages in the conversation. When `outputSchema` is supplied,
   * `messages()[i].parts.find(p => p.type === 'structured-output')` is typed
   * by the schema — `data: T`, `partial: DeepPartial<T>`.
   *
   * Activity parts are typed too: `part.activityType === 'sandbox.status'`
   * narrows `content` for a built-in type or a type in `activities`.
   */
  messages: Accessor<
    ReadonlyArray<UIMessage<TTools, TData, undefined, TActivities>>
  >

  /**
   * Pending messages queued while the client is busy (streaming, claiming a
   * send, or draining). Separate from `messages` until they drain.
   */
  queue: Accessor<ReadonlyArray<QueuedMessage>>

  /**
   * Cancel a queued message before it drains. No-op if already sent.
   */
  cancelQueued: (id: string) => void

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
  runId: Accessor<string | null>
  interrupts: Accessor<BoundInterrupts<TTools, TInterrupts>>
  interruptErrors: Accessor<
    ChatInterruptState<TTools, TInterrupts>['interruptErrors']
  >
  /** True while an interrupt blocks normal input, including a pending client tool. */
  hasPendingInterrupts: Accessor<boolean>
  resuming: Accessor<boolean>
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
  isLoading: Accessor<boolean>

  /**
   * True when the last hydrate or older-page response said more messages exist.
   */
  hasOlderMessages: Accessor<boolean>

  /**
   * Fetch the next older window and put it in front of the painted messages.
   */
  loadOlderMessages: () => Promise<void>

  /**
   * Current error, if any
   */
  error: Accessor<Error | undefined>

  /**
   * Set messages manually
   */
  setMessages: (messages: ReadonlyArray<UIMessage<TTools, TData>>) => void

  /**
   * Clear all messages
   */
  clear: () => void

  /**
   * Current generation status
   */
  status: Accessor<ChatClientState>

  /**
   * Whether the subscription loop is currently active
   */
  isSubscribed: Accessor<boolean>

  /**
   * Current connection lifecycle status
   */
  connectionStatus: Accessor<ConnectionStatus>

  /**
   * Whether the shared session is actively generating.
   * Derived from stream run events (RUN_STARTED / RUN_FINISHED / RUN_ERROR).
   * Unlike `isLoading` (request-local), this reflects shared generation
   * activity visible to all subscribers (e.g. across tabs/devices).
   */
  sessionGenerating: Accessor<boolean>

  /**
   * Whether the chat is being rebuilt from persistence (the server hydrate, or
   * an async storage adapter). While it is true, show a loading state instead
   * of an empty chat. It turns false when the transcript is in place and any
   * in-flight run is re-joined. From then on `isLoading` covers the stream.
   */
  isHydrating: Accessor<boolean>
}

// Note: createChatClientOptions and InferChatMessages are now in @tanstack/ai-client
// and re-exported from there for convenience
