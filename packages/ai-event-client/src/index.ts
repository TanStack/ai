import { EventClient } from '@tanstack/devtools-event-client'
import type {
  AIDevtoolsEventSource,
  AIDevtoolsEventVisibility,
} from './envelope.js'

export type {
  AIDevtoolsEventEnvelope,
  AIDevtoolsEventEnvelopeInput,
  AIDevtoolsEventSource,
  AIDevtoolsEventVisibility,
} from './envelope.js'
export {
  createAIDevtoolsEventEnvelope,
  getAIDevtoolsDedupeKey,
  getAIDevtoolsRuntimeId,
} from './envelope.js'

// ===========================
// Types (locally defined to avoid circular dependency with @tanstack/ai)
// These mirror the corresponding types in @tanstack/ai
// ===========================

export interface ContentPartDataSource {
  type: 'data'
  value: string
  mimeType: string
}

export interface ContentPartUrlSource {
  type: 'url'
  value: string
  mimeType?: string
}

export interface ContentPartFileSource {
  type: 'file'
  /** The opaque handle the provider issued (a file id or provider URI). */
  value: string
  /** Adapter name of the provider that issued the handle, when known. */
  provider?: string
  mimeType?: string
}

export type ContentPartSource =
  | ContentPartDataSource
  | ContentPartUrlSource
  | ContentPartFileSource

export interface TextPart {
  type: 'text'
  content: string
  metadata?: unknown
}

export interface ImagePart {
  type: 'image'
  source: ContentPartSource
  metadata?: unknown
}

export interface AudioPart {
  type: 'audio'
  source: ContentPartSource
  metadata?: unknown
}

export interface VideoPart {
  type: 'video'
  source: ContentPartSource
  metadata?: unknown
}

export interface DocumentPart {
  type: 'document'
  source: ContentPartSource
  metadata?: unknown
}

export type ContentPart =
  | TextPart
  | ImagePart
  | AudioPart
  | VideoPart
  | DocumentPart

export interface ToolCallPart<TMetadata = unknown> {
  type: 'tool-call'
  id: string
  name: string
  arguments: string
  state: ToolCallState
  approval?: {
    id: string
    needsApproval: boolean
    approved?: boolean
  }
  output?: any
  /** Provider-specific metadata that round-trips with the tool call.
   * Mirrors `ToolCallPart.metadata` in `@tanstack/ai`. */
  metadata?: TMetadata
}

export interface ToolResultPart {
  type: 'tool-result'
  id?: string
  name?: string
  toolCallId: string
  content: string | Array<ContentPart>
  state: ToolResultState
  error?: string
  metadata?: Record<string, unknown>
  createdAt?: Date
}

export interface ThinkingPart {
  type: 'thinking'
  content: string
}

export interface StructuredOutputPart {
  type: 'structured-output'
  status: 'streaming' | 'complete' | 'error'
  partial?: unknown
  data?: unknown
  raw: string
  reasoning?: string
  errorMessage?: string
}

export type MessagePart =
  | TextPart
  | ImagePart
  | AudioPart
  | VideoPart
  | DocumentPart
  | ToolCallPart
  | ToolResultPart
  | ThinkingPart
  | StructuredOutputPart

export interface ToolCall<TMetadata = unknown> {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
  /** Provider-specific metadata to carry through the tool call lifecycle.
   * Typed per-adapter via `TToolCallMetadata` (e.g. Gemini's
   * `{ thoughtSignature?: string }`). */
  metadata?: TMetadata
}

/**
 * Detailed breakdown of prompt/input token usage.
 * Fields are populated based on provider support.
 */
export interface PromptTokensDetails {
  /** Tokens read from cache */
  cachedTokens?: number
  /** Tokens written to cache */
  cacheWriteTokens?: number
  /**
   * The part of `cacheWriteTokens` written with a 1-hour retention.
   * Providers price it higher than a 5-minute write.
   */
  cacheWrite1hTokens?: number
  /** Audio input tokens */
  audioTokens?: number
  /** Video input tokens */
  videoTokens?: number
  /** Image input tokens */
  imageTokens?: number
  /** Text input tokens */
  textTokens?: number
  /** Document input tokens (e.g. PDF inputs on Gemini) */
  documentTokens?: number
}

/**
 * Detailed breakdown of completion/output token usage.
 * Fields are populated based on provider support.
 */
export interface CompletionTokensDetails {
  /** Reasoning/thinking tokens */
  reasoningTokens?: number
  /** Audio output tokens */
  audioTokens?: number
  /** Video output tokens */
  videoTokens?: number
  /** Image output tokens */
  imageTokens?: number
  /** Text output tokens */
  textTokens?: number
  /** Document output tokens */
  documentTokens?: number
}

/**
 * Provider-reported cost breakdown for a single request, normalized onto a
 * canonical shape so consumer code is portable across gateways. Each adapter's
 * extractor maps its provider-specific wire keys (e.g. OpenRouter's
 * `upstream_inference_prompt_cost`, `upstream_inference_input_cost`) onto these
 * fields at runtime.
 */
export interface UsageCostBreakdown {
  /** Total cost the gateway paid the upstream provider. */
  upstreamCost?: number
  /** Upstream cost for input (prompt) tokens. */
  upstreamInputCost?: number
  /** Upstream cost for output (completion) tokens. */
  upstreamOutputCost?: number
}

/**
 * Unit a billed quantity is counted in. The named members cover the units
 * TanStack AI adapters bill in today; the `(string & {})` member keeps the
 * union open for genuinely provider-specific units while preserving
 * autocompletion for the common ones.
 */
