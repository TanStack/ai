// ===========================
// New tree-shakeable adapters
// ===========================

// Text/Chat adapter
export {
  GeminiTextAdapter,
  createGeminiChat,
  geminiText,
  type GeminiTextConfig,
  type GeminiTextProviderOptions,
} from './adapters/text'

// Summarize - thin factory functions over @tanstack/ai's ChatStreamSummarizeAdapter
export {
  createGeminiSummarize,
  geminiSummarize,
  type GeminiSummarizeConfig,
  type GeminiSummarizeModel,
} from './adapters/summarize'

// Files adapter - upload media to the Gemini Files API and reference by file URI
export {
  GeminiFilesAdapter,
  createGeminiFiles,
  geminiFiles,
  type GeminiFilesConfig,
} from './adapters/files'

// Image adapter
export {
  GeminiImageAdapter,
  createGeminiImage,
  geminiImage,
  type GeminiImageConfig,
} from './adapters/image'
export type {
  GeminiNativeImageConfig,
  GeminiNativeImageProviderOptions,
  GeminiNanoBanana3ImageConfig,
  GeminiNanoBanana3ImageProviderOptions,
  GeminiWebSearchOnlyImageProviderOptions,
  GeminiImageModelProviderOptionsByName,
  // Per-model size narrowing. `GeminiImageModelSizeByName` is the map
  // `generateImage()` applies at the call site; the per-model aliases let you
  // name a single model's set directly. `GeminiNativeImageSize` is the widest
  // union across all native models — prefer the narrower types above it.
  GeminiImageModelSizeByName,
  GeminiStandardImageAspectRatio,
  GeminiExtendedImageAspectRatio,
  GeminiNanoBanana3ImageSize,
  GeminiNanoBanana21ImageSize,
  Gemini31FlashImageSize,
  Gemini31FlashLiteImageSize,
  Gemini3ProImageSize,
  GeminiNativeImageSize,
  // Re-export SDK types for convenience
  SafetySetting,
  ThinkingConfig,
  ImageConfig,
  ContentUnion,
} from './image/image-provider-options'
// These SDK enums are values, so they cannot travel through `export type`.
// Re-exported here so `safetySettings` and `thinkingConfig.thinkingLevel`
// are usable with only `@tanstack/ai-gemini` installed.
export { HarmBlockThreshold, HarmCategory, ThinkingLevel } from './client/enums'

// Files API helpers — upload + poll a file (e.g. video) until it is ACTIVE
export {
  uploadGeminiFile,
  geminiVideoPart,
  type GeminiUploadedFile,
  type GeminiUploadFileOptions,
} from './files/index'

// Embedding adapter - for embedding vectors
export {
  GeminiEmbeddingAdapter,
  createGeminiEmbedding,
  geminiEmbedding,
  type GeminiEmbeddingConfig,
} from './adapters/embedding'
export type { GeminiEmbeddingProviderOptions } from './embedding/embedding-provider-options'

// TTS adapter (experimental)
/**
 * @experimental Gemini TTS is an experimental feature and may change.
 */
export {
  GeminiTTSAdapter,
  createGeminiSpeech,
  geminiSpeech,
  type GeminiTTSConfig,
  type GeminiTTSProviderOptions,
} from './adapters/tts'

// Audio / Lyria music generation adapter (experimental)
/**
 * @experimental Gemini Lyria music generation is an experimental feature and may change.
 */
export {
  GeminiAudioAdapter,
  createGeminiAudio,
  geminiAudio,
  type GeminiAudioConfig,
  type GeminiAudioModel,
  type GeminiAudioProviderOptions,
} from './adapters/audio'

