import { BaseEmbeddingAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { requireTextOnlyEmbeddingInput } from '@tanstack/ai'
import { createOpenRouterEmbeddingClient } from '../client/index'
import { getOpenRouterApiKeyFromEnv } from '../utils'
import type { SDKOptions } from '@openrouter/sdk'
import type { EmbeddingOptions, EmbeddingResult } from '@tanstack/ai'
import type {
  OpenRouterEmbeddingModel,
  OpenRouterEmbeddingProviderOptions,
} from '../embedding/embedding-provider-options'

export interface OpenRouterEmbeddingConfig extends SDKOptions {
  defaultModelOptions?: OpenRouterEmbeddingProviderOptions
}

export class OpenRouterEmbeddingAdapter<
  TModel extends OpenRouterEmbeddingModel,
> extends BaseEmbeddingAdapter<
  TModel,
  OpenRouterEmbeddingProviderOptions,
  Record<string, OpenRouterEmbeddingProviderOptions>,
  Record<TModel, readonly ['text']>
> {
  readonly name = 'openrouter' as const
  private readonly client: ReturnType<typeof createOpenRouterEmbeddingClient>

  constructor(
    { defaultModelOptions, ...config }: OpenRouterEmbeddingConfig,
    model: TModel,
  ) {
    super(model, { defaultModelOptions })
    this.client = createOpenRouterEmbeddingClient(config)
  }

  async createEmbeddings(
    options: EmbeddingOptions<OpenRouterEmbeddingProviderOptions>,
  ): Promise<EmbeddingResult> {
    const { model, logger, abortSignal } = options
    const input = requireTextOnlyEmbeddingInput(options.input, this.name, model)
    try {
      logger.request(
        `activity=embed provider=${this.name} model=${model} inputs=${input.length}`,
        { provider: this.name, model },
      )
      const response = await this.client.embeddings.generate(
        {
          requestBody: {
            ...options.modelOptions,
            model,
            input,
            dimensions: options.dimensions,
            encodingFormat: 'float',
          },
        },
        abortSignal ? { fetchOptions: { signal: abortSignal } } : undefined,
      )
      if (typeof response === 'string') {
        throw new Error('OpenRouter embedding returned an unexpected response')
      }
      const embeddings = response.data
        .map((item, index) => {
          if (typeof item.embedding === 'string') {
            throw new Error(
              'OpenRouter embedding returned a base64 vector instead of floats',
            )
          }
          return { vector: item.embedding, index: item.index ?? index }
        })
        .sort((a, b) => a.index - b.index)
      return {
        id: response.id ?? this.generateId(),
        model: response.model,
        embeddings,
        usage: {
          promptTokens: response.usage?.promptTokens ?? 0,
          completionTokens: 0,
          totalTokens: response.usage?.totalTokens ?? 0,
          ...(response.usage?.cost !== undefined
            ? { cost: response.usage.cost }
            : {}),
        },
      }
    } catch (error) {
      logger.errors(`${this.name}.createEmbeddings fatal`, {
        error: toRunErrorPayload(error, `${this.name}.createEmbeddings failed`),
        source: `${this.name}.createEmbeddings`,
      })
      throw error
    }
  }
}

export function createOpenRouterEmbedding<
  TModel extends OpenRouterEmbeddingModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<OpenRouterEmbeddingConfig, 'apiKey'>,
): OpenRouterEmbeddingAdapter<TModel> {
  return new OpenRouterEmbeddingAdapter({ apiKey, ...config }, model)
}

/** Reads OPENROUTER_API_KEY from the environment. */
export function openRouterEmbedding<TModel extends OpenRouterEmbeddingModel>(
  model: TModel,
  config?: Omit<OpenRouterEmbeddingConfig, 'apiKey'>,
): OpenRouterEmbeddingAdapter<TModel> {
  return createOpenRouterEmbedding(model, getOpenRouterApiKeyFromEnv(), config)
}
