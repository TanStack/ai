import { BaseEmbeddingAdapter } from '@tanstack/ai/adapters'
import { requireTextOnlyEmbeddingInput } from '@tanstack/ai'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { createOpenAIClient } from '@tanstack/openai-base'
import type { EmbeddingOptions, EmbeddingResult } from '@tanstack/ai'
import type { OpenAIClientLike } from '@tanstack/openai-base'
import type { ClientOptions } from 'openai'

/** Configuration for a text embedding model on an OpenAI-compatible server. */
export interface OpenAICompatibleEmbeddingConfig extends Omit<
  ClientOptions,
  'apiKey' | 'baseURL'
> {
  name?: string
  baseURL: string
  apiKey: NonNullable<ClientOptions['apiKey']>
  defaultModelOptions?: Record<string, unknown>
}

export class OpenAICompatibleEmbeddingAdapter<
  TModel extends string,
> extends BaseEmbeddingAdapter<
  TModel,
  Record<string, unknown>,
  Record<TModel, Record<string, unknown>>,
  Record<TModel, readonly ['text']>
> {
  readonly name: string
  protected client: OpenAIClientLike

  constructor(model: TModel, config: OpenAICompatibleEmbeddingConfig) {
    const {
      name = 'openai-compatible',
      defaultModelOptions,
      ...clientOptions
    } = config
    super(model, { defaultModelOptions })
    this.name = name
    this.client = createOpenAIClient(clientOptions)
  }

  async createEmbeddings(
    options: EmbeddingOptions<Record<string, unknown>>,
  ): Promise<EmbeddingResult> {
    const { model, logger } = options
    const input = requireTextOnlyEmbeddingInput(options.input, this.name, model)

    try {
      logger.request(
        `activity=embed provider=${this.name} model=${model} inputs=${input.length}`,
        { provider: this.name, model },
      )
      const response = await this.client.embeddings.create(
        {
          ...options.modelOptions,
          model,
          input,
          // Keep vectors numeric even if untyped modelOptions requests base64.
          encoding_format: 'float',
          ...(options.dimensions !== undefined
            ? { dimensions: options.dimensions }
            : {}),
        },
        { signal: options.abortSignal },
      )

      return {
        id: this.generateId(),
        model: response.model ?? model,
        embeddings: response.data
          .map((item, arrayIndex) => ({
            vector: item.embedding,
            index: item.index ?? arrayIndex,
          }))
          .sort((a, b) => a.index - b.index),
        ...(response.usage
          ? {
              usage: {
                promptTokens: response.usage.prompt_tokens ?? 0,
                completionTokens: 0,
                totalTokens:
                  response.usage.total_tokens ??
                  response.usage.prompt_tokens ??
                  0,
              },
            }
          : {}),
      }
    } catch (error: unknown) {
      logger.errors(`${this.name}.createEmbeddings fatal`, {
        error: toRunErrorPayload(error, `${this.name}.createEmbeddings failed`),
        source: `${this.name}.createEmbeddings`,
      })
      throw error
    }
  }
}

/** Create a text embedding adapter for any OpenAI-compatible model ID. */
export function openaiCompatibleEmbedding<const TModel extends string>(
  model: TModel,
  config: OpenAICompatibleEmbeddingConfig,
): OpenAICompatibleEmbeddingAdapter<TModel> {
  return new OpenAICompatibleEmbeddingAdapter(model, config)
}
