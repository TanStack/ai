import type {
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from '@standard-schema/spec'
import type { InternalLogger } from './logger/internal-logger'
import type { ToolContextPolicy } from './activities/chat/tools/tool-definition'
import type { SystemPrompt } from './system-prompts'
import type {
  Capability,
  CapabilityContext,
} from './activities/chat/middleware/capabilities'
import type { InterruptSubmissionError } from './interrupts'
import type { ReasoningRequest } from './reasoning'
import type {
  ActivityContentInput,
  AnyActivityTypeDefinition,
} from './activity-types'
// The canonical usage types live in the leaf `@tanstack/ai-event-client`
// package (which `@tanstack/ai` already depends on) so there is a single source
// of truth without a dependency cycle. They are re-exported below.
import type {
  BilledUsage,
  BillingUnit,
  CompletionTokensDetails,
  PromptTokensDetails,
  ProviderUsageDetails,
  TokenUsage,
  UsageCostBreakdown,
} from '@tanstack/ai-event-client'
import type {
  ActivityDeltaEvent as AGUIActivityDeltaEvent,
  ActivityMessage as AGUIActivityMessage,
  ActivitySnapshotEvent as AGUIActivitySnapshotEvent,
  AudioPart as AGUIAudioPart,
  BaseEvent as AGUIBaseEvent,
  ContentPart as AGUIContentPart,
  CustomEvent as AGUICustomEvent,
  DataSource as AGUIDataSource,
  DocumentPart as AGUIDocumentPart,
  FileSource as AGUIFileSource,
  ImagePart as AGUIImagePart,
  Interrupt as AGUIInterrupt,
  MessagesSnapshotEvent as AGUIMessagesSnapshotEvent,
  ReasoningEncryptedValueEvent as AGUIReasoningEncryptedValueEvent,
  ReasoningEndEvent as AGUIReasoningEndEvent,
  RawEvent as AGUIRawEvent,
  ReasoningMessageChunkEvent as AGUIReasoningMessageChunkEvent,
  ReasoningMessageContentEvent as AGUIReasoningMessageContentEvent,
  ReasoningMessageEndEvent as AGUIReasoningMessageEndEvent,
  ReasoningMessageStartEvent as AGUIReasoningMessageStartEvent,
  ReasoningStartEvent as AGUIReasoningStartEvent,
  ResumeEntry as AGUIResumeEntry,
  RunErrorEvent as AGUIRunErrorEvent,
  RunFinishedEvent as AGUIRunFinishedEvent,
  RunFinishedOutcome as AGUIRunFinishedOutcome,
  RunStartedEvent as AGUIRunStartedEvent,
  StateDeltaEvent as AGUIStateDeltaEvent,
  StateSnapshotEvent as AGUIStateSnapshotEvent,
  StepFinishedEvent as AGUIStepFinishedEvent,
  StepStartedEvent as AGUIStepStartedEvent,
  SubagentErrorEvent as AGUISubagentErrorEvent,
  SubagentFinishedEvent as AGUISubagentFinishedEvent,
  SubagentFinishedSuspendedOutcome as AGUISubagentFinishedSuspendedOutcome,
  SubagentInfo as AGUISubagentInfo,
  SubagentRunId as AGUISubagentRunId,
  SubagentStartedEvent as AGUISubagentStartedEvent,
  TextMessageChunkEvent as AGUITextMessageChunkEvent,
  TextMessageContentEvent as AGUITextMessageContentEvent,
  TextMessageEndEvent as AGUITextMessageEndEvent,
  TextMessageStartEvent as AGUITextMessageStartEvent,
  ToolCall as AGUIToolCall,
  ToolCallArgsEvent as AGUIToolCallArgsEvent,
  ToolCallChunkEvent as AGUIToolCallChunkEvent,
  ToolCallEndEvent as AGUIToolCallEndEvent,
  ToolCallResultEvent as AGUIToolCallResultEvent,
  ToolCallStartEvent as AGUIToolCallStartEvent,
  UrlSource as AGUIUrlSource,
  VideoPart as AGUIVideoPart,
  EventType,
} from '@ag-ui/core'
import type {
  SpecTokenUsage,
  TokenUsageLeftover,
} from './utilities/ag-ui-usage'
import type { SubagentWireInfo } from './utilities/subagent-wire'

// Re-export ProviderTool so the type is reachable from `@tanstack/ai`'s root
// entry via `export * from './types'` without forcing the subpath import.
// The canonical declaration lives in `./tools/provider-tool` alongside its
// runtime helper `brandProviderTool`.
export type { ProviderTool } from './tools/provider-tool'

/**
 * Tool call states - track the lifecycle of a tool call
 */
export type ToolCallState =
  | 'awaiting-input' // Received start but no arguments yet
  | 'input-streaming' // Partial arguments received
  | 'input-complete' // All arguments received
  | 'approval-requested' // Waiting for user approval
  | 'approval-responded' // User has approved/denied
  | 'complete' // Result is complete
  | 'error' // Tool execution failed (terminal)

/**
 * Tool result states - track the lifecycle of a tool result
 */
export type ToolResultState =
  | 'streaming' // Placeholder for future streamed output
  | 'complete' // Result is complete
  | 'error' // Error occurred

/** Why a tool result ended without executing successfully. */
export type ToolResultOutcome = 'cancelled' | 'denied'

export type ToolOutputState = 'output-available' | 'output-error'

/**
 * JSON Schema type for defining tool input/output schemas as raw JSON Schema objects.
 * This allows tools to be defined without schema libraries when you have JSON Schema definitions available.
 */
export interface JSONSchema {
  type?: string | Array<string>
  properties?: Record<string, JSONSchema>
  items?: JSONSchema | Array<JSONSchema>
  required?: Array<string>
  enum?: Array<unknown>
  const?: unknown
  description?: string
  default?: unknown
  $ref?: string
  $defs?: Record<string, JSONSchema>
  definitions?: Record<string, JSONSchema>
  allOf?: Array<JSONSchema>
  anyOf?: Array<JSONSchema>
  oneOf?: Array<JSONSchema>
  not?: JSONSchema
  if?: JSONSchema
  then?: JSONSchema
  else?: JSONSchema
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  format?: string
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  additionalProperties?: boolean | JSONSchema
  additionalItems?: boolean | JSONSchema
  patternProperties?: Record<string, JSONSchema>
  propertyNames?: JSONSchema
  minProperties?: number
  maxProperties?: number
  title?: string
  examples?: Array<unknown>
  [key: string]: any // Allow additional properties for extensibility
}

/**
 * Union type for schema input - can be any Standard Schema compliant validator,
 * any Standard JSON Schema compliant schema, or a plain JSONSchema object.
 *
 * Standard JSON Schema compliant libraries (carry the JSON-schema converter):
 * - Zod v4.2+ (natively supports StandardJSONSchemaV1)
 * - ArkType v2.1.28+ (natively supports StandardJSONSchemaV1)
 * - Valibot v1.2+ (via `toStandardJsonSchema()` from `@valibot/to-json-schema`)
 *
 * StandardSchemaV1 covers libraries whose published types only expose the
 * validator surface — Zod's core `$ZodType['~standard']` is currently typed
 * as `StandardSchemaV1.Props` even though the runtime attaches the
 * `jsonSchema` converter, so this branch is what makes `InferSchemaType`
 * recover the inferred type for callers using `z.ZodType<T>`.
 *
 * @see https://standardschema.dev/json-schema
 */

export type SchemaInput =
  | StandardJSONSchemaV1<any, any>
  | StandardSchemaV1<any, any>
  | JSONSchema

/**
 * Infer the TypeScript type from a schema.
 * For Standard JSON Schema compliant schemas, extracts the input type.
 * For Standard Schema validators (e.g. Zod's `~standard` surface), extracts
 * the input type from the `StandardSchemaV1` shape.
 * For plain JSONSchema, returns `unknown` since we can't infer types from
 * JSON Schema at compile time.
 */
export type InferSchemaType<T> =
  T extends StandardJSONSchemaV1<infer TInput, unknown>
    ? TInput
    : T extends StandardSchemaV1<infer TInput, unknown>
      ? TInput
      : unknown

/**
 * The result metadata type that a `resultMetadataSchema` gives.
 * A Standard Schema gives its own type. No schema, or a plain JSON Schema,
 * gives `Record<string, unknown>`.
 */
export type ResultMetadataFromSchema<TSchema> = [TSchema] extends [
  StandardJSONSchemaV1<any, any> | StandardSchemaV1<any, any>,
]
  ? InferSchemaType<TSchema>
  : Record<string, unknown>

/** AG-UI `ToolCall` with typed metadata. `function.arguments` is a JSON string. */
export interface ToolCall<TMetadata = unknown> extends Omit<
  AGUIToolCall,
  'metadata'
> {
  /** Provider-specific metadata to carry through the tool call lifecycle.
   * Typed per-adapter via `TToolCallMetadata`. For example,
   * `@tanstack/ai-gemini` sets this to `{ thoughtSignature?: string }`. */
  metadata?: TMetadata
}

/** One source link from a provider-executed web search. */
export interface ProviderExecutedToolSource {
  url: string
  title?: string
  pageAge?: string
}

/**
 * Convention for tool-call `metadata` that marks a call as **provider-executed**
 * — run by the provider's own infrastructure (e.g. Anthropic `web_search` /
 * `web_fetch` server tools) rather than by the agent loop. Adapters set
 * `providerExecuted: true` so that:
 *
 * 1. The agent loop never tries to execute the call client-side (see
 *    {@link isProviderExecutedToolCall} usage in the chat engine), and
 * 2. The adapter can stash the raw provider result alongside it so the call —
 *    and its evidence — round-trips into the next turn's request.
 *
 * Provider-specific payloads live under a namespaced key (e.g. `anthropic`),
 * keeping this convention opaque to the framework core. The index signature
 * preserves those per-adapter fields. `sources` is the normalized list of
 * links a web search used, shared across providers.
 */
export interface ProviderExecutedToolMetadata {
  providerExecuted?: boolean
  sources?: Array<ProviderExecutedToolSource>
  [key: string]: unknown
}

// ============================================================================
// Multimodal Content Types
// ============================================================================

/**
 * Supported input modality types for multimodal content: the `type` of each
 * AG-UI `ContentPart` (text, image, audio, video, document).
 */
export type Modality = AGUIContentPart['type']

/**
 * Inline base64 content. AG-UI `DataSource`: `mimeType` is required.
 */
export interface ContentPartDataSource extends AGUIDataSource {}

/**
 * URL-referenced content. AG-UI `UrlSource`: `mimeType` is optional.
 */
export interface ContentPartUrlSource extends AGUIUrlSource {}

/**
 * A provider-issued file handle (Files API). AG-UI `FileSource`: the handle
 * is opaque, do not fetch or parse it.
 *
 * The media is uploaded once via a `files` adapter (`openaiFiles()`,
 * `anthropicFiles()`, `geminiFiles()`, `grokFiles()`, `falFiles()`) and
 * referenced here by the returned handle instead of re-sending base64 or a
 * public URL on each request. Only the provider that minted a handle can
 * resolve it. Adapters that cannot consume file handles at all are rejected
 * by the activity-layer preflight before mapping starts.
 */
export interface ContentPartFileSource<
  TProvider extends string = string,
> extends AGUIFileSource {
  /**
   * The adapter name of the provider that issued the handle (`'openai'`,
   * `'gemini'`, ...), the same id TanStack reports as the usage provider.
   * When present, an adapter rejects a handle another provider issued.
   */
  provider?: TProvider
}

/**
 * Where a media part's bytes come from: inline data, a URL, or a provider
 * file handle. Same members as AG-UI `PartSource`.
 */
export type ContentPartSource =
  | ContentPartDataSource
  | ContentPartUrlSource
  | ContentPartFileSource

/**
 * Image content part for multimodal messages. AG-UI `ImagePart` with typed metadata.
 * @template TMetadata - Provider-specific metadata type (e.g., OpenAI's detail level)
 */
export interface ImagePart<TMetadata = unknown> extends AGUIImagePart {
  /** Provider-specific metadata (e.g., OpenAI's detail: 'auto' | 'low' | 'high') */
  metadata?: TMetadata
}

/**
 * Audio content part for multimodal messages. AG-UI `AudioPart` with typed metadata.
 * @template TMetadata - Provider-specific metadata type
 */
export interface AudioPart<TMetadata = unknown> extends AGUIAudioPart {
  /** Provider-specific metadata (e.g., format, sample rate) */
  metadata?: TMetadata
}

/**
 * Video content part for multimodal messages. AG-UI `VideoPart` with typed metadata.
 * @template TMetadata - Provider-specific metadata type
 */
export interface VideoPart<TMetadata = unknown> extends AGUIVideoPart {
  /** Provider-specific metadata (e.g., duration, resolution) */
  metadata?: TMetadata
}

/**
 * Document content part for multimodal messages (e.g., PDFs). AG-UI `DocumentPart` with typed metadata.
 * @template TMetadata - Provider-specific metadata type (e.g., Anthropic's media_type)
 */
export interface DocumentPart<TMetadata = unknown> extends AGUIDocumentPart {
  /** Provider-specific metadata (e.g., media_type for PDFs) */
  metadata?: TMetadata
}

/**
 * Union type for all multimodal content parts.
 * @template TImageMeta - Provider-specific image metadata type
 * @template TAudioMeta - Provider-specific audio metadata type
 * @template TVideoMeta - Provider-specific video metadata type
 * @template TDocumentMeta - Provider-specific document metadata type
 */
export type ContentPart<
  TTextMeta = unknown,
  TImageMeta = unknown,
  TAudioMeta = unknown,
  TVideoMeta = unknown,
  TDocumentMeta = unknown,
> =
  | TextPart<TTextMeta>
  | ImagePart<TImageMeta>
  | AudioPart<TAudioMeta>
  | VideoPart<TVideoMeta>
  | DocumentPart<TDocumentMeta>

/**
 * Helper type to filter ContentPart union to only include specific modalities.
 * Used to constrain message content based on model capabilities.
 */
export type ContentPartForInputModalitiesTypes<
  TInputModalitiesTypes extends InputModalitiesTypes,
> = Extract<
  ContentPart<
    TInputModalitiesTypes['messageMetadataByModality']['text'],
    TInputModalitiesTypes['messageMetadataByModality']['image'],
    TInputModalitiesTypes['messageMetadataByModality']['audio'],
    TInputModalitiesTypes['messageMetadataByModality']['video'],
    TInputModalitiesTypes['messageMetadataByModality']['document']
  >,
  { type: TInputModalitiesTypes['inputModalities'][number] }
>

/**
 * Helper type to convert a readonly array of modalities to a union type.
 * e.g., readonly ['text', 'image'] -> 'text' | 'image'
 */
export type ModalitiesArrayToUnion<T extends ReadonlyArray<Modality>> =
  T[number]

/**
 * Type for message content constrained by supported modalities.
 * When modalities is ['text', 'image'], only TextPart and ImagePart are allowed in the array.
 */
export type ConstrainedContent<
  TInputModalitiesTypes extends InputModalitiesTypes,
> =
  | string
  | null
  | Array<ContentPartForInputModalitiesTypes<TInputModalitiesTypes>>

/**
 * The mid-conversation record that `chat()` saves on the first assistant
 * message of a model call. It holds tool names and prompt hashes only, so it
 * does not depend on a provider.
 */
export interface MidConversationChange {
  /** A start point: the names of every tool. */
  tools?: Array<string>
  /** Tool names added since the last record. */
  toolsAdded?: Array<string>
  /** Short prompt hashes: every prompt on a start point, the added prompts otherwise. */
  systemPrompts?: Array<string>
}

/**
 * What changed in the tools and system prompts between model calls.
 * `chat()` passes it in `TextOptions.midConversationChanges`.
 */
export interface MidConversationChanges {
  /**
   * The tool names of the start point, in start order, and how many entries
   * at the front of `systemPrompts` belong to it.
   */
  start: { tools: Array<string>; systemPrompts: number }
  /**
   * Each change goes directly before `messages[before]`, or at the end when
   * `before === messages.length`. `tools` are the added names.
   * `systemPrompts` is how many of the next entries of `systemPrompts` it adds.
   */
  changes: Array<{
    before: number
    tools?: Array<string>
    systemPrompts?: number
  }>
}

/** The mid-conversation channels of a model. */
export interface MidConversationChannels {
  /** Added tools can go out without a change to the tools of the start point. */
  tools: boolean
  /** Added system prompts can go out as a message at their place. */
  systemPrompts: boolean
}

/**
 * One block of an assistant `ModelMessage`, in the order the model sent it.
 * Each entry points into a field of the message. See `ModelMessage.blockOrder`.
 */
export type ModelMessageBlock =
  | { type: 'thinking'; index: number }
  | { type: 'text'; length: number }
  | { type: 'tool-call'; id: string }

export interface ModelMessage<
  TContent extends string | null | Array<ContentPart> =
    | string
    | null
    | Array<ContentPart>,
> {
  role: 'user' | 'assistant' | 'tool'
  content: TContent
  name?: string
  toolCalls?: Array<ToolCall>
  toolCallId?: string
  /**
   * Signed thinking to send back to the provider. `redacted: true` marks a
   * block the provider encrypted: `content` is empty and `signature` holds its
   * opaque data. See `ThinkingPart.signature` for the planned rename.
   */
  thinking?: Array<{ content: string; signature?: string; redacted?: boolean }>
  /**
   * The order of the blocks of an assistant message, when it is not the
   * default order (all thinking, then the text, then the tool calls). Each
   * entry points into `thinking`, into `content` (a string, by UTF-16 length),
   * or into `toolCalls`. The library writes and reads this field. A reader
   * that finds a map that does not match the message uses the default order.
   */
  blockOrder?: Array<ModelMessageBlock>
  /** Error reported by an AG-UI tool message. */
  error?: string
  /**
   * The tools and system prompts that changed before this assistant message.
   * `chat()` writes it when the adapter has a mid-conversation channel.
   * Providers ignore it: adapters read `TextOptions.midConversationChanges`.
   */
  midConversationChange?: MidConversationChange
  /** Optional AG-UI message metadata. TanStack-owned fields live under `tanstack`. */
  metadata?: Record<string, any>
  /**
   * Completed structured output represented by this assistant message.
   * `content` remains the provider-facing JSON text; this field preserves the
   * typed UI part across persistence and message conversion.
   */
  structuredOutput?: StructuredOutputPart
  /**
   * Optional stable message id. Providers ignore it; it exists so a persisted
   * transcript can retain the streaming `messageId` and survive the
   * persist → hydrate round-trip. When present, `modelMessagesToUIMessages`
   * reuses it instead of generating a fresh id, so a hydrated message keeps the
   * same identity as its live stream — which is what lets a mid-stream reload
   * resume the SAME message bubble in place (see `@tanstack/ai-persistence`).
   */
  id?: string
  /**
   * Optional message creation timestamp. When present, message converters
   * preserve it across persist → hydrate round-trips.
   */
  createdAt?: Date
}

/**
 * Message parts - building blocks of UIMessage
 */
export interface TextPart<TMetadata = unknown> {
  type: 'text'
  content: string
  metadata?: TMetadata
}

export interface ToolCallPart<TMetadata = unknown> {
  type: 'tool-call'
  id: string
  name: string
  arguments: string // JSON string (may be incomplete)
  /**
   * Parsed tool input. Set from the parsed arguments once they are complete
   * (`state: 'input-complete'` and later). `undefined` while the raw
   * `arguments` string is still streaming, and may stay `undefined` for a call
   * that terminates in an error state — the raw `arguments` string is always
   * available as a fallback. Typed per-tool on the client `ToolCallPart` (see
   * `@tanstack/ai-client`); `unknown` on this base type.
   */
  input?: unknown
  state: ToolCallState
  /** Approval metadata if tool requires user approval */
  approval?: {
    id: string // Unique approval ID
    needsApproval: boolean // Always true if present
    approved?: boolean // User's decision (undefined until responded)
  }
  /** Tool execution output (for client tools or after approval) */
  output?: any
  /**
   * App-only metadata that the tool set with `setResultMetadata`. The model
   * never sees it. Typed per tool on the client `ToolCallPart` (see
   * `@tanstack/ai-client`); `unknown` on this base type.
   */
  resultMetadata?: unknown
  /** Provider-specific metadata that round-trips with the tool call.
   * Typed per-adapter via `TToolCallMetadata`. May follow the
   * {@link ProviderExecutedToolMetadata} convention to mark provider-executed
   * server tools (e.g. Anthropic `web_search`). */
  metadata?: TMetadata
}

export interface ToolResultPart {
  type: 'tool-result'
  id?: string
  name?: string
  toolCallId: string
  content: string | Array<ContentPart>
  state: ToolResultState
  /** Set when the user or middleware cancelled or denied the tool call; state remains `error`. */
  outcome?: ToolResultOutcome
  error?: string // Error message if state is "error"
  metadata?: Record<string, unknown>
  createdAt?: Date
}

export interface ThinkingPart {
  type: 'thinking'
  content: string
  /**
   * @deprecated Never set. The processor keeps its reasoning-step key
   * internally, so stored and reloaded parts are the same as live ones.
   */
  stepId?: string
  /**
   * The provider's opaque reasoning artefact, sent back unchanged: an
   * Anthropic signature, Anthropic redacted data, or OpenAI encrypted content.
   * TODO(#1581): rename to `encryptedValue` to match AG-UI's `ReasoningMessage`.
   * Renaming breaks stored messages, so it needs a read shim for `signature`.
   */
  signature?: string
  /**
   * The provider encrypted this thinking block (Anthropic `redacted_thinking`).
   * `content` is empty, and `signature` holds the opaque data that goes back
   * to the provider unchanged. On the AG-UI wire, the reasoning message id
   * starts with `redacted_thinking-` instead.
   */
  redacted?: boolean
}

/**
 * Frontend-only AG-UI activity. Never converted into ModelMessage input.
 * Mirrors {@link https://docs.ag-ui.com/concepts/messages | ActivityMessage}:
 * `activityType` selects a renderer; `content` is the structured payload.
 */
export interface ActivityPart extends Pick<
  AGUIActivityMessage,
  'activityType' | 'content' | 'subagentRunId'
> {
  type: 'activity'
}

/**
 * Durable sidecar row for frontend-only AG-UI activity. Never a ModelMessage.
 * `index` is the insert position in the reconstructed UI transcript.
 */
export interface ActivityRecord extends Omit<AGUIActivityMessage, 'role'> {
  index: number
}

/**
 * Recursive `Partial` — every nested field becomes optional. Used as the
 * `partial` type on a streaming structured-output part since the progressive
 * JSON parse hands back objects whose fields are only filled in as bytes
 * arrive. Defaulted in `DeepPartial<unknown>` → `unknown` so untyped parts
 * keep their existing shape.
 */
export type DeepPartial<T> =
  T extends ReadonlyArray<infer U>
    ? Array<DeepPartial<U>>
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T

/**
 * StructuredOutputPart — a typed structured response attached to the assistant
 * message that produced it. Generic over the schema-inferred data type so
 * consumers can thread `useChat({ outputSchema })`'s schema all the way down
 * to `messages[i].parts[j].data`. Defaults to `unknown` so untyped consumers
 * (e.g. internal codepaths that don't know about TSchema) keep working.
 *
 * Discriminated on `status`: checking `status === 'complete'` narrows `data`
 * to `TData`.
 */
export type StructuredOutputPart<TData = unknown> =
  | (StructuredOutputPartBase<TData> & {
      status: 'streaming' | 'error'
      /** Not set until `status === 'complete'`. */
      data?: undefined
    })
  | (StructuredOutputPartBase<TData> & {
      status: 'complete'
      /** Validated final object. */
      data: TData
    })

interface StructuredOutputPartBase<TData> {
  type: 'structured-output'
  /** Progressive parse of `raw` via parsePartialJSON — populated while streaming and after complete. */
  partial?: DeepPartial<TData>
  /** Accumulating JSON buffer. Source of truth for wire round-trip. */
  raw: string
  /** Optional chain-of-thought surfaced by reasoning models alongside the structured output. */
  reasoning?: string
  /** Populated when `status === 'error'`. */
  errorMessage?: string
}

export type SubagentStatus = 'running' | 'finished' | 'error' | 'suspended'

/**
 * One child invocation as the client sees it. AG-UI `SubagentInfo` names the
 * child; the other AG-UI fields come from its `SUBAGENT_STARTED`,
 * `SUBAGENT_FINISHED` and `SUBAGENT_ERROR` events. `id` is the AG-UI
 * `subagentRunId`. `status`, `parentRunId` and `messages` are client state the
 * spec does not model.
 */
export interface SubagentHandleData
  extends
    AGUISubagentInfo,
    Pick<
      AGUISubagentStartedEvent,
      'parentSubagentRunId' | 'parentToolCallId' | 'metadata'
    > {
  id: AGUISubagentRunId
  status: SubagentStatus
  /** The parent chat run that started this child. */
  parentRunId?: string
  /** Interrupts this child raised, while `status` is `'suspended'`. */
  interruptIds?: AGUISubagentFinishedSuspendedOutcome['interruptIds']
  messages: Array<UIMessage>
  error?: Pick<AGUISubagentErrorEvent, 'message' | 'code'>
}

export interface SubagentPart {
  type: 'subagent'
  subagent: SubagentHandleData
}

export interface UIResourcePart {
  type: 'ui-resource'
  /** The ui:// resource object in MCP-native shape — fed straight to the renderer. */
  resource: { uri: string; mimeType: string; text?: string; blob?: string }
  /** Pool prefix / config key — routes interactive calls to the right MCP server. */
  serverId?: string
  /** Links the widget to the originating tool call — correlates it with the
   *  sibling ToolCallPart/ToolResultPart in the same message. */
  toolCallId: string
  /** Server-native (unprefixed) MCP tool name whose UI this resource renders.
   *  Required by the renderer (`@mcp-ui/client`'s `AppRenderer` `toolName` prop). */
  toolName: string
  /** Reserved for future passthrough of the resource/tool `_meta.ui` (e.g. frame-size hints).
   *  Currently always `undefined` — nothing populates this field yet. */
  meta?: Record<string, unknown>
}

export type MessagePart<TData = unknown> =
  | TextPart
  | ImagePart
  | AudioPart
  | VideoPart
  | DocumentPart
  | ToolCallPart
  | ToolResultPart
  | ThinkingPart
  | ActivityPart
  | StructuredOutputPart<TData>
  | UIResourcePart
  | SubagentPart

/** Provider, wire API, and requested model of an assistant message. */
export interface MessageSource {
  provider: string
  api: string
  model: string
}

/**
 * Shape of `metadata.tanstack` on a message.
 * `createdAt` is an ISO-8601 string.
 */
export interface TanStackMessageMetadata {
  createdAt?: string
  model?: string
  source?: MessageSource
  stopReason?: 'error' | 'aborted'
  responseId?: string
  /**
   * Why the model call of this assistant message ended. A `'length'` message
   * stopped at the output limit, so its tool calls are not complete.
   */
  finishReason?: TanStackRunMetadata['finishReason']
  /** See `TanStackRunMetadata.loopStopped`. Set on the last assistant message of the run. */
  loopStopped?: boolean
  /**
   * The provider's answer items of this assistant message, in order, for a
   * same-model replay. The OpenAI Responses adapter keeps each output
   * message item's `id` and `phase` (`commentary` or `final_answer`).
   */
  responseItems?: Array<{
    id: string
    phase?: string
    /** UTF-16 text length, retaining item boundaries when adjacent text is merged. */
    textLength?: number
  }>
  /**
   * The model call of this assistant message sent a reasoning item. The
   * OpenAI Responses adapter sets it. A replay that lost that reasoning item
   * sends the message without its item ids, because the API refuses a
   * `msg_`/`fc_` item without the reasoning item that made it.
   */
  reasoningItem?: boolean
  /** Parent chat run that produced this assistant message. */
  runId?: string
  /**
   * The chat run that produced this assistant message. `withPersistence` sets
   * `id`. `reconstructChat` with `includeRuns: true` adds the finished run's
   * timings, in epoch ms.
   */
  run?: { id: string; startedAt?: number; finishedAt?: number }
  /** Card data on a child wire message. See `uiMessagesToWire`. */
  subagent?: SubagentWireInfo
  /**
   * The text that `convertMessagesToModelMessages` folded into this row from
   * subagent cards, for the model. A live chat shows the cards instead, so
   * `StreamProcessor` drops this text from a `MESSAGES_SNAPSHOT` row whose
   * message still holds its cards.
   */
  subagentText?: Array<string>
  /** Thinking signature for a `role: 'reasoning'` fan-out message. */
  signature?: string
  /** Per-tool-call provider metadata keyed by tool call id (e.g. Gemini thoughtSignature). */
  toolCallMetadata?: Record<string, unknown>
  toolResult?: {
    id?: string
    createdAt?: string
    content?: Array<ContentPart>
  }
  /** Outcome of a cancelled or denied tool result; when present, the UI state is `error`. */
  toolResultOutcome?: ToolResultOutcome
  /**
   * On a tool result whose call needed approval: the approval id and the
   * user's answer (`approved`, absent when the approval was cancelled). A
   * reload rebuilds the tool-call part's `approval` from it.
   */
  approval?: { id: string; approved?: boolean }
  /**
   * `'text'` on a tool result whose tool returned a string. Its content is
   * then that string, not JSON, so a reader keeps `'42'` as `'42'`. A result
   * without it is JSON text, or plain text that does not parse.
   *
   * `'approval'` on the reply the approval flow writes for an approved tool
   * that has not run yet: the content is that reply, not a tool output.
   * Readers trust this mark, never a `pendingExecution` key in the content.
   */
  toolResultKind?: 'text' | 'approval'
  structuredOutput?: {
    status?: 'streaming' | 'complete' | 'error'
    partial?: unknown
    data?: unknown
    raw?: string
    reasoning?: string
    errorMessage?: string
  }
  uiResources?: Array<UIResourcePart>
  /**
   * On an assistant wire row that exists only to keep the block order: the
   * id of the assistant row before it. Our server joins the two rows into
   * one message with a `blockOrder` map. See `uiMessagesToWire`.
   */
  continues?: string
}

/**
 * Shape of `metadata.tanstack` on run events.
 */
export interface TanStackRunMetadata {
  source?: MessageSource
  model?: string
  responseId?: string
  /** The answer items of this model call. See `TanStackMessageMetadata.responseItems`. */
  responseItems?: TanStackMessageMetadata['responseItems']
  /** See `TanStackMessageMetadata.reasoningItem`. */
  reasoningItem?: boolean
  finishReason?: 'stop' | 'length' | 'content_filter' | 'tool_calls' | null
  /**
   * `true` on the last `RUN_FINISHED` of a run that the agent loop stopped
   * before the model was done: `agentLoopStrategy` (for example
   * `maxIterations`) or a middleware `onShouldContinue` returned `false`
   * while tool results waited for the next model call. `finishReason` stays
   * the reason of the last model call.
   */
  loopStopped?: boolean
  /**
   * The name of the middleware that answered this model call with
   * `onBeforeModelCall`. Not set when the model answered.
   */
  answeredBy?: string
  /** TokenUsage fields that have no AG-UI `usage[]` equivalent. */
  usage?: TokenUsageLeftover
  interruptErrors?: ReadonlyArray<InterruptSubmissionError>
  threadId?: string
  runId?: string
  sessionId?: string
  index?: number
  /** On a `RUN_ERROR`. See `RunErrorEvent.retryAfterMs`. */
  retryAfterMs?: number
  /** On a `RUN_ERROR`. See `RunErrorEvent.rawText`. */
  rawText?: string
  /** On a `RUN_ERROR`. See `RunErrorEvent.errorType`. */
  errorType?: string
  /** On a `RUN_ERROR`. See `RunErrorEvent.requestId`. */
  requestId?: string
  /** On a `RUN_ERROR`. See `RunErrorEvent.status`. */
  status?: number
  state?: ToolOutputState
  /** Parsed `TOOL_CALL_END` input. Spec `TOOL_CALL_END` has no top-level `input`. */
  input?: unknown
  /** The raw tool argument string on `TOOL_CALL_END`, as the provider sent it. */
  args?: string
}

/**
 * UIMessage - Domain-specific message format optimized for building chat UIs
 * Contains parts that can be text, tool calls, or tool results. Generic over
 * the structured-output data type so `useChat({ outputSchema })`'s schema
 * narrows `parts.find(p => p.type === 'structured-output').data` on the
 * consumer side without manual casts.
 */
export interface UIMessage<TData = unknown> {
  id: string
  role: 'system' | 'user' | 'assistant' | 'activity'
  parts: Array<MessagePart<TData>>
  createdAt?: Date
  /** Optional AG-UI sender name. Converters preserve it across wire and persist. */
  name?: string
  /**
   * Optional AG-UI metadata bag. TanStack writes the `tanstack` key.
   * User keys stay at the top.
   */
  metadata?: Record<string, any>
}

export type InputModalitiesTypes = {
  inputModalities: ReadonlyArray<Modality>
  messageMetadataByModality: DefaultMessageMetadataByModality
}

/**
 * A ModelMessage with content constrained to only allow content parts
 * matching the specified input modalities.
 */
export type ConstrainedModelMessage<
  TInputModalitiesTypes extends InputModalitiesTypes,
> = Omit<ModelMessage, 'content'> & {
  content: ConstrainedContent<TInputModalitiesTypes>
}

type IsUnknown<T> = unknown extends T
  ? [T] extends [unknown]
    ? true
    : false
  : false

/**
 * The `context` field of a context-carrying object: required when `TContext`
 * is known, optional when it is `unknown`.
 */
export type RuntimeContextField<TContext> =
  IsUnknown<TContext> extends true
    ? {
        /**
         * Runtime context provided by the caller.
         *
         * This is request-local application state for tool and middleware
         * implementations, not the AG-UI `Context[]` protocol field.
         */
        context?: TContext
      }
    : {
        /**
         * Runtime context provided by the caller.
         *
         * This is request-local application state for tool and middleware
         * implementations, not the AG-UI `Context[]` protocol field.
         */
        context: TContext
      }

/**
 * Options for a single `emitCustomEvent` call, on both the tool-execution and
 * middleware contexts.
 */
export interface EmitCustomEventOptions {
  /**
   * Keep this event in the durability batch with later chunks.
   * CUSTOM events flush as soon as they are emitted, so a progress
   * indicator can render at emit time. Pass `{ batch: true }` for a
   * high-volume stream that should share appends with later output.
   * `process.stdout`, `process.stderr`, `sandbox.file`, and
   * `sandbox.file.diff` already batch.
   */
  batch?: boolean
}

/**
 * The user's answer to an `mcp_input` interrupt.
 * `resolved` carries the `payload` from `resolveInterrupt`.
 * `cancelled` means the user called `cancel()`.
 */
export type ToolInputResponse =
  | { status: 'resolved'; payload: unknown }
  | { status: 'cancelled' }

/**
 * Context passed to tool execute functions, providing capabilities like
 * emitting custom events during execution.
 */
export type ToolExecutionContext<
  TContext = unknown,
  TResultMetadata = Record<string, unknown>,
> = RuntimeContextField<TContext> & {
  /** The ID of the tool call being executed */
  toolCallId?: string
  /**
   * The thread id of the chat run. `chat()` sets it to the same value as
   * `ctx.threadId` in middleware. A tool can use it to keep its own state
   * for each conversation. It is missing when a tool runs outside a chat,
   * for example from an MCP server, WebMCP, or a direct `execute()` call.
   */
  threadId?: string
  /**
   * Abort signal for the current chat run. Aborts when the run's
   * `abortController` fires (or middleware aborts). Long-running tools —
   * e.g. MCP `callTool` — should forward this to cancel in-flight work.
   */
  abortSignal?: AbortSignal
  /**
   * The answer to the input request that this tool call raised in the
   * previous run. It is set only when the run resumes an `mcp_input`
   * interrupt for this tool call.
   */
  inputResponse?: ToolInputResponse
  /**
   * Set when the host can move this call to the background. Pass it the
   * work of the call, and race the two promises. It resolves to a short
   * note for the model when the user moves the call. The work keeps
   * running, and the host tells the model its result when it ends.
   * `chat()` does not set it: a host wraps the tool's `execute` to add it.
   * The note is a string. An object `outputSchema` rejects it. A string
   * schema, or no schema, accepts it.
   *
   * @example
   * ```ts
   * const work = runJob(args)
   * return context?.detach ? Promise.race([work, context.detach(work)]) : work
   * ```
   */
  detach?: (work: Promise<unknown>) => Promise<string>
  /**
   * The run of the call, when a host knows it. `chat()` does not set it:
   * a host such as the harness wraps the tool's `execute` to add it.
   */
  runId?: string
  /**
   * The `_meta` of the request that called the tool, when the host has
   * one. An MCP server from `@tanstack/ai-mcp` sets it to the `_meta` of
   * the `tools/call` request. `chat()` does not set it.
   *
   * @example
   * ```ts
   * const tenantId = context?.meta?.['acme.com/tenantId']
   * ```
   */
  meta?: Record<string, unknown>
  /**
   * Read a capability that a middleware of the run provided, by its
   * handle. It works like `ctx.get` in middleware and throws if the
   * capability was never provided. `chat()` sets it. It is missing when a
   * tool runs outside a chat.
   *
   * @example
   * ```ts
   * const sandbox = context?.get?.(SandboxCapability)
   * ```
   */
  get?: <TValue>(capability: Capability<TValue>) => TValue
  /**
   * Read a capability by its handle. Returns `undefined` if no middleware
   * provided it. It works like `ctx.getOptional` in middleware.
   */
  getOptional?: <TValue>(capability: Capability<TValue>) => TValue | undefined
  /**
   * Emit a custom event during tool execution.
   * Events are streamed to the client in real-time as AG-UI CUSTOM events.
   *
   * @param eventName - Name of the custom event
   * @param value - Event payload value
   * @param options - Pass `{ batch: true }` to keep this event in the
   *   durability batch instead of flushing it immediately
   *
   * @example
   * ```ts
   * const tool = toolDefinition({ ... }).server(async (args, context) => {
   *   context?.emitCustomEvent('progress', { step: 1, total: 3 })
   *   // ... do work ...
   *   context?.emitCustomEvent('progress', { step: 2, total: 3 })
   *   // ... do more work ...
   *   return result
   * })
   * ```
   */
  emitCustomEvent: (
    eventName: string,
    value: Record<string, any>,
    options?: EmitCustomEventOptions,
  ) => void
  /**
   * Emit an activity during tool execution. An activity is a message with one
   * part that the client shows, for example a progress card. Each call sends
   * one `ACTIVITY_SNAPSHOT` that replaces the activity message `id`. To update
   * the card, call it again with the same `id`.
   *
   * `chat()` sets it, and the sandbox tool bridge of the harness adapters
   * sets it too. It is missing when a tool runs from an MCP server, from
   * WebMCP, or from a direct `execute()` call. So call it as
   * `context?.emitActivity?.(definition, id, content)`.
   *
   * @param definition - The activity type, from `defineActivityType`
   * @param id - The id of the activity message
   * @param content - The content. The schema of `definition` checks it first.
   * @throws TypeError when the content fails the check
   *
   * @example
   * ```ts
   * const deployProgress = defineActivityType({
   *   activityType: 'deploy.progress',
   *   contentSchema: z.object({ step: z.number(), total: z.number() }),
   * })
   *
   * const tool = toolDefinition({ ... }).server(async (args, context) => {
   *   context?.emitActivity?.(deployProgress, 'deploy-1', { step: 1, total: 3 })
   *   // ... do work ...
   *   context?.emitActivity?.(deployProgress, 'deploy-1', { step: 2, total: 3 })
   *   return result
   * })
   * ```
   */
  emitActivity?: <TDef extends AnyActivityTypeDefinition>(
    definition: TDef,
    id: string,
    content: ActivityContentInput<TDef>,
  ) => void
  /**
   * Attach app-only metadata to the result of this tool call. It works only
   * in server tools. The model never sees it. The app reads it as
   * `part.resultMetadata`. Each call
   * merges the top-level keys into the value from earlier calls. Nested
   * values are replaced, not merged. The value must be plain JSON.
   * `resultMetadataSchema` on the tool sets the type. Without a schema,
   * the type is `Record<string, unknown>`.
   *
   * @example
   * ```ts
   * context?.setResultMetadata?.({ source: 'cache' })
   * ```
   */
  setResultMetadata?: (value: Partial<TResultMetadata>) => void
}

export type ToolExecuteFunction<
  TInput extends SchemaInput | undefined = SchemaInput,
  TOutput extends SchemaInput | undefined = SchemaInput,
  TContext = unknown,
  TResultMetadataSchema extends SchemaInput | undefined = undefined,
> = undefined extends TContext
  ? (
      args: InferSchemaType<TInput>,
      context?: ToolExecutionContext<
        TContext,
        ResultMetadataFromSchema<TResultMetadataSchema>
      >,
    ) => Promise<InferSchemaType<TOutput>> | InferSchemaType<TOutput>
  : (
      args: InferSchemaType<TInput>,
      context: ToolExecutionContext<
        TContext,
        ResultMetadataFromSchema<TResultMetadataSchema>
      >,
    ) => Promise<InferSchemaType<TOutput>> | InferSchemaType<TOutput>

/**
 * Tool/Function definition for function calling.
 *
 * Tools allow the model to interact with external systems, APIs, or perform computations.
 * The model will decide when to call tools based on the user's request and the tool descriptions.
 *
 * Tools can use any Standard JSON Schema compliant library (Zod, ArkType, Valibot, etc.)
 * or plain JSON Schema objects for runtime validation and type safety.
 *
 * @see https://platform.openai.com/docs/guides/function-calling
 * @see https://docs.anthropic.com/claude/docs/tool-use
 * @see https://standardschema.dev/json-schema
 */
export interface Tool<
  TInput extends SchemaInput | undefined = SchemaInput,
  TOutput extends SchemaInput | undefined = SchemaInput,
  TName extends string = string,
  TContext = unknown,
  TResultMetadataSchema extends SchemaInput | undefined =
    | SchemaInput
    | undefined,
> {
  /**
   * Unique name of the tool (used by the model to call it).
   *
   * Should be descriptive and follow naming conventions (e.g., snake_case or camelCase).
   * Must be unique within the tools array.
   *
   * @example "get_weather", "search_database", "sendEmail"
   */
  name: TName

  /**
   * Clear description of what the tool does.
   *
   * This is crucial - the model uses this to decide when to call the tool.
   * Be specific about what the tool does, what parameters it needs, and what it returns.
   *
   * @example "Get the current weather in a given location. Returns temperature, conditions, and forecast."
   */
  description: string

  /**
   * Schema describing the tool's input parameters.
   *
   * Can be any Standard JSON Schema compliant schema (Zod, ArkType, Valibot, etc.) or a plain JSON Schema object.
   * Defines the structure and types of arguments the tool accepts.
   * The model will generate arguments matching this schema.
   * Standard JSON Schema compliant schemas are converted to JSON Schema for LLM providers.
   *
   * @see https://standardschema.dev/json-schema
   * @see https://json-schema.org/
   *
   * @example
   * // Using Zod v4+ schema (natively supports Standard JSON Schema)
   * import { z } from 'zod';
   * z.object({
   *   location: z.string().describe("City name or coordinates"),
   *   unit: z.enum(["celsius", "fahrenheit"]).optional()
   * })
   *
   * @example
   * // Using ArkType (natively supports Standard JSON Schema)
   * import { type } from 'arktype';
   * type({
   *   location: 'string',
   *   unit: "'celsius' | 'fahrenheit'"
   * })
   *
   * @example
   * // Using plain JSON Schema
   * {
   *   type: 'object',
   *   properties: {
   *     location: { type: 'string', description: 'City name or coordinates' },
   *     unit: { type: 'string', enum: ['celsius', 'fahrenheit'] }
   *   },
   *   required: ['location']
   * }
   */
  inputSchema?: TInput

  /**
   * Optional schema for validating tool output.
   *
   * Can be any Standard JSON Schema compliant schema or a plain JSON Schema object.
   * If provided with a Standard Schema compliant schema, tool results will be validated
   * against this schema before being sent back to the model. This catches bugs in tool
   * implementations and ensures consistent output formatting.
   *
   * Note: This is client-side validation only - not sent to LLM providers.
   * Note: Plain JSON Schema output validation is not performed at runtime.
   *
   * @example
   * // Using Zod
   * z.object({
   *   temperature: z.number(),
   *   conditions: z.string(),
   *   forecast: z.array(z.string()).optional()
   * })
   */
  outputSchema?: TOutput

  /**
   * Optional schema for the app-only result metadata that the tool sets
   * with `context.setResultMetadata`. It accepts the same schemas as
   * `outputSchema`. It types the setter and the client
   * `part.resultMetadata`. The model never sees the metadata.
   */
  resultMetadataSchema?: TResultMetadataSchema

  /**
   * Optional function to execute when the model calls this tool.
   *
   * If provided, the SDK will automatically execute the function with the model's arguments
   * and feed the result back to the model. This enables autonomous tool use loops.
   *
   * Can return any value - will be automatically stringified if needed.
   *
   * @param args - The arguments parsed from the model's tool call (validated against inputSchema)
   * @returns Result to send back to the model (validated against outputSchema if provided)
   *
   * @example
   * execute: async (args) => {
   *   const weather = await fetchWeather(args.location);
   *   return weather; // Can return object or string
   * }
   */
  execute?:
    | ToolExecuteFunction<TInput, TOutput, TContext, TResultMetadataSchema>
    | undefined

  /** If true, tool execution requires user approval before running. Works with both server and client tools. */
  needsApproval?: boolean

  /** If true, this tool is lazy and will only be sent to the LLM after being discovered via the lazy tool discovery mechanism. Works with both chat() (the synthetic discovery tool) and Code Mode (kept out of the system prompt and revealed via discover_tools). */
  lazy?: boolean

  /**
   * Whether a host may run this tool again after a crash cut the run
   * between the call and its result. `'safe'` runs it again. Omit the
   * field, or set `'never'`, when a second run is not safe. The host
   * writes the model note. `chat()` does not read this field.
   */
  replay?: 'safe' | 'never'

  /** Additional metadata for adapters or custom extensions */
  metadata?: Record<string, any> | undefined

  /**
   * Author-declared, field-level projection policy for this tool's message
   * projection. `chat()` in core does not read it (same posture as `replay`);
   * `@tanstack/ai-optimize` reads it to truncate adorned fields in the model
   * projection only. See {@link ToolContextPolicy}.
   */
  context?: ToolContextPolicy
}

/**
 * Configuration for the lazy-tool discovery catalog, shared by chat() and
 * Code Mode. Optional in both. A tool marked `lazy: true` starts discovery.
 * `includeDescription` tunes the catalog text. `catalog: 'search'` lists no
 * names, and the model finds tools with a query. The post-discovery payload
 * always returns the full description and schema.
 */
export interface LazyToolsConfig {
  /**
   * How much of each lazy tool's description appears in the pre-discovery
   * catalog (the names list shown before the model discovers the tool).
   * @default 'none'
   */
  includeDescription?: 'full' | 'first-sentence' | 'none'
  /**
   * How the model finds lazy tools.
   * - 'names' (default): the catalog lists every lazy tool.
   * - 'search': the catalog lists no tools. The model passes a `query` to the
   *   discovery tool and gets the best matches back. Use it when there are
   *   many lazy tools, because each listed name costs prompt tokens on every
   *   request. `includeDescription` has no effect in this mode.
   * @default 'names'
   */
  catalog?: 'names' | 'search'
}

export type AnyTool = Omit<Tool<any, any, any, any>, 'execute'> & {
  execute?: ((args: any, context?: any) => any) | undefined
}

export interface ToolConfig {
  [key: string]: Tool
}

/**
 * Structured output format specification.
 *
 * Constrains the model's output to match a specific JSON structure.
 * Useful for extracting structured data, form filling, or ensuring consistent response formats.
 *
 * @see https://platform.openai.com/docs/guides/structured-outputs
 * @see https://sdk.vercel.ai/docs/ai-sdk-core/structured-outputs
 *
 * @template TData - TypeScript type of the expected data structure (for type safety)
 */
export interface ResponseFormat<TData = any> {
  /**
   * Type of structured output.
   *
   * - "json_object": Forces the model to output valid JSON (any structure)
   * - "json_schema": Validates output against a provided JSON Schema (strict structure)
   *
   * @see https://platform.openai.com/docs/api-reference/chat/create#chat-create-response_format
   */
  type: 'json_object' | 'json_schema'

  /**
   * JSON schema specification (required when type is "json_schema").
   *
   * Defines the exact structure the model's output must conform to.
   * OpenAI's structured outputs will guarantee the output matches this schema.
   */
  json_schema?: {
    /**
     * Unique name for the schema.
     *
     * Used to identify the schema in logs and debugging.
     * Should be descriptive (e.g., "user_profile", "search_results").
     */
    name: string

    /**
     * Optional description of what the schema represents.
     *
     * Helps document the purpose of this structured output.
     *
     * @example "User profile information including name, email, and preferences"
     */
    description?: string

    /**
     * JSON Schema definition for the expected output structure.
     *
     * Must be a valid JSON Schema (draft 2020-12 or compatible).
     * The model's output will be validated against this schema.
     *
     * @see https://json-schema.org/
     *
     * @example
     * {
     *   type: "object",
     *   properties: {
     *     name: { type: "string" },
     *     age: { type: "number" },
     *     email: { type: "string", format: "email" }
     *   },
     *   required: ["name", "email"],
     *   additionalProperties: false
     * }
     */
    schema: Record<string, any>

    /**
     * Whether to enforce strict schema validation.
     *
     * When true (recommended), the model guarantees output will match the schema exactly.
     * When false, the model will "best effort" match the schema.
     *
     * Default: true (for providers that support it)
     *
     * @see https://platform.openai.com/docs/guides/structured-outputs#strict-mode
     */
    strict?: boolean
  }

  /**
   * Type-only property to carry the inferred data type.
   *
   * This is never set at runtime - it only exists for TypeScript type inference.
   * Allows the SDK to know what type to expect when parsing the response.
   *
   * @internal
   */
  __data?: TData
}

/**
 * State passed to agent loop strategy for determining whether to continue
 */
export interface AgentLoopState {
  /** Current iteration count (0-indexed). One iteration = one model turn. */
  iterationCount: number
  /** Current messages array */
  messages: Array<ModelMessage>
  /** Finish reason from the last response */
  finishReason: string | null
  /**
   * Cumulative tool calls counted so far in this run (model-emitted during the
   * agent loop, including ones skipped by middleware, and pending tools from
   * the inbound message list when resumed). Not a recount of full message
   * history; not model turns.
   */
  toolCallCount: number
  /**
   * Tool calls in the most recent batch — a live model turn or a
   * pending/resume batch (0 when the last phase produced no tool calls).
   */
  lastTurnToolCallCount: number
}

/**
 * Strategy function that determines whether the agent loop should continue
 *
 * @param state - Current state of the agent loop
 * @returns true to continue looping, false to stop
 *
 * @example
 * ```typescript
 * // Continue for up to 5 iterations (model turns, not tool calls)
 * const strategy: AgentLoopStrategy = ({ iterationCount }) => iterationCount < 5;
 * // Cap total tool calls across the run (or use middleware onShouldContinue)
 * const byTools: AgentLoopStrategy = ({ toolCallCount }) => toolCallCount < 20;
 * ```
 */
export type AgentLoopStrategy = (state: AgentLoopState) => boolean

/**
 * How the model uses the tools of a call.
 * - `'auto'`: the model decides.
 * - `'none'`: the model calls no tool.
 * - `'required'`: the model must call a tool.
 * - `{ type: 'tool', name }`: the model must call that tool.
 *
 * `TName` is the names of the tools of the call, for editor suggestions. Any
 * other string is also allowed, for example a provider tool or a lazy tool.
 */
export type ToolChoice<TName extends string = string> =
  | 'auto'
  | 'none'
  | 'required'
  // `string & {}` keeps the `TName` literals as suggestions.
  | { type: 'tool'; name: TName | (string & {}) }

/**
 * How long the provider keeps the cached start of a request.
 * `'none'` turns automatic prompt caching off.
 */
export type PromptCacheRetention = 'none' | 'short' | 'long'

/**
 * The `promptCache` option of `chat()`: a retention, or an object with a
 * retention and a cache key.
 */
export type PromptCacheOptions =
  | PromptCacheRetention
  | { retention?: PromptCacheRetention; key?: string }

/** What chat() gives the adapter. */
export interface ResolvedPromptCache {
  retention: PromptCacheRetention
  key?: string
}

/**
 * Wraps the fetch of a model call. It gets the next fetch and gives back a
 * new fetch. A wrapper can change the URL, the headers, the request, or the
 * response.
 */
export type FetchWrapper = (next: typeof fetch) => typeof fetch

/**
 * What a `repairToolInput` function gets: a tool input that failed the check.
 */
export interface ToolInputRepairContext {
  /** The tool the model called. */
  tool: AnyTool
  /** The call, with its id and the raw arguments text. */
  toolCall: ToolCall
  /** The input that failed, after approval edits and middleware. */
  input: unknown
  /** The validation error. A Standard Schema error also has `issues`. */
  error: Error
}

/**
 * Options passed into the SDK and further piped to the AI provider.
 */
export interface TextOptions<
  TProviderOptionsSuperset extends Record<string, any> = Record<string, any>,
  TProviderOptionsForModel = TProviderOptionsSuperset,
  TContext = unknown,
> {
  model: string
  messages: Array<ModelMessage>
  tools?: Array<AnyTool> | undefined
  /**
   * Runtime context provided by the caller and passed to middleware and
   * server-side tool implementations.
   */
  context?: TContext
  /**
   * System prompts to include with the request.
   *
   * Accepts plain strings (the common case) or `{ content, metadata }`
   * objects that let providers attach typed metadata (e.g. Anthropic
   * `cache_control` for prompt caching) per prompt. At the chat call site
   * the adapter narrows `metadata`'s type via `~types['systemPromptMetadata']`
   * — providers that don't declare one default to `never`, which makes the
   * field carry no meaningful value (TypeScript will only accept
   * `undefined` there). Provider-foreign metadata that reaches an adapter
   * via JS / `as any` is silently dropped, never written to the wire.
   *
   * @see SystemPrompt
   */
  systemPrompts?: Array<SystemPrompt>
  agentLoopStrategy?: AgentLoopStrategy
  /**
   * How the server tools of one model turn run. `'parallel'` (the default)
   * starts them together, and `'sequential'` runs them one at a time.
   * With `'sequential'`, a call that waits holds the later calls of that
   * turn until it finishes.
   */
  toolExecution?: 'parallel' | 'sequential'
  /**
   * How a tool input that fails the final check is repaired. By default,
   * common model mistakes such as `"5"` for a number are repaired against the
   * schema. `false` turns the repair off. A function replaces the built-in
   * repair: it returns the input to check again, or `undefined` to send the
   * validation error to the model.
   */
  repairToolInput?:
    | false
    | ((context: ToolInputRepairContext) => unknown | Promise<unknown>)
  /**
   * Retry a model call when the provider error has a wait time (usually a
   * 429). `chat()` waits for the `retryAfterMs` time of the `RUN_ERROR`, then
   * calls the model again. It retries only when the wait time is at most
   * `maxWaitMs` and the call has streamed no output yet. The structured-output
   * call is not retried. Off by default.
   */
  retry?: {
    /**
     * Extra model calls after the first, for each model call of the run. `0`
     * means no retry. The provider SDK does its own retries first, from the
     * `maxRetries` of the adapter config.
     */
    maxRetries: number
    /** Longest wait time to accept, in milliseconds. Default 60 000. */
    maxWaitMs?: number
  }
  /**
   * Optional configuration for lazy-tool discovery (tools marked `lazy: true`).
   * `includeDescription` tunes the catalog text. `catalog: 'search'` lists no
   * names. The default lists every lazy name.
   */
  lazyToolsConfig?: LazyToolsConfig
  /**
   * Observability metadata attached to this call. Surfaced to middleware,
   * devtools, and the event client; values may be arbitrarily structured
   * (objects, arrays). Adapters never forward this field onto the provider
   * wire request.
   *
   * To send provider-side request metadata, use the provider's
   * `modelOptions` field instead, where the provider supports one (e.g.
   * OpenAI's and OpenRouter's `metadata` are both Record<string, string>).
   */
  metadata?: Record<string, any> | undefined
  modelOptions?: TProviderOptionsForModel
  /**
   * How hard the model thinks, normalized by `chat()`. `undefined`: the user
   * did not ask, so the adapter sends nothing and the provider default applies.
   * The adapter clamps the level to the model's levels and writes its own
   * wire field.
   */
  reasoning?: ReasoningRequest
  request?: Request | RequestInit

  /**
   * Schema for structured output.
   *
   * **Two distinct use sites:**
   *
   * 1. **User-facing (activity layer):** accepts any
   *    {@link SchemaInput} — Zod, ArkType, Valibot, or a raw JSON Schema.
   *    The activity layer converts to JSON Schema before handing off.
   *
   * 2. **Adapter-facing (`chatStream` call):** the engine populates this with
   *    a pre-converted JSON Schema **only** when the adapter declared
   *    `supportsCombinedToolsAndSchema(modelOptions) === true`. The adapter
   *    should then wire the schema into the upstream request (e.g.
   *    `response_format: { type: 'json_schema', ... }`, `text.format`,
   *    `output_format`, `--json-schema`) alongside any `tools`.
   *
   *    How the engine then takes the object depends on
   *    `combinedStructuredOutputSource()`:
   *    - `'text'` (default): the final-turn assistant text is the JSON.
   *    - `'event'`: the adapter emits `structured-output.complete` during
   *      `chatStream`. Accumulated prose is not parsed.
   *
   *    Adapters that did NOT declare the capability never see this field
   *    populated — the engine instead invokes `structuredOutput` /
   *    `structuredOutputStream` after the agent loop.
   */
  outputSchema?: SchemaInput
  /**
   * AbortController for request cancellation.
   *
   * Allows you to cancel an in-progress request using an AbortController.
   * Composed with {@link timeout} when both are provided; the first abort wins.
   *
   * @example
   * const abortController = new AbortController();
   * await chat({ ..., abortController });
   *
   * @see https://developer.mozilla.org/en-US/docs/Web/API/AbortController
   */
  abortController?: AbortController

  /**
   * Maximum total duration of one `chat()` invocation in milliseconds.
   * No default — omit for unlimited wait.
   * Composed with {@link abortController}; the first abort wins and keeps its
   * reason. A timeout rejects with a `TimeoutError` and routes to middleware
   * `onAbort` rather than `onError`.
   */
  timeout?: number

  /**
   * Internal logger threaded from the chat entry point. Adapter implementations
   * must call `logger.request()` before SDK calls, `logger.provider()` for each
   * chunk received, and `logger.errors()` in catch blocks.
   */
  logger: InternalLogger

  /**
   * Thread ID for AG-UI protocol run correlation. Required. It is used in
   * RunStartedEvent and RunFinishedEvent.
   */
  threadId: string
  /**
   * Automatic prompt caching for this request. `chat()` sets it. When it is
   * absent, the adapter adds no automatic cache fields.
   */
  promptCache?: ResolvedPromptCache
  /**
   * Run ID for AG-UI protocol run correlation.
   * When provided, this will be used in RunStartedEvent and RunFinishedEvent.
   * If not provided, a unique ID will be generated.
   */
  runId?: string
  /**
   * Parent run ID for AG-UI protocol nested run correlation.
   * Surfaced for observability/middleware; not consumed by the LLM call.
   */
  parentRunId?: string
  /**
   * How the model uses the tools of this request. `chat()` sets it only when
   * the request has tools. A provider value in `modelOptions` wins over it.
   */
  toolChoice?: ToolChoice
  /**
   * Wraps the fetch of this request. The engine composes the `chat()` option
   * and the middleware wrappers into one function. An adapter that supports
   * it calls `wrapFetch(baseFetch)` and sends the request with the result.
   */
  wrapFetch?: FetchWrapper
  /**
   * The tools and system prompts that changed between model calls. The
   * engine sets it only when `adapter.midConversationChannels` has a channel
   * that is on. `tools` and `systemPrompts` stay the full current lists, so
   * an adapter that ignores this field sends the same request as before.
   * Adapters resolve it with `splitMidConversationChanges`.
   */
  midConversationChanges?: MidConversationChanges
  /**
   * AG-UI subagent run id when this chat runs as a child of another run.
   * A child `chat()` passes `ctx.subagentRunId`. Middleware reads it as
   * `ctx.subagentRunId`. Absent on a top-level run.
   */
  subagentRunId?: string
  /**
   * The agent name when this chat runs as a subagent. Middleware reads it as
   * `ctx.subagentName`.
   */
  subagentName?: string
  /**
   * The subagentRunId of the child that started this one, for a nested child.
   * Middleware reads it as `ctx.parentSubagentRunId`.
   */
  parentSubagentRunId?: string

  /** Application state mirrored in a STATE_SNAPSHOT before an interrupt terminal. */
  state?: unknown

  /**
   * AG-UI interrupt resume responses supplied by the client on a follow-up run.
   * A first-party generic item carries the original request in `metadata`.
   */
  resume?: Array<RunAgentResumeItem>

  /**
   * Middleware capability context for this run. The engine populates it with
   * the live middleware context so harness adapters that declare
   * `requires: [SomeCapability]` can read provided capabilities from inside
   * `chatStream` — e.g. `getSandbox(options.capabilities)`. Capabilities are
   * provisioned by middleware `setup` before the adapter runs. Undefined for
   * direct adapter usage outside the chat engine.
   */
  capabilities?: CapabilityContext

  /**
   * Client approval decisions for this run, keyed by approval id. The engine
   * populates this from approvals carried on the incoming messages. Harness
   * adapters consult it to resolve `ask`-policy permission requests (the agent
   * pauses on a risky action; the client re-runs with a decision recorded
   * here). Undefined for direct adapter usage outside the chat engine.
   */
  approvals?: ReadonlyMap<string, boolean>
}

/** What `TextAdapter.compact` receives. */
export interface TextCompactOptions {
  /** The history to compact. */
  messages: Array<ModelMessage>
  model: string
  signal?: AbortSignal
  /** Wraps the fetch of the compaction request. */
  wrapFetch?: FetchWrapper
  /** The system prompts of the chat call. */
  systemPrompts?: Array<SystemPrompt>
  /**
   * The tools of the chat call. The provider reads the definitions.
   * The compaction call does not run a tool.
   */
  tools?: Array<AnyTool>
  /** Provider model options of the chat call, including `max_tokens`. */
  modelOptions?: Record<string, unknown>
  /** How hard the model thinks on the chat call. */
  reasoning?: ReasoningRequest
  /** Report the token usage of the compaction call. */
  addUsage?: (usage: TokenUsage) => void
}

// ============================================================================
// AG-UI Protocol Event Types
// ============================================================================

/**
 * Re-export EventType enum from @ag-ui/core for use in event creation.
 * Use `EventType.RUN_STARTED` etc. when constructing event objects.
 */
export { EventType } from '@ag-ui/core'

/**
 * Base structure for AG-UI events.
 * Extends @ag-ui/core BaseEvent. TanStack extras ride in `metadata`.
 *
 * @ag-ui/core provides: `type`, `timestamp?`, `rawEvent?`
 */
export interface BaseAGUIEvent extends AGUIBaseEvent {
  metadata?: Record<string, any>
}

// ============================================================================
// AG-UI Event Interfaces
// ============================================================================

/**
 * Emitted when a run starts.
 * This is the first event in any streaming response.
 *
 * @ag-ui/core provides: `threadId`, `runId`, `parentRunId?`, `input?`
 */
export interface RunStartedEvent extends AGUIRunStartedEvent {}

// Re-export the canonical usage types (defined in `@tanstack/ai-event-client`)
// so `@tanstack/ai` consumers keep importing them from here unchanged.
export type {
  BilledUsage,
  BillingUnit,
  CompletionTokensDetails,
  PromptTokensDetails,
  ProviderUsageDetails,
  TokenUsage,
  UsageCostBreakdown,
}

export type Interrupt = AGUIInterrupt

export type RunFinishedOutcome = AGUIRunFinishedOutcome

export type RunAgentResumeItem = AGUIResumeEntry & {
  /** AG-UI resume metadata. First-party generic requests ride here. */
  metadata?: Record<string, unknown>
}

/**
 * Emitted when a run completes successfully.
 *
 * @ag-ui/core provides: `threadId`, `runId`, `result?`, `outcome?`
 * Spec `usage[]` is provider/model token counts. TanStack leftovers live in
 * `metadata.tanstack`.
 */
export interface RunFinishedEvent extends Pick<
  AGUIRunFinishedEvent,
  'threadId' | 'runId' | 'result' | 'outcome' | 'timestamp' | 'rawEvent'
> {
  type: EventType.RUN_FINISHED
  usage?: Array<SpecTokenUsage> | TokenUsage
  /** Restored on the client from `metadata.tanstack`. */
  model?: string
  /** Provider generation ID. Restored from `metadata.tanstack`. */
  responseId?: string
  /** Restored on the client from `metadata.tanstack`. */
  finishReason?: 'stop' | 'length' | 'content_filter' | 'tool_calls' | null
  metadata?: { tanstack?: TanStackRunMetadata } & Record<string, any>
}

/**
 * Emitted when an error occurs during a run.
 *
 * @ag-ui/core provides: `message`, `code?`
 * Spec `usage[]` is provider/model token counts. Interrupt errors live in
 * `metadata.tanstack.interruptErrors`.
 */
export interface RunErrorEvent extends Pick<
  AGUIRunErrorEvent,
  'message' | 'code' | 'timestamp' | 'rawEvent'
> {
  type: EventType.RUN_ERROR
  usage?: Array<SpecTokenUsage> | TokenUsage
  /** Restored on the client from `metadata.tanstack`. */
  threadId?: string
  /** Restored on the client from `metadata.tanstack`. */
  runId?: string
  /** Restored on the client from `metadata.tanstack`. */
  model?: string
  /** Nested payload kept for in-process / durability consumers. */
  error?: { message: string; code?: string }
  /**
   * The model text of a failed structured output: JSON that did not parse,
   * or a value that failed the `outputSchema` check. `chat()` moves it to
   * `metadata.tanstack.rawText`.
   */
  rawText?: string
  /**
   * How long the provider asks you to wait before a retry, in milliseconds.
   * Adapters read it from the `retry-after-ms` or `retry-after` header.
   * `chat()` moves it to `metadata.tanstack.retryAfterMs`. A rejected
   * `chat({ stream: false })` or `chat({ outputSchema })` copies it onto
   * the thrown error.
   */
  retryAfterMs?: number
  /**
   * The provider's error type, for example `overloaded_error` or
   * `rate_limit_exceeded`. A string of at most 128 characters.
   * `chat()` moves it to `metadata.tanstack.errorType`.
   */
  errorType?: string
  /**
   * The provider's request id, from the SDK error or the `request-id` /
   * `x-request-id` header. Give it to the provider's support.
   * `chat()` moves it to `metadata.tanstack.requestId`.
   */
  requestId?: string
  /**
   * HTTP status of the provider response, for example `429`, when the SDK
   * error has a numeric `status`. `code` is the provider code when the body
   * has one, and the status only when it does not. `chat()` moves this to
   * `metadata.tanstack.status`. A rejected `chat({ stream: false })` or
   * `chat({ outputSchema })` copies it onto the thrown error.
   */
  status?: number
  metadata?: { tanstack?: TanStackRunMetadata } & Record<string, any>
}

/**
 * Emitted when a text message starts.
 *
 * @ag-ui/core provides: `messageId`, `role?`, `name?`
 */
export interface TextMessageStartEvent extends AGUITextMessageStartEvent {}

/**
 * Emitted when text content is generated (streaming tokens).
 *
 * @ag-ui/core provides: `messageId`, `delta`
 */
export interface TextMessageContentEvent extends AGUITextMessageContentEvent {}

/**
 * Emitted when a text message completes.
 *
 * @ag-ui/core provides: `messageId`
 */
export interface TextMessageEndEvent extends AGUITextMessageEndEvent {}

/**
 * Emitted when a tool call starts.
 *
 * @ag-ui/core provides: `toolCallId`, `toolCallName`, `parentMessageId?`,
 * `subagentRunId?`
 */
export interface ToolCallStartEvent extends Omit<
  AGUIToolCallStartEvent,
  'type'
> {
  type: 'TOOL_CALL_START'
  /** Provider-specific metadata to carry into the ToolCall. */
  metadata?: Record<string, any>
}

/**
 * Emitted when tool call arguments are streaming.
 *
 * @ag-ui/core provides: `toolCallId`, `delta`
 */
export interface ToolCallArgsEvent extends AGUIToolCallArgsEvent {}

/**
 * Emitted when a tool call completes.
 *
 * @ag-ui/core provides: `toolCallId`, `subagentRunId?`
 */
export interface ToolCallEndEvent extends Omit<AGUIToolCallEndEvent, 'type'> {
  type: 'TOOL_CALL_END'
  /** Parsed tool arguments when the adapter already parsed them. */
  input?: unknown
  metadata?: Record<string, any>
}

/**
 * Emitted when a tool call result is available.
 *
 * @ag-ui/core provides: `messageId`, `toolCallId`, `content`, `role?`
 */
export interface ToolCallResultEvent extends AGUIToolCallResultEvent {}

/**
 * Emitted when a thinking/reasoning step starts.
 *
 * @ag-ui/core provides: `stepName`
 */
export interface StepStartedEvent extends AGUIStepStartedEvent {}

/**
 * Emitted when a thinking/reasoning step finishes.
 *
 * @ag-ui/core provides: `stepName`
 */
export interface StepFinishedEvent extends AGUIStepFinishedEvent {}

/**
 * Emitted to provide a snapshot of all messages in a conversation.
 *
 * Unlike StateSnapshot (which carries arbitrary application state),
 * MessagesSnapshot specifically delivers the conversation transcript.
 *
 * @ag-ui/core provides: `messages` (as @ag-ui/core Message[])
 *
 * Note: The `messages` field uses the @ag-ui/core Message type.
 * Use converters to transform to/from TanStack UIMessage format.
 */
export interface MessagesSnapshotEvent extends AGUIMessagesSnapshotEvent {}

/**
 * Emitted to provide a full state snapshot.
 *
 * @ag-ui/core provides: `snapshot` (any)
 */
export interface StateSnapshotEvent extends AGUIStateSnapshotEvent {}

/**
 * Emitted to provide an incremental state update.
 *
 * @ag-ui/core provides: `delta` (any[] - JSON Patch RFC 6902)
 */
export interface StateDeltaEvent extends AGUIStateDeltaEvent {}

/**
 * Custom event for extensibility.
 *
 * @ag-ui/core provides: `name`, `value`, `subagentRunId?`
 */
export interface CustomEvent extends Omit<AGUICustomEvent, 'type'> {
  type: 'CUSTOM'
  metadata?: Record<string, any>
}

/**
 * Final event of a streaming structured-output run. Carries the validated
 * `object` (typed as `T` after the orchestrator runs Standard Schema parsing),
 * the `raw` JSON text that produced it, and — for thinking/reasoning models —
 * the accumulated reasoning text. Adapters emit this with `T = unknown`; the
 * chat orchestrator narrows to the schema's inferred type after validation.
 *
 * `reasoning` is `undefined` when the model produced none (most non-thinking
 * models) and when the underlying adapter doesn't expose reasoning streams.
 *
 * `name` is a string literal so consumers can narrow directly:
 *
 * ```ts
 * if (chunk.type === 'CUSTOM' && chunk.name === 'structured-output.complete') {
 *   chunk.value.object // typed as T
 * }
 * ```
 */
export interface StructuredOutputCompleteEvent<
  T = unknown,
> extends CustomEvent {
  name: 'structured-output.complete'
  value: { object: T; raw: string; reasoning?: string }
}

/**
 * Emitted at the start of a streaming structured-output run, before the JSON
 * deltas. Tells consumers that the upcoming `TEXT_MESSAGE_CONTENT` deltas
 * belong to a structured response so they can route those bytes into a
 * `StructuredOutputPart` instead of building a `TextPart`. Carries the
 * `messageId` the deltas will be tagged with so the routing decision can be
 * made per-message rather than globally.
 */
export interface StructuredOutputStartEvent extends CustomEvent {
  name: 'structured-output.start'
  value: { messageId: string }
}

/** Emitted when an MCP tool returns a ui:// resource (MCP Apps). Reconciled into
 *  a UIResourcePart on the assistant UIMessage. Never enters model input. */
export interface UIResourceEvent extends CustomEvent {
  name: 'ui-resource'
  value: {
    resource: UIResourcePart['resource']
    serverId?: string
    toolCallId: string
    toolName: string
    meta?: Record<string, unknown>
  }
}

// ── Sandbox events ──────────────────────────────────────────────────────────
export interface SandboxFileCustomEvent extends CustomEvent {
  name: 'sandbox.file'
  value: {
    type: 'create' | 'change' | 'delete'
    path: string
    timestamp: number
  }
}
export interface SandboxFileDiffEvent extends CustomEvent {
  name: 'sandbox.file.diff'
  value: { path: string; diff: string }
}
/**
 * `withSandbox` sends this before it creates or resumes the sandbox.
 *
 * @deprecated Use the `sandbox.status` activity (`sandboxStatusActivity`)
 * with the status `'starting'`. This event is still sent.
 */
export interface SandboxStartingEvent extends CustomEvent {
  name: 'sandbox.starting'
  value: { provider: string }
}
/**
 * `withSandbox` sends this after it creates a new sandbox.
 *
 * @deprecated Use the `sandbox.status` activity (`sandboxStatusActivity`)
 * with the status `'ready'` and `resumed: false`. This event is still sent.
 */
export interface SandboxCreatedEvent extends CustomEvent {
  name: 'sandbox.created'
  value: { sandboxId: string; provider: string }
}
/**
 * `withSandbox` sends this after it resumes an existing sandbox.
 *
 * @deprecated Use the `sandbox.status` activity (`sandboxStatusActivity`)
 * with the status `'ready'` and `resumed: true`. This event is still sent.
 */
export interface SandboxResumedEvent extends CustomEvent {
  name: 'sandbox.resumed'
  value: { sandboxId: string; provider: string }
}

// ── Harness events ──────────────────────────────────────────────────────────
export interface FileChangedEvent extends CustomEvent {
  name: 'file.changed'
  value: { path: string; diff: string }
}
export interface SessionIdEvent extends CustomEvent {
  name: `${string}.session-id`
  value: { sessionId: string }
}
/**
 * A message Claude Code added to the conversation itself (`isSynthetic` in its
 * stream), such as the body of a Skill the model loaded, which comes after the
 * Skill call's TOOL_CALL_RESULT. It names no tool call. `content` is the
 * message content as the CLI sent it.
 */
export interface ClaudeCodeSyntheticMessageEvent extends CustomEvent {
  name: 'claude-code.synthetic-message'
  value: {
    content: string | Array<{ type: string; [key: string]: unknown }>
  }
}

// ── Code-mode events ────────────────────────────────────────────────────────
export interface CodeModeExecutionStartedEvent extends CustomEvent {
  name: 'code_mode:execution_started'
  value: { timestamp: number; codeLength: number }
}
export interface CodeModeConsoleEvent extends CustomEvent {
  name: 'code_mode:console'
  value: {
    level: 'log' | 'warn' | 'error' | 'info'
    message: string
    timestamp: number
  }
}
export interface CodeModeExternalCallEvent extends CustomEvent {
  name: 'code_mode:external_call'
  value: { function: string; args: unknown; timestamp: number }
}
export interface CodeModeExternalResultEvent extends CustomEvent {
  name: 'code_mode:external_result'
  value: { function: string; result: unknown; duration: number }
}
export interface CodeModeExternalErrorEvent extends CustomEvent {
  name: 'code_mode:external_error'
  value: { function: string; error: string; duration: number }
}
export interface CodeModeSnippetCallEvent extends CustomEvent {
  name: 'code_mode:snippet_call'
  value: { snippet: string; input: unknown; timestamp: number }
}
export interface CodeModeSnippetResultEvent extends CustomEvent {
  name: 'code_mode:snippet_result'
  value: {
    snippet: string
    result: unknown
    duration: number
    timestamp: number
  }
}
export interface CodeModeSnippetErrorEvent extends CustomEvent {
  name: 'code_mode:snippet_error'
  value: { snippet: string; error: string; duration: number; timestamp: number }
}
export interface SnippetRegisteredEvent extends CustomEvent {
  name: 'snippet:registered'
  value: { id: string; name: string; description: string; timestamp: number }
}

/**
 * Every CUSTOM event TanStack AI itself emits, as a discriminated union on
 * `name`. User-emitted custom events (via `emitCustomEvent` with a custom name)
 * are intentionally absent — they still flow at runtime.
 */
export type KnownCustomEvent =
  | SandboxFileCustomEvent
  | SandboxFileDiffEvent
  | SandboxStartingEvent
  | SandboxCreatedEvent
  | SandboxResumedEvent
  | FileChangedEvent
  | SessionIdEvent
  | ClaudeCodeSyntheticMessageEvent
  | CodeModeExecutionStartedEvent
  | CodeModeConsoleEvent
  | CodeModeExternalCallEvent
  | CodeModeExternalResultEvent
  | CodeModeExternalErrorEvent
  | CodeModeSnippetCallEvent
  | CodeModeSnippetResultEvent
  | CodeModeSnippetErrorEvent
  | SnippetRegisteredEvent
  | StructuredOutputStartEvent
  | StructuredOutputCompleteEvent
  | UIResourceEvent

/** The default chat streaming result: standard chunks plus every typed
 *  framework CUSTOM event, with the `value: any` catch-all excluded so
 *  literal-`name` narrowing types `value`. User-emitted custom names are typed
 *  out (still flow at runtime — branch outside the name narrows or cast). */
export type ChatStream = AsyncIterable<
  Exclude<StreamChunk, CustomEvent> | KnownCustomEvent
>

/**
 * Public type for streams returned by `chat({ outputSchema, stream: true })`.
 *
 * Yields all standard `StreamChunk` lifecycle events plus the typed
 * structured-output `CUSTOM` event emitted through this path:
 * - `structured-output.complete` — terminal event with typed `value.object: T`
 *
 * User-actionable waits, such as tool approval and client tool input, are
 * represented by `RUN_FINISHED.outcome.type === 'interrupt'`.
 *
 * Each variant has a literal `name`, so a single discriminated narrow gives
 * you a typed `value` with no helper or cast:
 *
 * ```ts
 * for await (const chunk of stream) {
 *   if (chunk.type === 'CUSTOM' && chunk.name === 'structured-output.complete') {
 *     chunk.value.object // typed as T
 *   }
 * }
 * ```
 *
 * Caveat: tools can emit arbitrary user-defined custom events via the
 * `emitCustomEvent(name, value)` context API. Those flow through this stream
 * at runtime but are intentionally absent from this type — including a bare
 * `CustomEvent` (whose `value: any` would poison the union) would collapse
 * `chunk.value` back to `any` after the narrow. If you rely on
 * `emitCustomEvent` plus `outputSchema + stream: true`, branch on `CUSTOM`
 * outside the literal-`name` narrows or cast explicitly.
 */
export type StructuredOutputStream<T = unknown> = AsyncIterable<
  | Exclude<StreamChunk, CustomEvent>
  | StructuredOutputStartEvent
  | StructuredOutputCompleteEvent<T>
>

// ============================================================================
// AG-UI Reasoning Event Interfaces
// ============================================================================

/**
 * Emitted when reasoning starts for a message.
 *
 * @ag-ui/core provides: `messageId`
 */
export interface ReasoningStartEvent extends AGUIReasoningStartEvent {}

/**
 * Emitted when a reasoning message starts.
 *
 * @ag-ui/core provides: `messageId`, `role` ("reasoning")
 */
export interface ReasoningMessageStartEvent extends AGUIReasoningMessageStartEvent {}

/**
 * Emitted when reasoning message content is generated.
 *
 * @ag-ui/core provides: `messageId`, `delta`
 */
export interface ReasoningMessageContentEvent extends AGUIReasoningMessageContentEvent {}

/**
 * Emitted when a reasoning message ends.
 *
 * @ag-ui/core provides: `messageId`
 */
export interface ReasoningMessageEndEvent extends AGUIReasoningMessageEndEvent {}

/**
 * Emitted when reasoning ends for a message.
 *
 * @ag-ui/core provides: `messageId`
 */
export interface ReasoningEndEvent extends AGUIReasoningEndEvent {}

/**
 * Emitted for encrypted reasoning values.
 *
 * @ag-ui/core provides: `subtype`, `entityId`, `encryptedValue`
 */
export interface ReasoningEncryptedValueEvent extends AGUIReasoningEncryptedValueEvent {}

/**
 * Full activity state for an `ActivityMessage`.
 *
 * @ag-ui/core provides: `messageId`, `activityType`, `content`, `replace?`,
 * `metadata?`, `subagentRunId?`. When `replace` is omitted it means `true`.
 */
export interface ActivitySnapshotEvent extends Omit<
  AGUIActivitySnapshotEvent,
  'type'
> {
  type: 'ACTIVITY_SNAPSHOT'
}

/**
 * RFC 6902 JSON Patch against an existing activity's `content`.
 *
 * @ag-ui/core provides: `messageId`, `activityType`, `patch`, `metadata?`,
 * `subagentRunId?`
 */
export interface ActivityDeltaEvent extends Omit<
  AGUIActivityDeltaEvent,
  'type'
> {
  type: 'ACTIVITY_DELTA'
}

/** AG-UI 1.0 RawEvent shape. */
export interface RawEvent extends AGUIRawEvent {}

/** AG-UI 1.0 TextMessageChunkEvent shape. */
export interface TextMessageChunkEvent extends AGUITextMessageChunkEvent {}

/** AG-UI 1.0 ToolCallChunkEvent shape. */
export interface ToolCallChunkEvent extends AGUIToolCallChunkEvent {}

/** AG-UI 1.0 ReasoningMessageChunkEvent shape. */
export interface ReasoningMessageChunkEvent extends AGUIReasoningMessageChunkEvent {}

// ============================================================================
// AG-UI Event Union
// ============================================================================

/**
 * Union of all AG-UI events.
 */
export type AGUIEvent =
  | ActivitySnapshotEvent
  | ActivityDeltaEvent
  | RawEvent
  | TextMessageChunkEvent
  | ToolCallChunkEvent
  | ReasoningMessageChunkEvent
  | RunStartedEvent
  | RunFinishedEvent
  | RunErrorEvent
  | TextMessageStartEvent
  | TextMessageContentEvent
  | TextMessageEndEvent
  | ToolCallStartEvent
  | ToolCallArgsEvent
  | ToolCallEndEvent
  | ToolCallResultEvent
  | StepStartedEvent
  | StepFinishedEvent
  | MessagesSnapshotEvent
  | StateSnapshotEvent
  | StateDeltaEvent
  | CustomEvent
  | ReasoningStartEvent
  | ReasoningMessageStartEvent
  | ReasoningMessageContentEvent
  | ReasoningMessageEndEvent
  | ReasoningEndEvent
  | ReasoningEncryptedValueEvent
  | SubagentStartedEvent
  | SubagentFinishedEvent
  | SubagentErrorEvent

/**
 * A child agent started. The later chunks for that child carry the same
 * `subagentRunId`.
 *
 * @ag-ui/core provides: `subagentRunId`, `name`, `description?`,
 * `parentSubagentRunId?`, `parentToolCallId?`, `parentMessageId?`, `metadata?`
 */
export interface SubagentStartedEvent extends AGUISubagentStartedEvent {}

/**
 * A child agent's segment of this run ended.
 *
 * @ag-ui/core provides: `subagentRunId`, `result?`, `outcome?`
 */
export interface SubagentFinishedEvent extends AGUISubagentFinishedEvent {}

/**
 * A child agent failed. The parent run can continue.
 *
 * @ag-ui/core provides: `subagentRunId`, `message`, `code?`
 */
export interface SubagentErrorEvent extends AGUISubagentErrorEvent {}

/**
 * Chunk returned by the SDK during streaming chat completions.
 * Uses the AG-UI protocol event format.
 */
export type StreamChunk = AGUIEvent

/**
 * Discriminated union of the orchestrator-tagged `CUSTOM` events. Each variant
 * has a literal `name`, so a single narrow on `chunk.name` yields a typed
 * `value` with no helper or cast:
 *
 * ```ts
 * if (chunk.type === 'CUSTOM' && chunk.name === 'structured-output.start') {
 *   chunk.value.messageId // typed as string
 * }
 * ```
 *
 * The `StructuredOutputCompleteEvent` value is parameterized by `T`, which
 * the chat orchestrator narrows to the schema's inferred type after Standard
 * Schema validation. Adapters always emit it with `T = unknown`.
 *
 * Caveat: tools can emit arbitrary user-defined custom events via the
 * `emitCustomEvent(name, value)` context API. Those flow through the stream
 * at runtime but are intentionally absent from this union — including a bare
 * `CustomEvent` (whose `value: any` would poison the union) would collapse
 * `chunk.value` back to `any` after the narrow. If you rely on
 * `emitCustomEvent`, branch on `CUSTOM` outside the literal-`name` narrows
 * or cast the chunk to `StreamChunk` to recover the wider shape.
 */
export type TaggedCustomEvent<T = unknown> =
  | StructuredOutputStartEvent
  | StructuredOutputCompleteEvent<T>

// Simple streaming format for basic text completions
// Converted to StreamChunk format by convertTextCompletionStream()
export interface TextCompletionChunk {
  id: string
  model: string
  content: string
  role?: 'assistant'
  finishReason?: 'stop' | 'length' | 'content_filter' | null
  usage?: TokenUsage
}

export interface SummarizationOptions<
  TProviderOptions extends object = Record<string, unknown>,
> {
  model: string
  text: string
  maxLength?: number
  style?: 'bullet-points' | 'paragraph' | 'concise'
  focus?: Array<string>
  /** Provider-specific options forwarded by the summarize() activity. */
  modelOptions?: TProviderOptions
  /**
   * Run identity forwarded from the summarize() activity. When set, the
   * streaming adapter stamps it onto the emitted `RUN_STARTED` (via the wrapped
   * chat), so a delivery-durable route keys the run's log by the same id the
   * client rejoins with — making a mid-run reload resumable, like the media
   * activities. Optional and non-breaking: adapters that ignore it just mint
   * their own.
   */
  runId?: string
  threadId: string
  /**
   * Internal logger threaded from the summarize() entry point. Adapters must
   * call logger.request() before the SDK call and logger.errors() in catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

export interface SummarizationResult {
  id: string
  model: string
  summary: string
  usage: TokenUsage
}

// ============================================================================
// Rerank Types
// ============================================================================

/**
 * Options passed to a {@link RerankAdapter}. Documents reach the adapter
 * already serialized to strings — the `rerank()` activity stringifies object
 * documents and maps results back to the original elements, so adapters never
 * deal with the caller's document type.
 */
export interface RerankOptions<
  TProviderOptions extends object = Record<string, unknown>,
> {
  model: string
  /** The search query documents are scored against. */
  query: string
  /** Documents to rerank, pre-serialized to strings by the activity. */
  documents: Array<string>
  /** Return only the top N results. Passed through to the provider. */
  topN?: number
  /** Provider-specific options forwarded by the rerank() activity. */
  modelOptions?: TProviderOptions
  /** Forwarded to the provider request for cancellation. */
  abortSignal?: AbortSignal
  /**
   * Internal logger threaded from the rerank() entry point. Adapters must call
   * logger.request() before the provider call and logger.errors() in catch
   * blocks.
   */
  logger: InternalLogger
}

/**
 * Provider-level rerank result. Adapters return scored indices into the
 * (serialized) `documents` array plus usage — never the documents themselves.
 * The activity attaches the original documents.
 */
export interface RerankAdapterResult {
  id: string
  /** Scored results, highest relevance first, as indices into `documents`. */
  ranking: Array<{ index: number; score: number }>
  usage: TokenUsage
}

/**
 * Public result of the `rerank()` activity, generic over the caller's document
 * element type so `document` / `rerankedDocuments` carry the original values
 * (strings or objects), not their serialized form.
 */
export interface RerankResult<TDocument = string> {
  id: string
  model: string
  /** Scored results, highest relevance first. */
  ranking: Array<{ index: number; score: number; document: TDocument }>
  /** The documents reordered by relevance — `ranking.map(r => r.document)`. */
  rerankedDocuments: Array<TDocument>
  /**
   * Usage for the request. Rerank typically bills in provider-defined "search
   * units" (`usage.billed = { quantity, unit: 'units' }`) rather than tokens.
   * Some providers (e.g. OpenRouter) may also report `totalTokens` and `cost`.
   * Cohere reports only search units and leaves the token counts at 0.
   */
  usage: TokenUsage
}

// ============================================================================
// Image Generation Types
// ============================================================================

/**
 * Optional role hint on a media input part (image / video / audio). Adapters
 * read `metadata.role` to route the part to the provider-specific request
 * field — e.g. `'mask'` → OpenAI `mask` / fal `mask_url`, `'end_frame'` → fal
 * `end_image_url`, `'reference'` → fal `reference_image_urls`. When omitted
 * the adapter falls back to positional routing.
 */
export type MediaInputRole =
  | 'reference'
  | 'mask'
  | 'control'
  | 'start_frame'
  | 'end_frame'
  | 'character'

/**
 * Metadata convention for image / video / audio inputs to media generation.
 * Carried on `ImagePart.metadata` / `VideoPart.metadata` / `AudioPart.metadata`
 * when used as conditioning inputs to `generateImage()` or `generateVideo()`.
 */
export interface MediaInputMetadata {
  /** Optional role hint disambiguating the part's intent for the adapter */
  role?: MediaInputRole
  /**
   * Optional user-defined label for this input (e.g. `'woman-in-red-dress'`).
   * **Informational only** — adapters never read it and the SDK never
   * rewrites prompt text based on it. Use it to correlate parts with the
   * references you write in your prompt using the provider's own syntax
   * (fal's `@Image1`, OpenAI's "image 1", etc.), or for your own
   * bookkeeping/logging.
   */
  tag?: string
}

/**
 * A single part of a multimodal media-generation prompt. Reuses the chat
 * content-part shapes: text parts carry the instruction, image / video /
 * audio parts carry conditioning inputs (with an optional
 * `metadata.role` hint — see {@link MediaInputRole}).
 * A {@link Model3dPart} carries an existing mesh for 3D model generation.
 */
export type MediaPromptPart =
  | TextPart
  | ImagePart<MediaInputMetadata>
  | VideoPart<MediaInputMetadata>
  | AudioPart<MediaInputMetadata>
  | Model3dPart

/**
 * Prompt accepted by `generateImage()` / `generateVideo()`: a plain string,
 * or an ordered array of content parts for image-conditioned generation
 * ("not like this *(image)*, more like this *(image)*"). Part order is
 * meaningful — adapters with native multimodal prompts (Gemini, OpenRouter)
 * preserve the interleaving; named-field providers (fal, OpenAI, xAI)
 * extract the media parts and flatten the text. Text is always sent
 * verbatim: to reference inputs from the prompt, write the provider's own
 * syntax yourself (e.g. fal's `@Image1`, OpenAI's "image 1"). An array may
 * be media-only (e.g. upscalers or pure img2img endpoints that take no
 * instruction text).
 */
export type MediaPrompt = string | Array<MediaPromptPart>

/**
 * Non-text modalities a media-generation model can accept in its prompt.
 */
export type MediaPromptModality = 'image' | 'video' | 'audio' | 'model3d'

/** Maps a prompt modality to its content-part type. @internal */
interface MediaPartByModality {
  image: ImagePart<MediaInputMetadata>
  video: VideoPart<MediaInputMetadata>
  audio: AudioPart<MediaInputMetadata>
  model3d: Model3dPart
}

/**
 * Prompt type narrowed to the modalities a specific model supports.
 * `MediaPromptFor<never>` (a text-only model) is `string | Array<TextPart>`;
 * `MediaPromptFor<'image'>` additionally admits image parts, etc. Used by
 * the activity option types together with the adapter's per-model input
 * modality map so unsupported parts fail at compile time.
 */
export type MediaPromptFor<TModalities extends MediaPromptModality = never> =
  | string
  | Array<TextPart | MediaPartByModality[TModalities]>

/**
 * Per-model map from model name to the prompt modalities it accepts, used as
 * an adapter type parameter (`TModelInputModalitiesByName`). Models absent
 * from the map fall back to the unconstrained {@link MediaPrompt}.
 */
export type ModelInputModalitiesByName = Record<
  string,
  ReadonlyArray<MediaPromptModality>
>

/**
 * Options for image generation.
 * These are the common options supported across providers.
 */
export interface ImageGenerationOptions<
  TProviderOptions extends object = object,
  TSize extends string | undefined = string,
> {
  /** The model to use for image generation */
  model: string
  /**
   * Description of the desired image(s): a plain string, or an ordered array
   * of content parts for image-conditioned generation (image-to-image,
   * reference-guided, edit, multi-reference). Media parts may carry
   * `metadata.role` to disambiguate intent (mask, control, reference, …).
   * Adapters map parts onto the provider-native request — e.g. Gemini
   * multimodal `contents`, OpenAI `images.edit()`, fal `image_url` /
   * `mask_url` — and throw a clear runtime error for unsupported modalities.
   */
  prompt: MediaPrompt
  /** Number of images to generate (default: 1) */
  numberOfImages?: number
  /** Image size in WIDTHxHEIGHT format (e.g., "1024x1024") */
  size?: TSize
  /** Model-specific options for image generation */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateImage() entry point. Adapters must
   * call logger.request() before the SDK call and logger.errors() in catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * Source of a generated media asset. Exactly one of `url` or `b64Json` is
 * present; the other is absent. Modeled as a mutually-exclusive union so the
 * type rejects `{}` and `{ url, b64Json }` together at compile time while
 * preserving the flat `.url` / `.b64Json` access patterns.
 */
export type GeneratedMediaSource =
  | {
      /** URL to the generated asset (may be temporary) */
      url: string
      b64Json?: never
    }
  | {
      /** Base64-encoded asset data */
      b64Json: string
      url?: never
    }

export type PersistedArtifactRole = 'input' | 'output'

export type PersistedArtifactActivity =
  | 'image'
  | 'audio'
  | 'tts'
  | 'video'
  | 'transcription'

export interface PersistedArtifactRef {
  role: PersistedArtifactRole
  artifactId: string
  threadId: string
  runId: string
  name: string
  mimeType: string
  size: number
  createdAt: string
  /**
   * Where these bytes were fetched FROM — the provider's original result URL,
   * or a caller-supplied prompt URL when `allowInputUrl` opted that in. Usually
   * expiring, and provenance only: serve from {@link PersistedArtifactRef.url}
   * instead.
   */
  sourceUrl?: string
  /**
   * Durable app-origin URL that serves this artifact's persisted bytes (your
   * `GET` route around `retrieveArtifact` / `retrieveBlob`). Stamped by
   * `withGenerationPersistence`'s `artifactUrl` option, so clients render and
   * restore durable media from your own origin rather than the provider's
   * expiring link.
   */
  url?: string
  source: {
    activity: PersistedArtifactActivity
    path: string
    provider: string
    model: string
    mediaType?: 'image' | 'audio' | 'video' | 'document' | 'json'
    jobId?: string
    expiresAt?: string
  }
}

/**
 * A single generated image
 */
export type GeneratedImage = GeneratedMediaSource & {
  /** Revised prompt used by the model (if applicable) */
  revisedPrompt?: string
  /**
   * Content type of the image (e.g. `'image/png'`, `'image/svg+xml'`), when
   * the provider reports it. Persistence stores the bytes under this type.
   */
  contentType?: string
}

/** A web page (and, for image search, the image) that grounded a generation. */
export interface ImageGenerationSource {
  url: string
  title?: string
  /** The source image, when an image search grounded the generation. */
  imageUrl?: string
}

/** Search grounding the provider used for an image generation. */
export interface ImageGenerationGrounding {
  sources: Array<ImageGenerationSource>
  /**
   * HTML snippet of search suggestions. Google requires apps to display it
   * whenever Google Search grounding was used.
   */
  searchSuggestions?: string
}

/**
 * Result of image generation
 */
export interface ImageGenerationResult {
  /** Unique identifier for the generation */
  id: string
  /** Model used for generation */
  model: string
  /** Array of generated images */
  images: Array<GeneratedImage>
  /** Text the model returned alongside the images (if any) */
  text?: string
  /** Search grounding the model used (if any) */
  grounding?: ImageGenerationGrounding
  /** Token usage information (if available) */
  usage?: TokenUsage
  /** Persisted artifact references for generated assets, when available */
  artifacts?: Array<PersistedArtifactRef>
}

// ============================================================================
// Audio Generation Types
// ============================================================================

/**
 * Options for audio generation (music, sound effects, etc.).
 * These are the common options supported across providers.
 */
export interface AudioGenerationOptions<
  TProviderOptions extends object = object,
> {
  /** The model to use for audio generation */
  model: string
  /** Text description of the desired audio */
  prompt: string
  /** Desired duration in seconds */
  duration?: number
  /** Model-specific options for audio generation */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateAudio() entry point. Adapters
   * must call logger.request() before the SDK call and logger.errors() in
   * catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * A single generated audio output
 */
export type GeneratedAudio = GeneratedMediaSource & {
  /** Content type of the audio (e.g., 'audio/wav', 'audio/mp3') */
  contentType?: string
  /** Duration of the generated audio in seconds */
  duration?: number
}

/**
 * Result of audio generation
 */
export interface AudioGenerationResult {
  /** Unique identifier for the generation */
  id: string
  /** Model used for generation */
  model: string
  /** The generated audio */
  audio: GeneratedAudio
  /** Token usage information (if available) */
  usage?: TokenUsage
  /** Persisted artifact references for generated assets, when available */
  artifacts?: Array<PersistedArtifactRef>
}

// ============================================================================
// Video Generation Types (Experimental)
// ============================================================================

/**
 * Options for video generation.
 * These are the common options supported across providers.
 */
export interface VideoGenerationOptions<
  TProviderOptions extends object = object,
  TSize extends string | undefined = string,
  TDuration extends string | number | undefined = number,
> {
  /** The model to use for video generation */
  model: string
  /**
   * Description of the desired video: a plain string, or an ordered array of
   * content parts for image-conditioned generation. Image parts may carry
   * `metadata.role` (`'start_frame' | 'end_frame' | 'reference' |
   * 'character'`) to disambiguate intent; adapters route them onto the
   * provider-native request (e.g. OpenAI Sora `input_reference`, fal
   * `image_url` / `end_image_url`) and throw at runtime if unsupported.
   */
  prompt: MediaPrompt
  /** Video size — format depends on the provider (e.g., "16:9", "1280x720") */
  size?: TSize
  /**
   * Video duration. Adapters that declare a per-model duration map narrow
   * this to that model's union (a number, `"8"`, or `"8s"`). Use
   * `adapter.snapDuration(input)` to coerce a raw value. `input` may be
   * seconds, a `"6s"` template, or `"auto"` when the model lists it.
   */
  duration?: TDuration
  /** Model-specific options for video generation */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateVideo() entry point. Adapters must
   * call logger.request() before the SDK call and logger.errors() in catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * Result of creating a video generation job.
 */
export interface VideoJobResult {
  /** Unique job identifier for polling status */
  jobId: string
  /** Model used for generation */
  model: string
  /**
   * Durable artifact references, when generation persistence with an artifact +
   * blob store is wired. A submission has no video yet, so this only carries
   * refs for persisted prompt INPUTS (e.g. a start frame).
   */
  artifacts?: Array<PersistedArtifactRef>
}

/**
 * Status of a video generation job.
 */
export interface VideoStatusResult {
  /** Job identifier */
  jobId: string
  /** Current status of the job */
  status: 'pending' | 'processing' | 'completed' | 'failed'
  /** Progress percentage (0-100), if available */
  progress?: number
  /** Error message if status is 'failed' */
  error?: string
}

/**
 * Result containing the URL to a generated video.
 */
export interface VideoUrlResult {
  /** Job identifier */
  jobId: string
  /** URL to the generated video */
  url: string
  /** When the URL expires, if applicable */
  expiresAt?: Date
  /**
   * Usage information for the completed generation, when the adapter can report
   * it. For usage-based providers (e.g. fal) this carries `billed` — the real
   * billed quantity paired with its unit — so consumers can compute exact cost.
   */
  usage?: TokenUsage
  /** Persisted artifact references for generated assets, when available */
  artifacts?: Array<PersistedArtifactRef>
  body?: never
}

/**
 * Video bytes from a provider that has no public URL for the finished video.
 * Core passes `body` to generation middleware, which streams it into storage
 * and sets `url`. Use `withGenerationPersistence` with `artifactUrl`.
 */
export interface VideoStreamResult {
  /** Job identifier */
  jobId: string
  /** The video bytes. Read once, with backpressure. Never buffer it whole. */
  body: ReadableStream<Uint8Array>
  /** MIME type of `body`, e.g. `video/mp4`. */
  contentType: string
  usage?: TokenUsage
  url?: never
}

// ============================================================================
// 3D Model Generation Types (Experimental)
// ============================================================================

/**
 * File format of a 3D model.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export type Model3dFormat =
  | 'glb'
  | 'gltf'
  | 'fbx'
  | 'obj'
  | 'usdz'
  | 'stl'
  | '3mf'

/**
 * What one file of a 3D model result holds.
 *
 * - `'base'`: the mesh as the provider made it.
 * - `'pbr'`: the mesh with PBR materials.
 * - `'rigged'`: the mesh with a skeleton.
 * - `'animation'`: an animated version of the mesh.
 * - `'texture'`: a texture image for the mesh.
 * - `'part'`: one part of a mesh that the provider split into parts.
 * - `'low-poly'`: a low-poly copy of the mesh, made in the same job.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export type Model3dFileRole =
  | 'base'
  | 'pbr'
  | 'rigged'
  | 'animation'
  | 'texture'
  | 'part'
  | 'low-poly'

/**
 * Metadata for a {@link Model3dPart} in a media prompt.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export interface Model3dInputMetadata {
  /** File format of the mesh. Set it when the source URL has no file extension. */
  format?: Model3dFormat
}

/**
 * A prompt part that carries an existing 3D mesh, for example the input of a
 * retopology or retexture step. It is valid only in a media prompt
 * ({@link MediaPromptPart}), not in a chat message.
 *
 * @example
 * ```ts
 * const mesh: Model3dPart = {
 *   type: 'model3d',
 *   source: { type: 'url', value: 'https://example.com/chair.glb' },
 * }
 * ```
 *
 * @experimental 3D model generation is experimental and may change.
 */
export interface Model3dPart<TMetadata = Model3dInputMetadata> {
  type: 'model3d'
  /** Where the mesh bytes come from: a URL, inline data, or a provider file. */
  source: ContentPartSource
  /** Optional metadata, such as the mesh file format. */
  metadata?: TMetadata
}

/**
 * Options that the 3D model activity gives to an adapter when it creates a job.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export interface Model3dGenerationOptions<
  TProviderOptions extends object = object,
> {
  /** The model to use for 3D model generation */
  model: string
  /**
   * What to make: a plain string for text-to-3D, or an ordered array of text,
   * image, and `model3d` parts. Adapters route the image and mesh parts to the
   * provider request fields, and throw at runtime when the model cannot use
   * a part.
   */
  prompt: MediaPrompt
  /** Model-specific options for 3D model generation */
  modelOptions?: TProviderOptions
  /**
   * Internal logger from the generate3dModel() entry point. Adapters must
   * call logger.request() before the SDK call and logger.errors() in catch blocks.
   */
  logger: InternalLogger
  /**
   * Abort signal made by the activity from the caller `abortSignal` and/or
   * `timeout`. Adapters should give it to the provider SDK when the SDK
   * supports it. It is for this request only. Never store it on a client config.
   */
  abortSignal?: AbortSignal
}

/**
 * Result of creating a 3D model generation job.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export interface Model3dJobResult {
  /** Unique job identifier for polling status */
  jobId: string
  /** Model used for generation */
  model: string
}

/**
 * Status of a 3D model generation job.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export interface Model3dStatusResult {
  /** Job identifier */
  jobId: string
  /** Current status of the job */
  status: 'pending' | 'processing' | 'completed' | 'failed'
  /** Progress percentage (0-100), if available */
  progress?: number
  /** Error message if status is 'failed' */
  error?: string
}

/**
 * One file of a finished 3D model, for example a rigged GLB or a texture.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export interface Model3dFile {
  /** URL of the file */
  url: string
  /**
   * Set for mesh files. Not set for textures and other non-mesh files; use
   * `contentType`.
   */
  format?: Model3dFormat
  /** What the file holds, when the provider tells us */
  role?: Model3dFileRole
  /** MIME type of the file, when known (e.g. `model/gltf-binary`) */
  contentType?: string
}