// Video generation adapter — Veo + Gemini Omni Flash
export {
  GeminiVideoAdapter,
  createGeminiVideo,
  geminiVideo,
  type GeminiVideoConfig,
} from './adapters/video'
export {
  GEMINI_VIDEO_DURATIONS,
  getGeminiVideoDurationOptions,
  isInteractionsVideoModel,
  parseGeminiOmniVideoSize,
} from './video/video-provider-options'
export type {
  GeminiInteractionsVideoModel,
  GeminiOmniVideoProviderOptions,
  GeminiOmniVideoResolution,
  GeminiOmniVideoSize,
  GeminiVideoModel,
  GeminiVideoModelDurationByName,
  GeminiVideoModelInputModalitiesByName,
  GeminiVideoModelProviderOptionsByName,
  GeminiVideoModelSizeByName,
  GeminiVideoProviderOptions,
  GeminiVideoSize,
} from './video/video-provider-options'

// Evaluate adapter — typed decisions via Gemini's /v1beta/decisions endpoint
export {
  GeminiEvaluateAdapter,
  createGeminiDecider,
  geminiDecider,
  type GeminiEvaluateConfig,
} from './adapters/evaluate'
export {
  GEMINI_EVALUATE_MODELS,
  type GeminiEvaluateModel,
  type KnownGeminiEvaluateModel,
  type GeminiEvaluateProviderOptions,
} from './evaluate/evaluate-provider-options'

// Re-export models from model-meta for convenience
export {
  GEMINI_MODELS,
  GEMINI_COMBINED_TOOLS_AND_SCHEMA_MODELS,
} from './model-meta'
export { GEMINI_MODELS as GeminiTextModels } from './model-meta'
export { GEMINI_IMAGE_MODELS as GeminiImageModels } from './model-meta'
export { GEMINI_TTS_MODELS as GeminiTTSModels } from './model-meta'
export { GEMINI_TTS_VOICES as GeminiTTSVoices } from './model-meta'
export { GEMINI_AUDIO_MODELS as GeminiAudioModels } from './model-meta'
export { GEMINI_VIDEO_MODELS as GeminiVideoModels } from './model-meta'
export { GEMINI_INTERACTIONS_VIDEO_MODELS as GeminiInteractionsVideoModels } from './model-meta'
export { GEMINI_EMBEDDING_MODELS } from './model-meta'
export type { GeminiModels as GeminiTextModel } from './model-meta'
export type { GeminiImageModels as GeminiImageModel } from './model-meta'
export type { GeminiTTSVoice } from './model-meta'

// ===========================
// Type Exports
// ===========================

export type { GeminiClientConfig } from './utils/client'
export type {
  GeminiChatModelProviderOptionsByName,
  GeminiChatModelToolCapabilitiesByName,
  GeminiModelInputModalitiesByName,
  GeminiEmbeddingModel,
  GeminiEmbeddingModelProviderOptionsByName,
  GeminiEmbeddingModelInputModalitiesByName,
} from './model-meta'
export type { GeminiStructuredOutputOptions } from './text/text-provider-options'
export type { GoogleGeminiTool } from './tools/index'
export type {
  GeminiTextMetadata,
  GeminiImageMetadata,
  GeminiAudioMetadata,
  GeminiVideoMetadata,
  GeminiVideoProcessing,
  GeminiDocumentMetadata,
  GeminiMessageMetadataByModality,
} from './message-types'

// Export provider usage types
export type { GeminiProviderUsageDetails } from './usage'

// ============================================================================
// Realtime (Voice) Adapters
// ============================================================================

export { geminiRealtime, geminiRealtimeToken } from './realtime/index'

export type {
  GeminiRealtimeModel,
  GeminiRealtimeOptions,
  GeminiRealtimeProviderOptions,
  GeminiRealtimeTokenOptions,
  GeminiRealtimeVoice,
} from './realtime/index'

// Live transcription (streaming speech-to-text) adapter
export {
  geminiLiveTranscription,
  GEMINI_LIVE_TRANSCRIPTION_MODELS,
  type GeminiLiveTranscriptionModel,
  type GeminiLiveTranscriptionConfig,
  type GeminiLiveTranscriptionProviderOptions,
} from './adapters/live-transcription'
