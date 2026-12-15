/**
 * @module @tanstack/ai-vercel-gateway
 *
 * Vercel AI Gateway adapter for TanStack AI.
 */

export {
  VercelGatewayTextAdapter,
  type VercelGatewayTextConfig,
  type VercelGatewayTextProviderOptions,
} from './adapters/text'

export {
  createVercelGatewayText,
  vercelGatewayText,
  type VercelGatewayTextApi,
  type VercelGatewayResponsesApiConfig,
  type VercelGatewayChatApiConfig,
} from './adapters/factory'

export {
  VercelGatewayResponsesTextAdapter,
  createVercelGatewayResponsesText,
  vercelGatewayResponsesText,
  type VercelGatewayResponsesTextConfig,
  type VercelGatewayResponsesTextProviderOptions,
} from './adapters/responses-text'

export {
  createVercelGatewaySummarize,
  vercelGatewaySummarize,
  type VercelGatewaySummarizeConfig,
  type VercelGatewaySummarizeModel,
} from './adapters/summarize'

export {
  VercelGatewayEmbeddingAdapter,
  createVercelGatewayEmbedding,
  vercelGatewayEmbedding,
  type VercelGatewayEmbeddingConfig,
} from './adapters/embedding'

export {
  VercelGatewayImageAdapter,
  createVercelGatewayImage,
  vercelGatewayImage,
  type VercelGatewayImageConfig,
} from './adapters/image'

export {
  VercelGatewayEvaluateAdapter,
  createVercelGatewayDecider,
  vercelGatewayDecider,
  type VercelGatewayEvaluateConfig,
  type VercelGatewayEvaluateModel,
} from './adapters/evaluate'

export {
  VercelGatewaySpeechAdapter,
  createVercelGatewaySpeech,
  vercelGatewaySpeech,
  type VercelGatewaySpeechConfig,
  type VercelGatewaySpeechProviderOptions,
} from './adapters/speech'

export {
  VercelGatewayTranscriptionAdapter,
  createVercelGatewayTranscription,
  vercelGatewayTranscription,
  type VercelGatewayTranscriptionConfig,
  type VercelGatewayTranscriptionProviderOptions,
} from './adapters/transcription'

export {
  VercelGatewayVideoAdapter,
  createVercelGatewayVideo,
  vercelGatewayVideo,
  type VercelGatewayVideoConfig,
} from './adapters/video'

export {
  VercelGatewayRerankAdapter,
  createVercelGatewayRerank,
  vercelGatewayRerank,
  type VercelGatewayRerankConfig,
  type VercelGatewayRerankProviderOptions,
} from './adapters/rerank'

export type { VercelGatewayEmbeddingProviderOptions } from './embedding/embedding-provider-options'
export type { VercelGatewayImageProviderOptions } from './image/image-provider-options'
export type { VercelGatewayVideoProviderOptions } from './video/video-provider-options'
export type {
  VercelGatewayBaseOptions,
  VercelGatewayCommonOptions,
  VercelGatewayRoutingOptions,
} from './text/text-provider-options'

export {
  VERCEL_GATEWAY_CHAT_MODELS,
  VERCEL_GATEWAY_EMBEDDING_MODELS,
  VERCEL_GATEWAY_EVALUATION_MODELS,
  VERCEL_GATEWAY_IMAGE_MODELS,
  VERCEL_GATEWAY_MODEL_TAGS,
  VERCEL_GATEWAY_PROVIDERS,
  VERCEL_GATEWAY_REALTIME_MODELS,
  VERCEL_GATEWAY_RERANKING_MODELS,
  VERCEL_GATEWAY_SPEECH_MODELS,
  VERCEL_GATEWAY_TRANSCRIPTION_MODELS,
  VERCEL_GATEWAY_VIDEO_MODELS,
} from './model-meta'
export type {
  VercelGatewayChatModel,
  VercelGatewayChatModelProviderOptionsByName,
  VercelGatewayEmbeddingModel,
  VercelGatewayEvaluationModel,
  VercelGatewayImageModel,
  VercelGatewayModelInputModalitiesByName,
  VercelGatewayModelTag,
  VercelGatewayProvider,
  VercelGatewayRealtimeModel,
  VercelGatewayRerankingModel,
  VercelGatewaySpeechModel,
  VercelGatewayTranscriptionModel,
  VercelGatewayVideoModel,
  VercelGatewayVideoModelDurationByName,
  VercelGatewayVideoModelInputModalitiesByName,
  VercelGatewayVideoModelResolutionByName,
  VercelGatewayVideoModelSizeByName,
} from './model-meta'

export {
  getVercelGatewayApiKeyFromEnv,
  type VercelGatewayClientConfig,
} from './utils/client'