/**
 * The finished 3D model.
 *
 * @experimental 3D model generation is experimental and may change.
 */
export interface Model3dResult {
  /** Job identifier */
  jobId: string
  /** URL of the main model file. The adapter picks a GLB when there is one. */
  url: string
  /** File format of `url` */
  format: Model3dFormat
  /**
   * The files the provider returned: every mesh with its format, and the
   * texture files. Each file has a role when the provider tells us.
   */
  files?: Array<Model3dFile>
  /** URL of a preview image of the model, when the provider makes one */
  previewImageUrl?: string
  /**
   * Usage information for the finished generation, when the adapter can
   * report it. For usage-based providers (e.g. fal) this carries `billed`.
   */
  usage?: TokenUsage
}

// ============================================================================
// World Generation Types (Experimental)
// ============================================================================

/**
 * Options for world generation (live session or finished job).
 *
 * @experimental World generation is an experimental feature and may change.
 */
export interface WorldGenerationOptions<
  TProviderOptions extends object = object,
> {
  /** The model to use for world generation */
  model: string
  /** Natural-language description of the world or scene */
  prompt: string
  /**
   * Provider-specific options. Live adapters (Reactor) use mint fields here.
   * Job adapters (World Labs) use image/video inputs, `wait`, and poll.
   * Reactor resolution/seed/audio are browser `sendCommand` fields, not
   * token-mint fields.
   */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateWorld() entry point. Adapters
   * must call logger.request() before the SDK call and logger.errors() in
   * catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * Assets from a finished world job. Live session adapters omit this.
 * URLs are often signed CDN links. They can expire and may need a proxy
 * to fetch from a browser.
 *
 * @experimental World generation is an experimental feature and may change.
 */
export interface WorldGenerationAssets {
  /** Auto-generated scene description */
  caption?: string
  /** Preview image URL */
  thumbnailUrl?: string
  splats?: {
    /** Quality-key map of splat URLs (`100k`, `500k`, `full_res`, …) */
    spzUrls?: Record<string, string>
    metricScaleFactor?: number
    groundPlaneOffset?: number
  }
  mesh?: {
    colliderMeshUrl?: string
    hqMeshUrl?: string
    fullResMeshUrl?: string
  }
  imagery?: {
    panoUrl?: string
  }
}

/**
 * Result of world generation. JSON-serializable so a server route can return
 * it to a browser.
 *
 * Live adapters (Reactor): `status: 'ready'` with `token` and token
 * `expiresAt`. The browser uses `token` + `model` to open the session.
 *
 * Job adapters (World Labs): `status: 'ready'` with viewer `url` and
 * `worldId`, or `status: 'waiting'` with `operationId` and no `url`.
 * `expiresAt` on a job is operation expiry, not a session token.
 *
 * @experimental World generation is an experimental feature and may change.
 */
export interface WorldGenerationResult {
  /** Unique identifier for this generation */
  id: string
  /** Model used for generation (provider connect slug or model id) */
  model: string
  /** Short-lived session token for a live client connection */
  token?: string
  /**
   * Expiry as milliseconds since epoch. Live adapters: session token.
   * Job adapters: operation expiry when the provider sends it.
   */
  expiresAt?: number
  /** Prompt used to generate the world, or the prompt the client should send */
  prompt: string
  /** Status after the server half finishes */
  status: 'ready' | 'waiting'
  /** Provider session id, when the adapter created one */
  sessionId?: string
  /** Viewer URL for a finished world job (not an asset download URL) */
  url?: string
  /** Provider world id for a finished or in-progress job */
  worldId?: string
  /** Provider operation id for a long-running world job */
  operationId?: string
  /** Assets when a world job has finished and the provider returned them */
  assets?: WorldGenerationAssets
  /** Token usage / billing, when the adapter can report it */
  usage?: TokenUsage
}

// ============================================================================
// Motion Generation Types (Experimental)
// ============================================================================

/**
 * Options an adapter receives to submit a motion (skeletal animation) job.
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export interface Motion3dGenerationOptions<
  TProviderOptions extends object = object,
> {
  /** The model to use for motion generation */
  model: string
  /** Natural-language description of the motion */
  prompt: string
  /**
   * Requested clip length in seconds. Each provider accepts its own range
   * and rejects values outside it.
   */
  duration?: number
  /** Provider-specific options (seed, guidance, output format, ...) */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generate3dMotion() entry point. Adapters
   * must call logger.request() before the SDK call and logger.errors() in
   * catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. It aborts the HTTP request only. It never cancels the
   * provider job.
   */
  abortSignal?: AbortSignal
}

