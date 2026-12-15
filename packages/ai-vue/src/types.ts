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
import type { DeepReadonly, MaybeRefOrGetter, ShallowRef } from 'vue'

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
 * Used to type the in-flight `partial` value the composable exposes while a
 * structured output stream is still arriving.
 */
export type DeepPartial<T> =
  T extends ReadonlyArray<infer U>
    ? Array<DeepPartial<U>>
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T

/**
 * Options for the useChat composable.
 *
 * This extends ChatClientOptions but omits the state change callbacks that are
 * managed internally by Vue refs:
 * - `onMessagesChange` - Managed by Vue ref (exposed as `messages`)
 * - `onLoadingChange` - Managed by Vue ref (exposed as `isLoading`)
 * - `onErrorChange` - Managed by Vue ref (exposed as `error`)
 * - `onStatusChange` - Managed by Vue ref (exposed as `status`)
 *
 * All other callbacks (onResponse, onChunk, onFinish, onError) are
 * passed through to the underlying ChatClient and can be used for side effects.
 *
 * When `outputSchema` is supplied, the composable returns typed `partial` and
 * `final` refs — `partial` is the live progressively-parsed object, `final`
 * snaps to the validated terminal payload. The schema is used purely for type
 * inference; server-side validation still runs against the schema passed to
 * `chat({ outputSchema })` on the server route.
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
  | 'tools'
  | 'outputSchema'
> & {
  /** Display options for TanStack AI Devtools. */
  devtools?: AIDevtoolsDisplayOptions
  /**
   * Client-side tools with execution logic. Pass a ref or getter to change
   * the tools after the chat is created.
   */
  tools?: MaybeRefOrGetter<TTools>
  live?: boolean
  /**
   * Standard-schema-compatible schema (Zod, Valibot, ArkType, or plain JSON
   * Schema). Used to infer the shape of `partial` and `final`.
   */
  outputSchema?: TSchema
} & ClientContextOptionFromTools<TTools, TContext>

/**
 * Discriminated return shape: when `outputSchema` is supplied, the composable
 * adds typed `partial` / `final` refs; when it is omitted (default), the
 * return is unchanged.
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
         * latest assistant message's structured-output part — updates as
         * `TEXT_MESSAGE_CONTENT` deltas accumulate into that part.
         */
        partial: Readonly<ShallowRef<DeepPartial<InferSchemaType<TSchema>>>>
        /**
         * Final, schema-validated structured output. `null` until the latest
         * assistant turn's structured-output part transitions to `complete`.
         */
        final: Readonly<ShallowRef<InferSchemaType<TSchema> | null>>
      }
    : Record<never, never>)

interface BaseUseChatReturn<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TData = unknown,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> = readonly [],
> {
  /**
   * Current messages in the conversation. When `outputSchema` is supplied,
   * `messages[i].parts.find(p => p.type === 'structured-output')` is typed
   * by the schema — `data: T`, `partial: DeepPartial<T>`.
   *
   * Activity parts are typed too: `part.activityType === 'sandbox.status'`
   * narrows `content` for a built-in type or a type in `activities`.
   */
  messages: Readonly<
    ShallowRef<ReadonlyArray<UIMessage<TTools, TData, undefined, TActivities>>>
  >

  /**
   * Send a message and get a response.
   * Can be a simple string or multimodal content with images, audio, etc.
   * Pass `{ whenBusy }` to override the queue policy for a single send, or
   * `{ body }` to merge per-call JSON into this request's `forwardedProps`.
   */
  sendMessage: (
    content: string | MultimodalContent,
    options?: SendMessageOptions,
  ) => Promise<void>

  /**
   * Pending messages queued while a stream is in flight.
   */
  queue: Readonly<ShallowRef<ReadonlyArray<QueuedMessage>>>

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
  runId: DeepReadonly<ShallowRef<string | null>>
  interrupts: Readonly<ShallowRef<BoundInterrupts<TTools, TInterrupts>>>
  interruptErrors: DeepReadonly<
    ShallowRef<ChatInterruptState<TTools, TInterrupts>['interruptErrors']>
  >
  /** True while an interrupt blocks normal input, including a pending client tool. */
  hasPendingInterrupts: DeepReadonly<ShallowRef<boolean>>
  resuming: DeepReadonly<ShallowRef<boolean>>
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
  isLoading: DeepReadonly<ShallowRef<boolean>>

  /**
   * True when the last hydrate or older-page response said more messages exist.
   */
  hasOlderMessages: DeepReadonly<ShallowRef<boolean>>

  /**
   * Fetch the next older window and put it in front of the painted messages.
   */
  loadOlderMessages: () => Promise<void>

  /**
   * Current error, if any
   */
  error: DeepReadonly<ShallowRef<Error | undefined>>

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
  status: DeepReadonly<ShallowRef<ChatClientState>>

  /**
   * Whether the subscription loop is currently active
   */
  isSubscribed: DeepReadonly<ShallowRef<boolean>>

  /**
   * Current connection lifecycle status
   */
  connectionStatus: DeepReadonly<ShallowRef<ConnectionStatus>>

  /**
   * Whether the shared session is actively generating.
   * Derived from stream run events (RUN_STARTED / RUN_FINISHED / RUN_ERROR).
   * Unlike `isLoading` (request-local), this reflects shared generation
   * activity visible to all subscribers (e.g. across tabs/devices).
   */
  sessionGenerating: DeepReadonly<ShallowRef<boolean>>

  /**
   * Whether the chat is being rebuilt from persistence (the server hydrate, or
   * an async storage adapter). While it is true, show a loading state instead
   * of an empty chat. It turns false when the transcript is in place and any
   * in-flight run is re-joined. From then on `isLoading` covers the stream.
   */
  isHydrating: DeepReadonly<ShallowRef<boolean>>
}

// Note: createChatClientOptions and InferChatMessages are now in @tanstack/ai-client
// and re-exported from there for convenience
