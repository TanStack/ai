export { useChat } from './use-chat'
export { createChatHook } from './create-chat-hook'
export { useByok } from './use-byok'
export { useRealtimeChat } from './use-realtime-chat'
export { useMcpAppBridge } from './use-mcp-app-bridge'
export type { UseMcpAppBridgeOptions } from './use-mcp-app-bridge'
export { useGenUi, type UseGenUiOptions } from './use-gen-ui'
export { usePageWebMCPTools, useRegisterWebMCPTools } from './use-web-mcp-tools'
export type {
  UsePageWebMCPToolsOptions,
  UseRegisterWebMCPToolsOptions,
} from './use-web-mcp-tools'
export type {
  DeepPartial,
  UseChatOptions,
  UseChatReturn,
  UIMessage,
  ChatRequestBody,
  QueuedMessage,
  SendMessageOptions,
  WhenBusy,
  QueueConfig,
  QueueStrategy,
  QueueOption,
} from './types'
export type {
  UseRealtimeChatOptions,
  UseRealtimeChatReturn,
} from './realtime-types'

// Generation hooks
export { useGeneration } from './use-generation'
export type {
  UseGenerationOptions,
  UseGenerationReturn,
} from './use-generation'

export { useGenerateImage } from './use-generate-image'
export type {
  UseGenerateImageOptions,
  UseGenerateImageReturn,
} from './use-generate-image'

export { useGenerate3dModel } from './use-generate-3d-model'
export type {
  UseGenerate3dModelOptions,
  UseGenerate3dModelReturn,
} from './use-generate-3d-model'

export { useGenerateAudio } from './use-generate-audio'
export type {
  UseGenerateAudioOptions,
  UseGenerateAudioReturn,
} from './use-generate-audio'

export { useGenerateSpeech } from './use-generate-speech'
export type {
  UseGenerateSpeechOptions,
  UseGenerateSpeechReturn,
} from './use-generate-speech'

export { useTranscription } from './use-transcription'
export type {
  UseTranscriptionOptions,
  UseTranscriptionReturn,
} from './use-transcription'

export { useSummarize } from './use-summarize'
export type { UseSummarizeOptions, UseSummarizeReturn } from './use-summarize'

export { useGenerateVideo } from './use-generate-video'
export type {
  UseGenerateVideoOptions,
  UseGenerateVideoReturn,
} from './use-generate-video'

export { useAudioRecorder } from './use-audio-recorder'
export type {
  UseAudioRecorderOptions,
  UseAudioRecorderReturn,
} from './use-audio-recorder'

// Re-export from ai-client for convenience
export {
  AudioRecorder,
  ChatClient,
  InterruptManager,
  RealtimeClient,
  GenerationClient,
  VideoGenerationClient,
  GENERATION_EVENTS,
  reconstructImageResult,
  reconstructAudioResult,
  reconstructSpeechResult,
  reconstructTranscriptionResult,
  reconstructSummarizeResult,
  UnsupportedResponseStreamError,
  createAIDevtoolsGenerationPreview,
  StreamTruncatedError,
  DurableStreamIncompleteError,
  StreamHttpError,
  StreamReconnectLimitError,
  uiMessageToModelMessages,
  modelMessageToUIMessage,
  modelMessagesToUIMessages,
  convertMessagesToModelMessages,
  normalizeToUIMessage,
  generateMessageId,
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
  registerWebMCPTools,
  getWebMCPTools,
  subscribeWebMCPTools,
  type GetWebMCPToolsOptions,
  type SubscribeWebMCPToolsOptions,
  type WebMCPPageTool,
  clientTools,
  fetchServerSentEvents,
  localStoragePersistence,
  sessionStoragePersistence,
  indexedDBPersistence,
  StorageUnavailableError,
  type ChatClientPersistence,
  type ChatPersistedState,
  type ChatPersistenceOption,
  type ChatStorageAdapter,
  type WebStoragePersistenceOptions,
  type IndexedDBPersistenceOptions,
  fetchHttpStream,
  fetchJson,
  xhrServerSentEvents,
  xhrHttpStream,
  stream,
  rpcStream,
  webSocket,
  createChatClientOptions,
  createMcpAppBridge,
  genUiSurfaces,
  type GenUiSurfacesOptions,
  type GenUIAdapter,
  type GenUIClientAdapter,
  type GenUIMessageLike,
  type GenUISurface,
  type GenUISurfaceIssue,
  type GenUISurfaceStatus,
  type InferGenUISurface,
  type McpAppBridge,
  type CreateMcpAppBridgeOptions,
  type ChatFetcher,
  type ChatFetcherInput,
  type ChatFetcherOptions,
  type ConnectionAdapter,
  type ConnectConnectionAdapter,
  type SubscribeConnectionAdapter,
  type RunAgentInputContext,
  type FetchConnectionOptions,
  type FetchJsonOptions,
  type XhrConnectionOptions,
  type WebSocketConnectionOptions,
  type InferChatMessages,
  type GenericInterrupt,
  type RegisteredGenericInterrupt,
  type GenerationClientState,
  type ImageGenerateInput,
  type Model3dGenerateInput,
  type AudioGenerateInput,
  type SpeechGenerateInput,
  type TranscriptionGenerateInput,
  type SummarizeGenerateInput,
  type VideoGenerateInput,
  type VideoGenerateResult,
  type VideoStatusInfo,
} from '@tanstack/ai-client'