export type BillingUnit =
  | 'tokens'
  | 'seconds'
  | 'characters'
  | 'images'
  | 'videos'
  | 'megapixels'
  | 'requests'
  | 'units'
  | (string & {})

/**
 * A billed quantity paired with the unit it is counted in, so consumers can
 * label and aggregate usage without out-of-band knowledge of the provider or
 * activity. `unit: 'units'` marks an opaque provider-defined unit (e.g. fal's
 * "fal units") whose price is only knowable from the provider's pricing page.
 */
export interface BilledUsage {
  /** Number of units billed. */
  quantity: number
  /** The unit `quantity` is counted in. */
  unit: BillingUnit
}

/**
 * Default value type for {@link TokenUsage.providerUsageDetails} when an adapter
 * does not supply a specific shape. Values are constrained to non-nullish
 * (`NonNullable<unknown>`, i.e. `{}`) rather than `unknown` so that `TokenUsage`
 * stays assignable across JSON-serialization boundaries — e.g. TanStack Start's
 * server-fn return types model serializable values as `{}` and reject `unknown`,
 * which permits `null`/`undefined`.
 */
export type ProviderUsageDetails = Record<string, NonNullable<unknown>>

/**
 * Canonical token usage for a run, with optional detailed breakdowns and
 * provider-reported cost. This is the single source of truth re-exported by
 * `@tanstack/ai`.
 *
 * Core fields (`promptTokens`, `completionTokens`, `totalTokens`) are always
 * present. Detail fields are provider-dependent and absent when not reported,
 * so consumers must treat them as optional.
 *
 * `providerUsageDetails` is parameterized via `TProviderDetails` so adapters can
 * surface a strongly-typed bag (e.g. `TokenUsage<AnthropicProviderUsageDetails>`);
 * it defaults to {@link ProviderUsageDetails} (an open, serializable record) for
 * generic consumers.
 */
export interface TokenUsage<TProviderDetails = ProviderUsageDetails> {
  /** Total input/prompt tokens */
  promptTokens: number
  /** Total output/completion tokens */
  completionTokens: number
  /** Total tokens as reported by the provider; may exceed promptTokens +
   * completionTokens when reasoning/cache/tool tokens are billed separately. */
  totalTokens: number
  /** Detailed breakdown of prompt tokens by category */
  promptTokensDetails?: PromptTokensDetails
  /** Detailed breakdown of completion tokens by category */
  completionTokensDetails?: CompletionTokensDetails
  /**
   * The primary non-token billed quantity, self-describing via its unit —
   * e.g. `{ quantity: 8, unit: 'seconds' }` for a video generation or
   * `{ quantity: 3, unit: 'units' }` for fal's opaque endpoint units. Absent
   * when the activity bills purely in tokens (the token fields above are
   * already self-describing). When a provider bills tokens *on top of* a media
   * unit, the tokens stay in the token fields and `billed` carries the media
   * unit. A quantity, distinct from the monetary `cost` / `costDetails`.
   */
  billed?: BilledUsage
  /** Provider-specific usage details not covered by standard fields */
  providerUsageDetails?: TProviderDetails
  /** Provider-reported cost for the request, when available. */
  cost?: number
  /** Provider-reported cost breakdown, when available. */
  costDetails?: UsageCostBreakdown
}

/**
 * Tool call states - track the lifecycle of a tool call
 * Must match @tanstack/ai-client ToolCallState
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
 * Must match @tanstack/ai-client ToolResultState
 */
export type ToolResultState =
  | 'streaming' // Placeholder for future streamed output
  | 'complete' // Result is complete
  | 'error' // Error occurred

// All optional fields explicitly allow `| undefined` so that callers
// can spread shared-context builders (which set every field to a
// possibly-undefined value) without `exactOptionalPropertyTypes`
// rejecting the assignment.
interface BaseEventContext {
  timestamp: number
  eventId?: string
  requestId?: string
  streamId?: string
  hookId?: string
  threadId?: string
  runId?: string
  messageId?: string
  toolCallId?: string
  clientId?: string
  runtimeId?: string
  source?: AIDevtoolsEventSource
  visibility?: AIDevtoolsEventVisibility
  sequence?: number
  correlationId?: string
  relatedEventId?: string
  provider?: string
  model?: string
  systemPrompts?: Array<string>
  options?: Record<string, unknown> | undefined
  modelOptions?: Record<string, unknown> | undefined
  toolNames?: Array<string>
  messageCount?: number
  hasTools?: boolean
  streaming?: boolean
}

// ===========================
// Text Events
// ===========================

/** Emitted when a text request starts execution. */
export interface TextRequestStartedEvent extends BaseEventContext {
  requestId: string
  streamId: string
  provider: string
  model: string
  messageCount: number
  hasTools: boolean
  streaming: boolean
}

/** Emitted when a text request completes with final output. */
export interface TextRequestCompletedEvent extends BaseEventContext {
  requestId: string
  streamId: string
  provider: string
  model: string
  content: string
  finishReason?: string
  usage?: TokenUsage
  duration?: number
  streaming: boolean
  messageCount: number
  hasTools: boolean
}

/** Emitted when a message is created (user/assistant/system/tool). */
export interface TextMessageCreatedEvent extends BaseEventContext {
  requestId?: string
  streamId?: string
  messageId: string
  role: 'user' | 'assistant' | 'system' | 'tool' | 'activity'
  content: string
  parts?: Array<MessagePart>
  toolCalls?: Array<ToolCall>
  messageIndex?: number
}

