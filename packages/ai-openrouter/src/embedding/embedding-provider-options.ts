import type { CreateEmbeddingsRequestBody } from '@openrouter/sdk/models/operations'

/** Curated text embedding models. Any OpenRouter embedding slug is accepted. */
export const OPENROUTER_EMBEDDING_MODELS = [
  'openai/text-embedding-3-small',
  'openai/text-embedding-3-large',
  'google/gemini-embedding-2',
  'qwen/qwen3-embedding-8b',
  'nvidia/nemotron-3.5-embed-1b:free',
] as const

export type KnownOpenRouterEmbeddingModel =
  (typeof OPENROUTER_EMBEDDING_MODELS)[number]
export type OpenRouterEmbeddingModel =
  | KnownOpenRouterEmbeddingModel
  | (string & {})

/** Dimensions belong on embed(); float encoding is fixed by the adapter. */
export type OpenRouterEmbeddingProviderOptions = Pick<
  CreateEmbeddingsRequestBody,
  'provider' | 'inputType' | 'user'
>
