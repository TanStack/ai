export { AudioRecorder } from './audio-recorder'
export type {
  AudioRecorderOptions,
  AudioRecorderState,
  AudioRecording,
  InferAudioRecordingOutput,
} from './audio-recorder'
export { ChatClient } from './chat-client'
export { InterruptManager } from './interrupt-manager'
export type {
  InterruptManagerHydration,
  InterruptManagerOptions,
  InterruptManagerSubmission,
} from './interrupt-manager'
export { createMcpAppBridge } from './mcp-app-bridge'
export type { McpAppBridge, CreateMcpAppBridgeOptions } from './mcp-app-bridge'
export { genUiSurfaces, type GenUiSurfacesOptions } from './gen-ui'
export type {
  GenUIAdapter,
  GenUIClientAdapter,
  GenUIMessageLike,
  GenUISurface,
  GenUISurfaceIssue,
  GenUISurfaceStatus,
  InferGenUISurface,
} from '@tanstack/ai/client'
export {
  getWebMCPTools,
  registerWebMCPTools,
  subscribeWebMCPTools,
} from './web-mcp-tools'
export type {
  GetWebMCPToolsOptions,
  RegisterWebMCPToolsOptions,
  SubscribeWebMCPToolsOptions,
  WebMCPPageTool,
  WebMCPToolAnnotations,
  WebMCPToolOptions,
  WebMCPToolOptionsByName,
} from './web-mcp-tools'
export { RealtimeClient } from './realtime-client'
export { GenerationClient } from './generation-client'
export { VideoGenerationClient } from './video-generation-client'
export type {
  // Core message types (re-exported from @tanstack/ai via types.ts)
  UIMessage,
  MessagePart,
  TextPart,
  ToolCallPart,
  ToolResultPart,
  ThinkingPart,
  ActivityPart,
  StructuredOutputPart,
  SubagentPart,
  SubagentPartOf,
  SubagentHandle,
  SubagentHandleOf,
  SubagentHandles,
  SubagentClientAgent,
  SubagentStatus,
  // Client configuration types
  ChatClientPersistence,
  ChatPersistedState,
  ChatPersistenceOption,
  ChatPersistenceOptions,
  ChatStorageAdapter,
  ChatClientOptions,
  ChatPendingInterrupt,
  BoundInterruptBase,
  BoundInterrupts,
  ChatInterrupt,
  ChatInterruptState,
  GenericAGUIInterrupt,
  GenericInterrupt,
  RegisteredGenericInterrupt,
  ResolvableChatInterrupt,
  UnboundInterrupt,
  InterruptItemStatus,
  ToolApprovalInterrupt,
  ServerToolApprovalInterrupt,
  ClientContextOptionFromTools,
  ChatResumeState,
  ChatRequestBody,
  InferChatMessages,
  InferredClientContext,
  ChatClientSnapshot,
  ChatClientState,
  ConnectionStatus,
  ChatFetcher,
  ChatFetcherInput,
  ChatFetcherOptions,
  ChatTransport,
  DistributedOmit,
  MultimodalContent,
  QueuedMessage,
  WhenBusy,
  QueueBusyReason,
  QueueConfig,
  QueueStrategy,
  QueueOption,
  SendMessageOptions,
} from './types'
// Generation client types
export type {
  InferGenerationOutput,
  InferGenerationOutputFromReturn,
  GenerationClientSnapshot,
  GenerationClientState,
  VideoGenerationClientSnapshot,
  GenerationPersistenceOptions,
  GenerationClientOptions,
  GenerationFetcher,
  GenerationFetcherOptions,
  GenerationTransport,
  VideoGenerationClientOptions,
  VideoStatusInfo,
  VideoGenerateResult,
  ImageGenerateInput,
  AudioGenerateInput,
  SpeechGenerateInput,
  TranscriptionGenerateInput,
  SummarizeGenerateInput,
  VideoGenerateInput,
  Model3dGenerateInput,
  GenerationRestoredResult,
} from './generation-types'
export { GENERATION_EVENTS } from './generation-types'
// Per-activity result reconstruction mappers (used by the framework hooks to
// repaint a typed `result` on restore)
export {
  reconstructImageResult,
  reconstructAudioResult,
  reconstructSpeechResult,
  reconstructTranscriptionResult,
  reconstructSummarizeResult,
} from './generation-reconstruct'
export { UnsupportedResponseStreamError } from './response-stream'
export { clientTools, createChatClientOptions } from './types'
// Web storage adapters for durable chat persistence (messages + resume snapshot)
export {
  localStoragePersistence,
  sessionStoragePersistence,
  indexedDBPersistence,
  StorageUnavailableError,
} from './storage-adapters'
export type {
  WebStoragePersistenceOptions,
  IndexedDBPersistenceOptions,
} from './storage-adapters'
export {
  createAIDevtoolsGenerationPreview,
  type AIDevtoolsClientMetadata,
  type AIDevtoolsDisplayOptions,
  type AIDevtoolsGenerationMediaItem,
  type AIDevtoolsGenerationPreview,
  type AIDevtoolsGenerationProgress,
  type AIDevtoolsGenerationVideoJob,
} from './devtools-preview'
export type {
  ExtractToolNames,
  ExtractToolInput,
  ExtractToolOutput,
} from './tool-types'
export type {
  AnyClientTool,
  Interrupt,
  PersistedArtifactActivity,
  PersistedArtifactRef,
  PersistedArtifactRole,
  RunAgentResumeItem,
  RunFinishedOutcome,
} from '@tanstack/ai/client'
export type {
  RealtimeClientBaseOptions,
  RealtimeClientOptions,
  RealtimeClientState,
  RealtimeStateChangeCallback,
} from './realtime-types'
export {
  fetchServerSentEvents,
  fetchHttpStream,
  fetchJson,
  xhrServerSentEvents,
  xhrHttpStream,
  stream,
  rpcStream,
  webSocket,
  StreamTruncatedError,
  DurableStreamIncompleteError,
  StreamHttpError,
  StreamReconnectLimitError,
  createReconnectTracker,
  type ReconnectTracker,
  type ConnectConnectionAdapter,
  type ChatHydrateOptions,
  type ChatHydrationResult,
  type ConnectionAdapter,
  type GenerationHydrationResult,
  type FetchConnectionOptions,
  type FetchJsonOptions,
  type ReconnectOptions,
  type ResumableConnectConnectionAdapter,
  type RunAgentInputContext,
  type ChatRunConfig,
  type StreamConnectionHandlers,
  type SubscribeConnectionAdapter,
  type WebSocketConnectionOptions,
  type XhrConnectionOptions,
} from './connection-adapters'

// Re-export message converters from @tanstack/ai
export {
  uiMessageToModelMessages,
  modelMessageToUIMessage,
  modelMessagesToUIMessages,
  convertMessagesToModelMessages,
  normalizeToUIMessage,
  generateMessageId,
} from '@tanstack/ai/client'

// Re-export stream processing from @tanstack/ai (shared implementation)
export {
  StreamProcessor,
  ImmediateStrategy,
  PunctuationStrategy,
  BatchStrategy,
  WordBoundaryStrategy,
  SmoothStrategy,
  CompositeStrategy,
  parsePartialJSON,
  PartialJSONParser,
  defaultJSONParser,
  type ChunkStrategy,
  type SmoothStrategyOptions,
  type TextSegmenter,
  type StreamProcessorOptions,
  type StreamProcessorEvents,
  type InternalToolCallState,
  type ToolCallState,
  type ToolResultState,
  type JSONParser,
  type ChunkRecording,
  type ProcessorResult,
  type ProcessorState,
} from '@tanstack/ai/client'