/** Emitted when a user message is created (full content). */
export interface TextMessageUserEvent extends TextMessageCreatedEvent {
  role: 'user'
}

/** Emitted for streaming text content chunks. */
export interface TextChunkContentEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  content: string
  delta?: string
}

/** Emitted for streaming tool call chunks. */
export interface TextChunkToolCallEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  toolCallId: string
  toolName: string
  index: number
  arguments: string
}

/** Emitted for streaming tool result chunks. */
export interface TextChunkToolResultEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  toolCallId: string
  result: string
  /** App metadata of the tool result. It has no reserved `tanstack` key. */
  metadata?: Record<string, unknown>
}

/** Emitted for streaming thinking chunks. */
export interface TextChunkThinkingEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  content: string
  delta?: string
}

/** Emitted when a stream finishes. */
export interface TextChunkDoneEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  finishReason: string | null
  usage?: TokenUsage
}

/** Emitted on stream errors. */
export interface TextChunkErrorEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  error: string
}

/** Emitted when usage metrics are available for text. */
export interface TextUsageEvent extends BaseEventContext {
  requestId: string
  streamId: string
  messageId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// Structured Output Events
// ===========================

export interface StructuredOutputStartedEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId: string
  status: 'streaming'
  raw?: string
}

export interface StructuredOutputUpdatedEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId: string
  status: 'streaming'
  raw: string
  partial?: unknown
  delta?: string
}

export interface StructuredOutputCompletedEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId: string
  status: 'complete'
  raw: string
  partial?: unknown
  data: unknown
  reasoning?: string
}

export interface StructuredOutputErroredEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId: string
  status: 'error'
  raw: string
  partial?: unknown
  errorMessage: string
}

// ===========================
// Iteration Events
// ===========================

/** Emitted when a new agent loop iteration begins, with a config snapshot. */
export interface TextIterationStartedEvent extends BaseEventContext {
  requestId: string
  streamId: string
  iteration: number
  messageId: string
  provider: string
  model: string
}

/** Emitted when an agent loop iteration completes. */
export interface TextIterationCompletedEvent extends BaseEventContext {
  requestId: string
  streamId: string
  iteration: number
  messageId?: string
  duration: number
  finishReason?: string
  usage?: TokenUsage
}

// ===========================
// Middleware Events
// ===========================

/** Emitted when a middleware hook completes execution. */
export interface MiddlewareHookExecutedEvent extends BaseEventContext {
  requestId: string
  streamId: string
  middlewareName: string
  hookName: string
  iteration: number
  duration: number
  hasTransform: boolean
}

/** Emitted when onConfig returns a non-void transform. */
export interface MiddlewareConfigTransformedEvent extends BaseEventContext {
  requestId: string
  streamId: string
  middlewareName: string
  iteration: number
  changes: Record<string, unknown>
}

/** Emitted when onChunk transforms, drops, or expands a chunk. */
export interface MiddlewareChunkTransformedEvent extends BaseEventContext {
  requestId: string
  streamId: string
  middlewareName: string
  originalChunkType: string
  resultCount: number
  wasDropped: boolean
}

// ===========================
// Tool Events
// ===========================

/** Emitted when tool approval is required. */
export interface ToolsApprovalRequestedEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  toolCallId: string
  toolName: string
  input: unknown
  approvalId: string
}

/** Emitted when tool input is available for client execution. */
export interface ToolsInputAvailableEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  toolCallId: string
  toolName: string
  input: unknown
}

/** Emitted when a tool call completes with a result. */
export interface ToolsCallCompletedEvent extends BaseEventContext {
  requestId?: string
  streamId: string
  messageId?: string
  toolCallId: string
  toolName: string
  result: unknown
  duration: number
}

/** Emitted when a client tool result is added. */
export interface ToolsResultAddedEvent extends BaseEventContext {
  toolCallId: string
  toolName: string
  output: unknown
  state: 'output-available' | 'output-error'
}

/** Emitted when tool call state changes on the client. */
export interface ToolsCallUpdatedEvent extends BaseEventContext {
  streamId: string
  messageId: string
  toolCallId: string
  toolName: string
  state: ToolCallState
  arguments: string
}

// ===========================
// Summarize Events
// ===========================

/** Emitted when summarize starts. */
export interface SummarizeRequestStartedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  inputLength: number
}

/** Emitted when summarize completes. */
export interface SummarizeRequestCompletedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  inputLength: number
  outputLength: number
  duration: number
}

/** Emitted when summarize usage metrics are available. */
export interface SummarizeUsageEvent extends BaseEventContext {
  requestId: string
  model: string
  usage: TokenUsage
}

// ===========================
// Rerank Events
// ===========================

/** Emitted when a rerank request starts. */
export interface RerankRequestStartedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  /** Number of documents submitted for reranking. */
  documentCount: number
}

/** Emitted when rerank completes. */
export interface RerankRequestCompletedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  /** Number of documents submitted for reranking. */
  documentCount: number
  /** Number of ranked results returned (after any `topN`). */
  resultCount: number
  duration: number
}

/** Emitted when rerank usage metrics are available. */
export interface RerankUsageEvent extends BaseEventContext {
  requestId: string
  model: string
  usage: TokenUsage
}

// ===========================
// Evaluate Events
// ===========================

/** Emitted when an evaluate request starts. */
export interface EvaluateRequestStartedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  /** Number of questions submitted for evaluation. */
  questionCount: number
}

