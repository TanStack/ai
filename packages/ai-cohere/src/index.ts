/**
 * @module @tanstack/ai-cohere
 *
 * Cohere provider adapter for TanStack AI.
 * Provides tree-shakeable adapters for embeddings, reranking, and audio
 * transcription using plain fetch.
 */

// ============================================================================
// Cohere Adapters (tree-shakeable)
// ============================================================================

// Embedding adapter - for embedding vectors
export {
  CohereEmbeddingAdapter,
  createCohereEmbedding,
  cohereEmbedding,
  type CohereEmbeddingConfig,
} from './adapters/embedding'
export type { CohereEmbeddingProviderOptions } from './embedding/embedding-provider-options'

// Rerank adapter - document reranking via Cohere's /v2/rerank endpoint
export {
  CohereRerankAdapter,
  createCohereRerank,
  cohereRerank,
  type CohereRerankConfig,
} from './adapters/rerank'

export {
  CohereTranscriptionAdapter,
  createCohereTranscription,
  cohereTranscription,
  type CohereTranscriptionConfig,
  type CohereTranscriptionProviderOptions,
} from './adapters/transcription'

// Client config + env helpers
export { getCohereApiKeyFromEnv, type CohereClientConfig } from './utils/client'

// ============================================================================
// Type Exports
// ============================================================================

export type {
  CohereEmbeddingModel,
  CohereEmbeddingModelProviderOptionsByName,
  CohereEmbeddingModelInputModalitiesByName,
} from './model-meta'
export { COHERE_EMBEDDING_MODELS } from './model-meta'

export {
  COHERE_RERANK_MODELS,
  type CohereRerankModel,
  type CohereRerankProviderOptions,
  type CohereRerankModelProviderOptionsByName,
  type InferCohereRerankProviderOptions,
} from './model-meta'

export {
  COHERE_TRANSCRIPTION_MODELS,
  type CohereTranscriptionModel,
} from './model-meta'