/**
 * A submitted motion job.
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export interface Motion3dJobResult {
  /** Provider job id. Use it to poll, cancel, or resume from another request. */
  jobId: string
  /** Model the job runs on */
  model: string
}

/** Lifecycle state of a motion job. */
export type Motion3dJobState = 'pending' | 'processing' | 'completed' | 'failed'

/**
 * Status of a motion job, as the provider reports it. Fields the provider
 * does not report stay undefined.
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export interface Motion3dStatusResult {
  jobId: string
  status: Motion3dJobState
  /** Progress 0-100, only when the provider reports real progress */
  progress?: number
  /** Position in the provider queue, when the provider reports it */
  queuePosition?: number
  /** Provider error message when `status` is `failed` */
  error?: string
}

/**
 * File format of a motion asset. Known values: `fbx`, `bvh`, `glb`, `gltf`,
 * and `json` (raw provider motion data). Other strings pass through as the
 * provider names them.
 */
export type Motion3dAssetFormat =
  | 'fbx'
  | 'bvh'
  | 'glb'
  | 'gltf'
  | 'json'
  | (string & {})

/**
 * One downloadable file of a finished motion.
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export interface Motion3dAsset {
  /** Download URL. Provider URLs are often temporary: copy the file to keep it. */
  url: string
  format: Motion3dAssetFormat
  contentType?: string
  fileName?: string
  /** Size in bytes, when the provider reports it */
  fileSize?: number
  /** When `url` stops working, when the provider reports it */
  expiresAt?: Date
}