/** Emitted when evaluate completes. */
export interface EvaluateRequestCompletedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  /** Number of questions submitted for evaluation. */
  questionCount: number
  duration: number
}

/** Emitted when evaluate usage metrics are available. */
export interface EvaluateUsageEvent extends BaseEventContext {
  requestId: string
  model: string
  usage: TokenUsage
}

// ===========================
// Image Events
// ===========================

/** Emitted when an image request starts. */
export interface ImageRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  prompt: string
  numberOfImages?: number
  size?: string
  /** Count of image conditioning inputs (image-to-image, mask, reference). */
  imageInputCount?: number
  /** Count of video conditioning inputs (video-to-video). */
  videoInputCount?: number
  /** Count of audio conditioning inputs (lipsync, voice reference). */
  audioInputCount?: number
}

/** Emitted when an image request completes. */
export interface ImageRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  images: Array<{ url?: string; b64Json?: string }>
  duration: number
}

/** Emitted when image usage metrics are available. */
export interface ImageUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// Embedding Events
// ===========================

/** Emitted when an embedding request starts. Carries input counts only, never input content. */
export interface EmbeddingRequestStartedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  /** Total number of items being embedded (after single→array normalization). */
  inputCount: number
  /** Count of text-only input items. */
  textInputCount: number
  /** Count of input items containing an image part. */
  imageInputCount: number
  /** Requested output dimensionality, when specified. */
  dimensions?: number
  /** Provider-specific options passed to the embedding request. */
  modelOptions?: Record<string, unknown>
}

/** Emitted when an embedding request completes. */
export interface EmbeddingRequestCompletedEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  embeddingCount: number
  /** Dimensionality of the returned vectors. */
  dimensions?: number
  duration: number
  /** Provider-specific options passed to the embedding request. */
  modelOptions?: Record<string, unknown>
}

/** Emitted when an embedding request fails. */
export interface EmbeddingRequestErrorEvent extends BaseEventContext {
  requestId: string
  provider: string
  model: string
  error: { message: string; name?: string }
  duration: number
  /** Provider-specific options passed to the embedding request. */
  modelOptions?: Record<string, unknown>
}

/** Emitted when embedding usage metrics are available. */
export interface EmbeddingUsageEvent extends BaseEventContext {
  requestId: string
  model: string
  usage: TokenUsage
}

// ===========================
// Speech Events
// ===========================

/** Emitted when a speech request starts. */
export interface SpeechRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  text: string
  voice?: string
  format?: string
  speed?: number
}

/** Emitted when a speech request completes. */
export interface SpeechRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  audio: string
  format: string
  duration: number
  audioDuration?: number
  contentType?: string
}

/** Emitted when speech usage metrics are available. */
export interface SpeechUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// Voice Events
// ===========================

/** Emitted when a voice creation request starts. */
export interface VoiceRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  prompt?: string
  name?: string
  description?: string
  /** Whether reference audio was supplied — the audio itself is never emitted. */
  hasReferenceAudio: boolean
}

/** Emitted when a voice creation request completes. */
export interface VoiceRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  voiceIds: Array<string>
  voiceCount: number
  previewText?: string
  duration: number
}

/** Emitted when voice creation usage metrics are available. */
export interface VoiceUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// Transcription Events
// ===========================

/** Emitted when a transcription request starts. */
export interface TranscriptionRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  language?: string
  prompt?: string
  responseFormat?: string
}

/** Emitted when a transcription request completes. */
export interface TranscriptionRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  text: string
  language?: string
  duration: number
}

/** Emitted when transcription usage metrics are available. */
export interface TranscriptionUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// Audio Events
// ===========================

/** Emitted when an audio generation request starts. */
export interface AudioRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  prompt: string
  duration?: number
}

/**
 * Audio asset carried on completion events. Exactly one of `url` or `b64Json`
 * is present; this mirrors the `GeneratedAudio` contract from `@tanstack/ai`
 * and prevents consumers from reading both fields as present simultaneously.
 */
export type AudioRequestCompletedAudio =
  | {
      url: string
      b64Json?: never
      contentType?: string
      duration?: number
    }
  | {
      url?: never
      b64Json: string
      contentType?: string
      duration?: number
    }

/** Emitted when an audio generation request completes. */
export interface AudioRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  audio: AudioRequestCompletedAudio
  duration: number
}

/** Emitted when an audio generation request fails. */
export interface AudioRequestErrorEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  error: { message: string; name?: string }
  duration: number
}

/** Emitted when a speech generation request fails. */
export interface SpeechRequestErrorEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  error: { message: string; name?: string }
  duration: number
}

/** Emitted when a voice creation request fails. */
export interface VoiceRequestErrorEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  error: { message: string; name?: string }
  duration: number
}

/** Emitted when a transcription request fails. */
export interface TranscriptionRequestErrorEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  error: { message: string; name?: string }
  duration: number
}

/** Emitted when audio usage metrics are available. */
export interface AudioUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// Video Events
// ===========================

/** Emitted when a video request starts. */
export interface VideoRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  requestType: 'create' | 'status' | 'url'
  jobId?: string
  prompt?: string
  size?: string
  duration?: number
}

/** Emitted when a video request completes. */
export interface VideoRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  requestType: 'create' | 'status' | 'url'
  jobId?: string
  status?: 'pending' | 'processing' | 'completed' | 'failed'
  progress?: number
  url?: string
  error?: string
  duration: number
}

/** Emitted when video usage metrics are available. */
export interface VideoUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// World Events
// ===========================

