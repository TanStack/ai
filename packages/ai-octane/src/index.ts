export { useChat } from './use-chat.tsrx'
export { createChatHook } from './create-chat-hook'
export { useRealtimeChat } from './use-realtime-chat.tsrx'
export { useMcpAppBridge } from './use-mcp-app-bridge.tsrx'
export type { UseMcpAppBridgeOptions } from './use-mcp-app-bridge.tsrx'
export {
  usePageWebMCPTools,
  useRegisterWebMCPTools,
} from './use-web-mcp-tools.tsrx'
export type {
  UsePageWebMCPToolsOptions,
  UseRegisterWebMCPToolsOptions,
} from './use-web-mcp-tools.tsrx'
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

export { useGeneration } from './use-generation.tsrx'
export type {
  UseGenerationOptions,
  UseGenerationReturn,
} from './use-generation.tsrx'
export { useGenerateImage } from './use-generate-image.tsrx'
export type {
  UseGenerateImageOptions,
  UseGenerateImageReturn,
} from './use-generate-image.tsrx'
export { useGenerate3dModel } from './use-generate-3d-model.tsrx'
export type {
  UseGenerate3dModelOptions,
  UseGenerate3dModelReturn,
} from './use-generate-3d-model.tsrx'
export { useGenerateAudio } from './use-generate-audio.tsrx'
export type {
  UseGenerateAudioOptions,
  UseGenerateAudioReturn,
} from './use-generate-audio.tsrx'
export { useGenerateSpeech } from './use-generate-speech.tsrx'
export type {
  UseGenerateSpeechOptions,
  UseGenerateSpeechReturn,
} from './use-generate-speech.tsrx'
export { useTranscription } from './use-transcription.tsrx'
export type {
  UseTranscriptionOptions,
  UseTranscriptionReturn,
} from './use-transcription.tsrx'
export { useSummarize } from './use-summarize.tsrx'
export type {
  UseSummarizeOptions,
  UseSummarizeReturn,
} from './use-summarize.tsrx'
export { useGenerateVideo } from './use-generate-video.tsrx'
export type {
  UseGenerateVideoOptions,
  UseGenerateVideoReturn,
} from './use-generate-video.tsrx'
export { useAudioRecorder } from './use-audio-recorder.tsrx'
export type {
  UseAudioRecorderOptions,
  UseAudioRecorderReturn,
} from './use-audio-recorder.tsrx'

// Re-export from ai-client for convenience (mirror upstream index.ts)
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
  webSocket,
  fetchServerSentEvents,
  fetchHttpStream,
  fetchJson,
  xhrServerSentEvents,
  xhrHttpStream,
  stream,
  rpcStream,
  createChatClientOptions,
  createMcpAppBridge,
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
  type InferChatMessages,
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