/**
 * A finished motion. Only metadata the provider actually returned is set.
 * Clip length, frame rate, and skeleton are inside the asset file itself.
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export interface Motion3dGenerationResult {
  jobId: string
  model: string
  /** Every file the provider returned for this motion */
  assets: Array<Motion3dAsset>
  /** Seed the provider used, when it reports one. Reuse it to repeat a take. */
  seed?: number
  /** Billing usage, when the adapter can report it */
  usage?: TokenUsage
}

// ============================================================================
// Live Generation Types (Experimental)
// ============================================================================

/**
 * Options for live generation (prompt-steerable video sessions).
 *
 * @experimental Live generation is an experimental feature and may change.
 */
export interface LiveVideoGenerationOptions<
  TProviderOptions extends object = object,
> {
  /** The model to use for live generation */
  model: string
  /** Natural-language description of the shot or scene */
  prompt: string
  /**
   * Provider mint options. For fal live this is `tokenDuration`. Reactor
   * resolution/seed/audio are browser `sendCommand` fields.
   */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateLiveVideo() entry point. Adapters
   * must call logger.request() before the SDK call and logger.errors() in
   * catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * Result of live generation. JSON-serializable so a server route can return
 * it to a browser.
 *
 * Reactor: connect with `token` and `model` (the connect slug).
 * fal: `model` is the WMA app id. Open `wma(model)` through a server proxy
 * that attaches `FAL_KEY`. Do not send `token` as Key credentials.
 *
 * @experimental Live generation is an experimental feature and may change.
 */
export interface LiveVideoGenerationResult {
  /** Unique identifier for this generation */
  id: string
  /**
   * Connect id for the browser client. Reactor: `reactor/helios`.
   * fal: WMA app id `fal-ai/minimax-h3-max-director`.
   */
  model: string
  /** Short-lived session token. Reactor uses this to connect. fal does not. */
  token: string
  /** Token expiry as milliseconds since epoch */
  expiresAt: number
  /** Prompt the client should send when it starts the session */
  prompt: string
  /** Session status after the server half finishes */
  status: 'ready' | 'waiting'
  /** Provider session id, when the adapter created one */
  sessionId?: string
  /** Token usage / billing, when the adapter can report it */
  usage?: TokenUsage
}

// ============================================================================
// Text-to-Speech (TTS) Types
// ============================================================================

/**
 * One turn of a multi-voice dialogue request.
 *
 * Providers that expose a dedicated dialogue endpoint (ElevenLabs
 * `textToDialogue`, Gemini multi-speaker) take these natively instead of a
 * single `text` + `voice` pair.
 */
export interface TTSTurn {
  /** The text this voice speaks. */
  text: string
  /** Provider voice id (ElevenLabs) or voice name (Gemini) for this turn. */
  voice: string
}

/**
 * Timings for the generated audio, returned when `timestamps: true` was
 * requested and the adapter declares `capabilities.timestamps`.
 *
 * Granularity differs per provider — ElevenLabs reports characters, BytePlus
 * reports words — so `unit` says which, and the three arrays are parallel.
 * All times are **seconds**; adapters convert.
 */
export interface TTSAlignment {
  /** Granularity of each entry. */
  unit: 'character' | 'word'
  /** Entry text, in audio order. */
  texts: Array<string>
  /** Start of each entry in seconds. Same length as `texts`. */
  startSeconds: Array<number>
  /** End of each entry in seconds. Same length as `texts`. */
  endSeconds: Array<number>
}

/**
 * A stretch of audio attributable to one turn (multi-voice) or one utterance
 * (single voice). This is what tells a consumer which turn is where.
 */
export interface TTSSegment {
  /** Start of the segment in seconds. */
  startSeconds: number
  /** End of the segment in seconds. */
  endSeconds: number
  /** Index into the request's `turns`, when the provider reports it. */
  turnIndex?: number
  /** Voice heard in this segment, when the provider reports it. */
  voice?: string
  /** Text spoken in this segment, when the provider reports it. */
  text?: string
}

/**
 * Options for text-to-speech generation.
 * These are the common options supported across providers.
 */
export interface TTSOptions<TProviderOptions extends object = object> {
  /** The model to use for TTS generation */
  model: string
  /**
   * The text to convert to speech. When the caller passed `turns`, the
   * activity fills this with the turn texts joined by newlines so adapters
   * that only read `text` still receive the full script.
   */
  text: string
  /**
   * Multi-voice dialogue turns, when the caller asked for dialogue. Only
   * adapters that declare `capabilities.maxSpeakers` ever see this — the
   * activity rejects `turns` for the rest.
   */
  turns?: Array<TTSTurn>
  /**
   * Ask for `alignment` / `segments` on the result. Rejected by the activity
   * unless the adapter declares `capabilities.timestamps`, because on some
   * providers this is a different endpoint rather than free metadata.
   */
  timestamps?: boolean
  /** The voice to use for generation */
  voice?: string
  /** The output audio format */
  format?: 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm'
  /** The speed of the generated audio (0.25 to 4.0) */
  speed?: number
  /** Model-specific options for TTS generation */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateSpeech() entry point. Adapters
   * must call logger.request() before the SDK call and logger.errors() in
   * catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * Result of text-to-speech generation.
 */
export interface TTSResult {
  /** Unique identifier for the generation */
  id: string
  /** Model used for generation */
  model: string
  /** Base64-encoded audio data */
  audio: string
  /** Audio format of the generated audio */
  format: string
  /** Duration of the audio file in seconds, if available */
  duration?: number
  /**
   * Character- or word-level timings, present when `timestamps: true` was
   * requested. Use this rather than `duration` to find where *speech* ends.
   */
  alignment?: TTSAlignment
  /**
   * Per-turn (or per-utterance) spans of the audio, present when
   * `timestamps: true` was requested and the provider reports segmentation.
   */
  segments?: Array<TTSSegment>
  /** Content type of the audio (e.g., 'audio/mp3') */
  contentType?: string
  /** Token usage information (if provided by the adapter) */
  usage?: TokenUsage
  /** Persisted artifact references for generated assets, when available */
  artifacts?: Array<PersistedArtifactRef>
}

// ============================================================================
// Voice Catalog Types
// ============================================================================

/**
 * Where a voice in a provider's catalog came from.
 *
 * `'premade'` is the provider's own stock catalog. `'generated'` and
 * `'cloned'` are voices the account made, which is what `generateVoice()`
 * produces. `'professional'` covers a provider's curated or paid tiers.
 */
export type VoiceOrigin = 'premade' | 'generated' | 'cloned' | 'professional'

/** One voice from a provider's catalog. */
export interface CatalogVoice {
  /** Pass this to `generateSpeech()` as `voice` */
  voiceId: string
  /** Display name, when the provider stores one */
  name?: string
  /** Where the voice came from */
  origin?: VoiceOrigin
  /** Provider description of the voice */
  description?: string
  /** URL of a sample, when the provider hosts one */
  previewUrl?: string
  /** Provider labels, such as accent, age, or use case */
  labels?: Record<string, string>
}

/** Options for listing a provider's voices. */
export interface ListVoicesOptions {
  /**
   * Restrict the result to voices of these origins. Adapters filter server
   * side when the provider supports it, and in memory otherwise.
   */
  origins?: Array<VoiceOrigin>
  /**
   * Effective abort signal. Adapters forward this to the provider SDK when
   * supported.
   */
  abortSignal?: AbortSignal
}

/** Result of listing a provider's voices. */
export interface ListVoicesResult {
  /** The voices available to this account */
  voices: Array<CatalogVoice>
}

// ============================================================================
// Voice Creation Types
// ============================================================================

/**
 * Options for creating a voice.
 *
 * Providers create voices in one of two ways, and some support both:
 * - **design** — synthesize a brand new voice from a text {@link prompt}.
 * - **clone** — derive a voice from {@link referenceAudio} of a real speaker.
 *
 * At least one of `prompt` / `referenceAudio` is required; which ones an
 * adapter accepts depends on the model. An adapter may require both — the
 * only adapter today, `elevenlabsVoiceDesign`, always needs `prompt` and
 * takes `referenceAudio` as an additional design reference.
 */
export interface VoiceGenerationOptions<
  TProviderOptions extends object = object,
> {
  /** The model to use for voice creation */
  model: string
  /** Text description of the voice to create, for design-capable models */
  prompt?: string
  /**
   * Reference audio of the speaker to clone - base64 string, base64 data URL,
   * File, Blob, or ArrayBuffer. For clone-capable models. Remote URLs are not
   * accepted; read the file and pass the bytes.
   */
  referenceAudio?: string | File | Blob | ArrayBuffer
  /**
   * Name to store the voice under in the provider's voice library. Providers
   * differ on what this implies — ElevenLabs only persists a designed voice
   * when a name is given. Read {@link GeneratedVoice.saved} to find out what
   * actually happened.
   */
  name?: string
  /** Human-readable description stored alongside the voice */
  description?: string
  /** Model-specific options for voice creation */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateVoice() entry point. Adapters
   * must call logger.request() before the SDK call and logger.errors() in
   * catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific - never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * A single voice produced by {@link VoiceGenerationOptions}.
 */
export interface GeneratedVoice {
  /**
   * The provider's voice identifier. Pass it straight back as the `voice`
   * option on `generateSpeech()`.
   */
  voiceId: string
  /** Base64-encoded preview audio, when the provider returns one */
  audio?: string
  /** Audio format of the preview (e.g. 'mp3') */
  format?: string
  /** Content type of the preview (e.g. 'audio/mpeg') */
  contentType?: string
  /** Duration of the preview in seconds, if available */
  duration?: number
  /** Language of the preview, if reported */
  language?: string
  /**
   * Whether the voice is persisted in the provider's voice library. Unsaved
   * voices are previews and generally expire.
   */
  saved: boolean
  /**
   * Whether the voice can be used in `generateSpeech()` yet. Required so a
   * caller never has to guess: every adapter states it outright.
   */
  status: VoiceTrainingStatus
}

/**
 * Whether a created voice is usable.
 *
 * - `'ready'` — usable in `generateSpeech()` now. Every adapter today returns
 *   this, because they all finish the voice inside `generateVoice()`.
 * - `'training'` — the provider accepted the request but is still building
 *   the voice, so it is not usable yet. Reserved for providers that train
 *   asynchronously; no adapter returns it yet, and reading the state back
 *   will land with the first adapter that needs it.
 * - `'failed'` — the provider finished without producing a usable voice.
 */
export type VoiceTrainingStatus = 'ready' | 'training' | 'failed'

/**
 * Result of voice creation.
 *
 * Design models typically return several candidates to choose between; clone
 * models return exactly one.
 */
export interface VoiceResult {
  /** Unique identifier for the generation */
  id: string
  /** Model used for generation */
  model: string
  /** The voices produced, best-first when the provider ranks them */
  voices: Array<GeneratedVoice>
  /** The line spoken in the previews, when the provider generated one */
  previewText?: string
  /** Token usage information (if provided by the adapter) */
  usage?: TokenUsage
  /** Persisted artifact references for generated assets, when available */
  artifacts?: Array<PersistedArtifactRef>
}

// ============================================================================
// Transcription (Speech-to-Text) Types
// ============================================================================

/**
 * Options for audio transcription.
 * These are the common options supported across providers.
 */
export type TranscriptionResponseFormat =
  | 'json'
  | 'text'
  | 'srt'
  | 'verbose_json'
  | 'vtt'

export interface TranscriptionOptions<
  TProviderOptions extends object = object,
> {
  /** The model to use for transcription */
  model: string
  /** The audio data to transcribe - can be base64 string, File, Blob, or Buffer */
  audio: string | File | Blob | ArrayBuffer
  /** The language of the audio in ISO-639-1 format (e.g., 'en') */
  language?: string
  /** An optional prompt to guide the transcription */
  prompt?: string
  /** The format of the transcription output */
  responseFormat?: TranscriptionResponseFormat
  /** Model-specific options for transcription */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the generateTranscription() entry point.
   * Adapters must call logger.request() before the SDK call and logger.errors()
   * in catch blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
  /**
   * Wraps the fetch of this request. An adapter that supports it calls
   * `wrapFetch(baseFetch)` and sends the request with the result.
   */
  wrapFetch?: FetchWrapper
}

/**
 * A single segment of transcribed audio with timing information.
 */
export interface TranscriptionSegment {
  /** Unique identifier for the segment */
  id: number
  /** Start time of the segment in seconds */
  start: number
  /** End time of the segment in seconds */
  end: number
  /** Transcribed text for this segment */
  text: string
  /** Confidence score (0-1), if available */
  confidence?: number
  /** Speaker identifier, if diarization is enabled */
  speaker?: string
}

/**
 * A single word with timing information.
 */
export interface TranscriptionWord {
  /** The transcribed word */
  word: string
  /** Start time in seconds */
  start: number
  /** End time in seconds */
  end: number
}

/**
 * Result of audio transcription.
 */
export interface TranscriptionResult {
  /** Unique identifier for the transcription */
  id: string
  /** Model used for transcription */
  model: string
  /** The full transcribed text */
  text: string
  /** Language detected or specified */
  language?: string
  /** Duration of the audio in seconds */
  duration?: number
  /** Detailed segments with timing, if available */
  segments?: Array<TranscriptionSegment>
  /** Word-level timestamps, if available */
  words?: Array<TranscriptionWord>
  /** Token usage information (if provided by the adapter) */
  usage?: TokenUsage
  /** Persisted artifact references for generated assets, when available */
  artifacts?: Array<PersistedArtifactRef>
}

// ============================================================================
// Embedding Types
// ============================================================================

/**
 * Input modalities an embedding model can accept. Unlike
 * {@link MediaPromptModality}, `'text'` is listed explicitly because
 * text-only embedding models are the common case and the modality list
 * drives compile-time narrowing of {@link EmbeddingInputItem}.
 */
export type EmbeddingModality = 'text' | 'image'

/**
 * Per-model map from model name to the input modalities it accepts, used as
 * an adapter type parameter (`TModelInputModalitiesByName`). Models absent
 * from the map fall back to the unconstrained {@link EmbeddingInputItem}.
 */
export type EmbeddingModelInputModalitiesByName = Record<
  string,
  ReadonlyArray<EmbeddingModality>
>

/**
 * A fused multi-part embedding item: all parts are embedded together into a
 * single vector (e.g. a product photo plus its caption). Written as a nested
 * array of content parts — the same `Array<ContentPart>` convention chat
 * messages use — so a fused item is visually distinct from the top-level
 * `input` list, where each element produces its own vector. Supported by
 * multimodal embedding models such as Cohere embed-v4 and Amazon Titan
 * Multimodal.
 */
export type EmbeddingContentParts = Array<TextPart | ImagePart>

/**
 * One embeddable item, producing exactly one vector. A bare string is
 * shorthand for a text part; a nested {@link EmbeddingContentParts} array
 * fuses its parts into a single vector. Note that a bare array at the top
 * level of `input` is the *list of items* (one vector each) — fuse by
 * nesting, e.g. `input: [[textPart, imagePart]]`.
 */
export type EmbeddingInputItem =
  | string
  | TextPart
  | ImagePart
  | EmbeddingContentParts

/** Maps an embedding modality to the item types it admits. @internal */
interface EmbeddingItemByModality {
  text: TextPart
  image: ImagePart | EmbeddingContentParts
}

/**
 * Embedding item type narrowed to the modalities a specific model supports.
 * `EmbeddingInputItemFor<'text'>` (a text-only model) is `string | TextPart`;
 * `'text' | 'image'` additionally admits image parts and fused
 * {@link EmbeddingContentParts} arrays. Used by the activity option types
 * together with the adapter's per-model modality map so unsupported inputs
 * fail at compile time.
 */
export type EmbeddingInputItemFor<
  TModalities extends EmbeddingModality = EmbeddingModality,
> = string | TextPart | EmbeddingItemByModality[TModalities]

/**
 * Options for embedding generation, as received by adapters. The `embed()`
 * entry point normalizes a single input item to an array before calling the
 * adapter, so `input` is always an array here.
 */
export interface EmbeddingOptions<TProviderOptions extends object = object> {
  /** The model to use for embedding generation */
  model: string
  /** The items to embed — one vector per item */
  input: Array<EmbeddingInputItem>
  /**
   * Requested output dimensionality. Adapters for models with fixed
   * dimensions throw a clear runtime error when this is set.
   */
  dimensions?: number
  /** Model-specific options for embedding generation */
  modelOptions?: TProviderOptions
  /**
   * Internal logger threaded from the embed() entry point. Adapters must
   * call logger.request() before the SDK call and logger.errors() in catch
   * blocks.
   */
  logger: InternalLogger
  /**
   * Effective abort signal composed by the activity from caller `abortSignal`
   * and/or `timeout`. Adapters should forward this to the provider SDK when
   * supported. Request-specific — never store on a global client config.
   */
  abortSignal?: AbortSignal
}

/**
 * A single embedding vector.
 */
export interface Embedding {
  /** The embedding vector */
  vector: Array<number>
  /** Position of the source item in the (normalized) input array */
  index: number
}

/**
 * Result of embedding generation.
 */
export interface EmbeddingResult {
  /** Unique identifier for the generation */
  id: string
  /** Model used for generation */
  model: string
  /** One embedding per input item, in input order */
  embeddings: Array<Embedding>
  /** Token usage information (if provided by the adapter) */
  usage?: TokenUsage
}

/**
 * Default metadata type for adapters that don't define custom metadata.
 * Uses unknown for all modalities.
 */
export interface DefaultMessageMetadataByModality {
  text: unknown
  image: unknown
  audio: unknown
  video: unknown
  document: unknown
}