/** Emitted when a world generation request starts. */
export interface WorldRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  prompt: string
  modelOptions?: Record<string, unknown>
}

/** Emitted when a world generation request completes. */
export interface WorldRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  prompt: string
  status: 'ready' | 'waiting'
  duration: number
  modelOptions?: Record<string, unknown>
}

/** Emitted when a world generation request fails. */
export interface WorldRequestErrorEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  error: { message: string; name?: string }
  duration: number
  modelOptions?: Record<string, unknown>
}

/** Emitted when world usage metrics are available. */
export interface WorldUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
  modelOptions?: Record<string, unknown>
}

// ===========================
// Motion Events
// ===========================

/**
 * Emitted when a motion request starts. `requestType` is `create` for a
 * submit (or a whole stream) and `status` for a poll.
 */
export interface Motion3dRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  requestType: 'create' | 'status'
  prompt?: string
  jobId?: string
  modelOptions?: Record<string, unknown>
}

/** Emitted when a motion request completes. */
export interface Motion3dRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  requestType: 'create' | 'status'
  jobId: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  /** Number of asset files, when the motion finished */
  assetCount?: number
  error?: string
  duration: number
}

/** Emitted when a motion request fails. */
export interface Motion3dRequestErrorEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  requestType: 'create' | 'status'
  jobId?: string
  error: { message: string; name?: string }
  duration: number
}

/** Emitted when motion usage metrics are available. */
export interface Motion3dUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
}

// ===========================
// Live Events
// ===========================

/** Emitted when a live generation request starts. */
export interface LiveVideoRequestStartedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  prompt: string
  modelOptions?: Record<string, unknown>
}

/** Emitted when a live generation request completes. */
export interface LiveVideoRequestCompletedEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  prompt: string
  status: 'ready' | 'waiting'
  duration: number
  modelOptions?: Record<string, unknown>
}

/** Emitted when a live generation request fails. */
export interface LiveVideoRequestErrorEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  provider: string
  model: string
  error: { message: string; name?: string }
  duration: number
  modelOptions?: Record<string, unknown>
}

/** Emitted when live usage metrics are available. */
export interface LiveVideoUsageEvent extends BaseEventContext {
  requestId: string
  threadId?: string
  runId?: string
  model: string
  usage: TokenUsage
  modelOptions?: Record<string, unknown>
}

// ---------------------------------------------------------------------------
// Compaction events
// ---------------------------------------------------------------------------

/** One message in a compaction preview list. */
export interface CompactionMessagePreview {
  role: string
  tokens: number
  text: string
}

/** Emitted when `withCompaction` starts rewriting provider context. */
export interface CompactionStartedEvent extends BaseEventContext {
  before?: number
  messagesBefore?: number
  reusedCheckpoint?: boolean
  maxTokens?: number
  strategyKey?: string
}

/** Emitted when `withCompaction` has a compacted transcript to inspect. */
export interface CompactionStateEvent extends BaseEventContext {
  /** Estimated tokens before compaction. */
  before: number
  /** Estimated tokens after compaction. */
  after: number
  /** Message count before compaction. */
  messagesBefore: number
  /** Message count after compaction. */
  messagesAfter: number
  /** True when a persisted checkpoint supplied the compacted prefix. */
  reusedCheckpoint: boolean
  /** Token budget that triggered compaction. */
  maxTokens?: number
  /** Strategy identity from `withCompaction`. */
  strategyKey?: string
  /** Messages removed or rewritten. */
  dropped?: Array<CompactionMessagePreview>
  /** Messages the model will see after compaction. */
  result?: Array<CompactionMessagePreview>
}

/** Emitted when `withCompaction` finishes rewriting provider context. */
export interface CompactionEndedEvent extends BaseEventContext {
  after?: number
  messagesAfter?: number
  reusedCheckpoint?: boolean
  maxTokens?: number
  strategyKey?: string
  durationMs?: number
}

// ---------------------------------------------------------------------------
// Memory events
// ---------------------------------------------------------------------------

/**
 * Wire/devtools payload for a **known** memory scope.
 *
 * Structural mirror of `Scope` from `@tanstack/ai` (`threadId` required when
 * present). Not an isolation authority — adapters use real `MemoryScope` /
 * `Scope`. Lives here so `@tanstack/ai-event-client` does not import
 * `@tanstack/ai` (dependency cycle).
 *
 * When identity is unknown (e.g. the scope resolver threw before producing a
 * scope), omit the field entirely on {@link MemoryErrorEvent} — do not send a
 * partial or empty-string scope.
 */
export type MemoryScopeLite = {
  threadId: string
  userId?: string
  tenantId?: string
  /** Reserved on `Scope`; carried for display/identity parity. */
  namespace?: string
}

/** Emitted when the middleware begins a `recall` for the current turn. */
export interface MemoryRetrieveStartedEvent extends BaseEventContext {
  scope: MemoryScopeLite
  /** Adapter id (e.g. 'in-memory', 'hindsight'). */
  adapter: string
  /** Recall query text (typically the last user message). */
  query: string
}

/** Emitted when `recall` returns, before the result is injected into the prompt. */
export interface MemoryRetrieveCompletedEvent extends BaseEventContext {
  scope: MemoryScopeLite
  adapter: string
  /** Number of discrete fragments returned (0 when the adapter synthesizes). */
  fragmentCount: number
  /** Whether the recall result injected any tools this turn. */
  hasTools: boolean
  /** Length (chars) of the rendered system-prompt block. */
  systemPromptChars: number
  durationMs: number
}

/** Emitted when the middleware begins a deferred `save` for the finished turn. */
export interface MemoryPersistStartedEvent extends BaseEventContext {
  scope: MemoryScopeLite
  adapter: string
}

/** Emitted when a deferred `save` completes. */
export interface MemoryPersistCompletedEvent extends BaseEventContext {
  scope: MemoryScopeLite
  adapter: string
  /** Total receipts returned by `save`. */
  receiptCount: number
  /** Receipts with `ok: true`. */
  okCount: number
  durationMs: number
}

/** Emitted when a `recall` or `save` throws. Memory failures are non-fatal. */
export interface MemoryErrorEvent extends BaseEventContext {
  /**
   * Scope when it was already resolved before the failure. Omitted when the
   * resolver itself failed or never ran — there is no fake empty scope.
   */
  scope?: MemoryScopeLite
  adapter: string
  phase: 'recall' | 'save'
  error: { name: string; message: string }
}

/** A flat fact row, mirroring `MemoryFact` from `@tanstack/ai-memory`. */
export interface MemoryFactLite {
  id: string
  text: string
  source?: string
  createdAt?: string
}

/**
 * Emitted after a successful `save` when the adapter supports introspection
 * (`inspect`/`listFacts`), carrying the current stored state for the scope so
 * DevTools can render "what's in memory". Adapters without introspection never
 * emit this — DevTools then falls back to the metrics-only timeline. Structurally
 * decoupled from `@tanstack/ai-memory` (mirrors `MemorySnapshot` + `MemoryFact`).
 */
export interface MemorySnapshotEvent extends BaseEventContext {
  scope: MemoryScopeLite
  adapter: string
  /** ISO timestamp the snapshot was taken (from `MemorySnapshot.takenAt`). */
  takenAt: string
  /** Adapter-defined `inspect()` payload (e.g. `{ records: [...] }`). */
  data: unknown
  /** Flat fact list from `listFacts()`; `[]` when the adapter lacks it. */
  facts: Array<MemoryFactLite>
}

/** Emitted when portable `withSkills` sends its catalog over the chat stream. */
export interface SkillsSnapshotEvent extends BaseEventContext {
  catalog: Array<{ name: string; description: string }>
  activated: Array<string>
}

/** One tool of an {@link MCPServerSnapshot}. */
export interface MCPToolSnapshot {
  /** The name the model sees, with the client prefix. */
  name: string
  description?: string
  /** Hints from the server. A missing hint means that the server sent none. */
  readOnly?: boolean
  destructive?: boolean
  /** The model must discover this tool before it can call it. */
  lazy?: boolean
  needsApproval?: boolean
}

/** One MCP server of a `chat({ mcp })` run. */
export interface MCPServerSnapshot {
  /** The client prefix. Absent when the client has none. */
  prefix?: string
  /** Name and version from the server's handshake. */
  name?: string
  version?: string
  /** The subagent that uses this server. Absent for the root run. */
  agent?: string
  tools: Array<MCPToolSnapshot>
  /** Why tool discovery failed. The model gets no tools from this server. */
  error?: string
}

/** Emitted when `chat({ mcp })` sends its servers over the chat stream. */
export interface MCPSnapshotEvent extends BaseEventContext {
  servers: Array<MCPServerSnapshot>
}

// ===========================
// Client Events
// ===========================

/** Emitted when a client is created. */
export interface ClientCreatedEvent extends BaseEventContext {
  clientId: string
  initialMessageCount: number
}

/** Emitted when client loading state changes. */
export interface ClientLoadingChangedEvent extends BaseEventContext {
  clientId: string
  isLoading: boolean
}

/** Emitted when client error state changes. */
export interface ClientErrorChangedEvent extends BaseEventContext {
  clientId: string
  error: string | null
}

/** Emitted when client messages are cleared. */
export interface ClientMessagesClearedEvent extends BaseEventContext {
  clientId: string
}

/** Emitted when client is reloaded. */
export interface ClientReloadedEvent extends BaseEventContext {
  clientId: string
  fromMessageIndex: number
}

/** Emitted when client stops. */
export interface ClientStoppedEvent extends BaseEventContext {
  clientId: string
}

export interface DevtoolsOpenedEvent extends BaseEventContext {}

export interface DevtoolsClosedEvent extends BaseEventContext {}

export interface DevtoolsRequestStateEvent extends BaseEventContext {
  targetHookId?: string
}

export interface HookRegisteredEvent extends BaseEventContext {
  hookId: string
  hookName: string
  displayName?: string
  framework?: string
  outputKind?: 'chat' | 'text' | 'structured' | 'image' | 'video' | 'audio'
  lifecycle: 'mounted' | 'active' | 'streaming' | 'errored' | 'stale'
}

export interface HookUpdatedEvent extends HookRegisteredEvent {}

export interface HookUnregisteredEvent extends BaseEventContext {
  hookId: string
  hookName?: string
  displayName?: string
  framework?: string
  outputKind?: 'chat' | 'text' | 'structured' | 'image' | 'video' | 'audio'
  reason?: 'disposed' | 'unmounted'
}

export interface HookStateSnapshotEvent extends BaseEventContext {
  hookId: string
  hookName: string
  displayName?: string
  framework?: string
  outputKind?: 'chat' | 'text' | 'structured' | 'image' | 'video' | 'audio'
  state: Record<string, unknown>
}

export interface RunLifecycleEvent extends BaseEventContext {
  hookId?: string
  threadId?: string
  runId: string
  status:
    | 'created'
    | 'started'
    | 'updated'
    | 'completed'
    | 'errored'
    | 'cancelled'
  error?: string
}

export interface ToolsRegisteredEvent extends BaseEventContext {
  hookId: string
  hookName?: string
  displayName?: string
  framework?: string
  outputKind?: 'chat' | 'text' | 'structured' | 'image' | 'video' | 'audio'
  tools: Array<{
    name: string
    description?: string
    inputSchema?: unknown
    outputSchema?: unknown
    needsApproval?: boolean
    metadata?: unknown
  }>
}

export interface DevtoolsToolFixtureApplyEvent extends BaseEventContext {
  fixtureId?: string
  hookId?: string
  threadId?: string
  runId?: string
  toolName: string
  input: unknown
  output: unknown
  execute?: boolean
  message?: {
    id: string
    role: 'system' | 'user' | 'assistant' | 'activity'
    parts: Array<unknown>
    createdAt?: number | string
  }
  toolCallId?: string
  messageId?: string
  errorText?: string
}

export interface DevtoolsToolFixtureAppliedEvent extends DevtoolsToolFixtureApplyEvent {
  hookId: string
  messageId: string
  toolCallId: string
}

export interface AIDevtoolsEventMap {
  // Devtools lifecycle
  'devtools:opened': DevtoolsOpenedEvent
  'devtools:closed': DevtoolsClosedEvent
  'devtools:request-state': DevtoolsRequestStateEvent

  // Hook registry
  'hook:registered': HookRegisteredEvent
  'hook:updated': HookUpdatedEvent
  'hook:unregistered': HookUnregisteredEvent
  'hook:state-snapshot': HookStateSnapshotEvent

  // Run lifecycle
  'run:created': RunLifecycleEvent
  'run:started': RunLifecycleEvent
  'run:updated': RunLifecycleEvent
  'run:completed': RunLifecycleEvent
  'run:errored': RunLifecycleEvent
  'run:cancelled': RunLifecycleEvent

  // Text events
  'text:request:started': TextRequestStartedEvent
  'text:request:completed': TextRequestCompletedEvent
  'text:message:created': TextMessageCreatedEvent
  'text:message:user': TextMessageUserEvent
  'text:chunk:content': TextChunkContentEvent
  'text:chunk:tool-call': TextChunkToolCallEvent
  'text:chunk:tool-result': TextChunkToolResultEvent
  'text:chunk:thinking': TextChunkThinkingEvent
  'text:chunk:done': TextChunkDoneEvent
  'text:chunk:error': TextChunkErrorEvent
  'text:usage': TextUsageEvent

  // Structured output events
  'structured-output:started': StructuredOutputStartedEvent
  'structured-output:updated': StructuredOutputUpdatedEvent
  'structured-output:completed': StructuredOutputCompletedEvent
  'structured-output:errored': StructuredOutputErroredEvent

  // Iteration events
  'text:iteration:started': TextIterationStartedEvent
  'text:iteration:completed': TextIterationCompletedEvent

  // Middleware events
  'middleware:hook:executed': MiddlewareHookExecutedEvent
  'middleware:config:transformed': MiddlewareConfigTransformedEvent
  'middleware:chunk:transformed': MiddlewareChunkTransformedEvent

  // Tool events
  'tools:approval:requested': ToolsApprovalRequestedEvent
  'tools:input:available': ToolsInputAvailableEvent
  'tools:call:completed': ToolsCallCompletedEvent
  'tools:result:added': ToolsResultAddedEvent
  'tools:call:updated': ToolsCallUpdatedEvent
  'tools:registered': ToolsRegisteredEvent
  'devtools:tool-fixture:apply': DevtoolsToolFixtureApplyEvent
  'devtools:tool-fixture:applied': DevtoolsToolFixtureAppliedEvent

  // Summarize events
  'summarize:request:started': SummarizeRequestStartedEvent
  'summarize:request:completed': SummarizeRequestCompletedEvent
  'summarize:usage': SummarizeUsageEvent

  // Rerank events
  'rerank:request:started': RerankRequestStartedEvent
  'rerank:request:completed': RerankRequestCompletedEvent
  'rerank:usage': RerankUsageEvent

  // Evaluate events
  'evaluate:request:started': EvaluateRequestStartedEvent
  'evaluate:request:completed': EvaluateRequestCompletedEvent
  'evaluate:usage': EvaluateUsageEvent

  // Image events
  'image:request:started': ImageRequestStartedEvent
  'image:request:completed': ImageRequestCompletedEvent
  'image:usage': ImageUsageEvent

  // Embedding events
  'embedding:request:started': EmbeddingRequestStartedEvent
  'embedding:request:completed': EmbeddingRequestCompletedEvent
  'embedding:request:error': EmbeddingRequestErrorEvent
  'embedding:usage': EmbeddingUsageEvent

  // Speech events
  'speech:request:started': SpeechRequestStartedEvent
  'speech:request:completed': SpeechRequestCompletedEvent
  'speech:request:error': SpeechRequestErrorEvent
  'speech:usage': SpeechUsageEvent
  'voice:request:started': VoiceRequestStartedEvent
  'voice:request:completed': VoiceRequestCompletedEvent
  'voice:request:error': VoiceRequestErrorEvent
  'voice:usage': VoiceUsageEvent

  // Transcription events
  'transcription:request:started': TranscriptionRequestStartedEvent
  'transcription:request:completed': TranscriptionRequestCompletedEvent
  'transcription:request:error': TranscriptionRequestErrorEvent
  'transcription:usage': TranscriptionUsageEvent

  // Audio events
  'audio:request:started': AudioRequestStartedEvent
  'audio:request:completed': AudioRequestCompletedEvent
  'audio:request:error': AudioRequestErrorEvent
  'audio:usage': AudioUsageEvent

  // Video events
  'video:request:started': VideoRequestStartedEvent
  'video:request:completed': VideoRequestCompletedEvent
  'video:usage': VideoUsageEvent

  // World events
  'world:request:started': WorldRequestStartedEvent
  'world:request:completed': WorldRequestCompletedEvent
  'world:request:error': WorldRequestErrorEvent
  'world:usage': WorldUsageEvent

  // Motion events
  'motion3d:request:started': Motion3dRequestStartedEvent
  'motion3d:request:completed': Motion3dRequestCompletedEvent
  'motion3d:request:error': Motion3dRequestErrorEvent
  'motion3d:usage': Motion3dUsageEvent

  // Live events
  'liveVideo:request:started': LiveVideoRequestStartedEvent
  'liveVideo:request:completed': LiveVideoRequestCompletedEvent
  'liveVideo:request:error': LiveVideoRequestErrorEvent
  'liveVideo:usage': LiveVideoUsageEvent

  // Client events
  'client:created': ClientCreatedEvent
  'client:loading:changed': ClientLoadingChangedEvent
  'client:error:changed': ClientErrorChangedEvent
  'client:messages:cleared': ClientMessagesClearedEvent
  'client:reloaded': ClientReloadedEvent
  'client:stopped': ClientStoppedEvent

  // Compaction events
  'compaction:started': CompactionStartedEvent
  'compaction:state': CompactionStateEvent
  'compaction:ended': CompactionEndedEvent

  // Memory events
  'memory:retrieve:started': MemoryRetrieveStartedEvent
  'memory:retrieve:completed': MemoryRetrieveCompletedEvent
  'memory:persist:started': MemoryPersistStartedEvent
  'memory:persist:completed': MemoryPersistCompletedEvent
  'memory:error': MemoryErrorEvent
  'memory:snapshot': MemorySnapshotEvent
  'skills:snapshot': SkillsSnapshotEvent

  // MCP events
  'mcp:snapshot': MCPSnapshotEvent
}

class AiEventClient extends EventClient<AIDevtoolsEventMap> {
  private listenerCount = 0

  constructor() {
    super({
      pluginId: 'tanstack-ai-devtools',
    })
  }

  private trackSubscription(unsubscribe: () => void): () => void {
    this.listenerCount++
    let active = true
    return () => {
      if (!active) return
      active = false
      if (this.listenerCount > 0) {
        this.listenerCount--
      }
      unsubscribe()
    }
  }

  override on<TEvent extends keyof AIDevtoolsEventMap & string>(
    eventSuffix: TEvent,
    cb: (event: {
      type: TEvent
      payload: AIDevtoolsEventMap[TEvent]
      pluginId?: string
    }) => void,
    options?: {
      withEventTarget?: boolean
      internal?: boolean
    },
  ): () => void {
    const unsub = super.on(eventSuffix, cb, options)
    return options?.internal ? unsub : this.trackSubscription(unsub)
  }

  override onAll(
    cb: Parameters<EventClient<AIDevtoolsEventMap>['onAll']>[0],
  ): () => void {
    return this.trackSubscription(super.onAll(cb))
  }

  override onAllPluginEvents(
    cb: Parameters<EventClient<AIDevtoolsEventMap>['onAllPluginEvents']>[0],
  ): () => void {
    return this.trackSubscription(super.onAllPluginEvents(cb))
  }

  hasActiveListeners(): boolean {
    if (this.listenerCount > 0) return true
    const globalTarget = (
      globalThis as { __TANSTACK_EVENT_TARGET__?: EventTarget | null }
    ).__TANSTACK_EVENT_TARGET__
    return Boolean(globalTarget)
  }
}

const aiEventClientKey = Symbol.for('tanstack.ai.devtools.eventClient')

function getAiEventClient(): AiEventClient {
  const global = globalThis as typeof globalThis & {
    [aiEventClientKey]?: AiEventClient
  }
  const existing = global[aiEventClientKey]
  if (existing) return existing

  const eventClient = new AiEventClient()
  global[aiEventClientKey] = eventClient
  return eventClient
}

const aiEventClient = getAiEventClient()

export { aiEventClient }

export function hasAIDevtoolsListeners(): boolean {
  return typeof aiEventClient.hasActiveListeners === 'function'
    ? aiEventClient.hasActiveListeners()
    : true
}

export function emitAIDevtoolsEvent<
  TEvent extends keyof AIDevtoolsEventMap & string,
>(eventName: TEvent, payload: AIDevtoolsEventMap[TEvent]): void {
  aiEventClient.emit(eventName, payload)
}

export function dispatchAIDevtoolsEvent<
  TEvent extends keyof AIDevtoolsEventMap & string,
>(eventName: TEvent, payload: AIDevtoolsEventMap[TEvent]): void {
  if (
    typeof window === 'undefined' ||
    typeof window.dispatchEvent !== 'function' ||
    typeof CustomEvent === 'undefined'
  ) {
    return
  }

  window.dispatchEvent(
    new CustomEvent('tanstack-dispatch-event', {
      detail: aiEventClient.createEventPayload(eventName, payload),
    }),
  )
}

// Devtools middleware
export {
  devtoolsMiddleware,
  type DevtoolsChatMiddleware,
} from './devtools-middleware.js'
