import { requireTextOnlyEmbeddingInput } from '@tanstack/ai'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { BaseEmbeddingAdapter } from '@tanstack/ai/adapters'
import { generateId } from '@tanstack/ai-utils'
import {
  createOllamaClient,
  createOllamaFetchClient,
  getOllamaHostFromEnv,
} from '../utils'
import { ollamaPostApiEmbed } from '../generated/client/sdk'
import type { OllamaClientConfig } from '../utils/client'
import type { EmbedResponse, Ollama } from 'ollama'
import type { OllamaPostApiEmbedBody } from '../generated/client/types'
import type {
  EmbeddingOptions,
  EmbeddingResult,
  TokenUsage,
} from '@tanstack/ai'
import type { OllamaEmbeddingModel } from '../model-meta'
import type { OllamaEmbeddingProviderOptions } from '../embedding/embedding-provider-options'

/**
 * Configuration for the Ollama Embedding adapter.
 * Ollama has no API key — only an optional host (and headers).
 */
export interface OllamaEmbeddingConfig extends OllamaClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: OllamaEmbeddingProviderOptions
}

/**
 * Extract `prompt_eval_count` through an optional-field view of the response.
 * The Ollama SDK types it as required, but servers can omit it at runtime;
 * widening here keeps the presence check honest without any casts.
 */
function extractPromptEvalCount(response: {
  prompt_eval_count?: number
}): number | undefined {
  return response.prompt_eval_count
}

/**
 * Ollama Embedding Adapter
 *
 * Tree-shakeable adapter for Ollama text embeddings (`/api/embed`).
 *
 * Notes:
 * - Batch embedding: one request for the whole input array.
 * - Ollama models are loaded dynamically, so any model name string is
 *   accepted; `OLLAMA_EMBEDDING_MODELS` lists common embedding models.
 * - Ollama does not support requesting embedding dimensions, so the
 *   top-level `dimensions` option is rejected.
 */
export class OllamaEmbeddingAdapter<
  TModel extends OllamaEmbeddingModel,
> extends BaseEmbeddingAdapter<TModel, OllamaEmbeddingProviderOptions> {
  readonly name = 'ollama' as const

  protected client: Ollama
  /** The config of the adapter's own client. An injected client has none. */
  private readonly clientConfig: OllamaClientConfig | undefined

  constructor(
    hostOrClientOrConfig: string | Ollama | OllamaEmbeddingConfig | undefined,
    model: TModel,
  ) {
    const config =
      typeof hostOrClientOrConfig === 'object' &&
      !('embed' in hostOrClientOrConfig)
        ? hostOrClientOrConfig
        : undefined
    super(model, { defaultModelOptions: config?.defaultModelOptions })
    if (
      typeof hostOrClientOrConfig === 'string' ||
      hostOrClientOrConfig === undefined
    ) {
      this.clientConfig = { host: hostOrClientOrConfig }
      this.client = createOllamaClient(this.clientConfig)
    } else if ('embed' in hostOrClientOrConfig) {
      // Ollama client instance (has an embed method)
      this.client = hostOrClientOrConfig
    } else {
      // OllamaEmbeddingConfig object
      const { defaultModelOptions: _defaults, ...clientConfig } =
        hostOrClientOrConfig
      this.clientConfig = clientConfig
      this.client = createOllamaClient(clientConfig)
    }
  }

  async createEmbeddings(
    options: EmbeddingOptions<OllamaEmbeddingProviderOptions>,
  ): Promise<EmbeddingResult> {
    const { model, logger, modelOptions } = options
    const texts = requireTextOnlyEmbeddingInput(options.input, this.name, model)

    if (options.dimensions !== undefined) {
      throw new Error('Ollama does not support requesting embedding dimensions')
    }

    try {
      // Built incrementally so optional keys are omitted entirely when unset
      // (exactOptionalPropertyTypes). Provider options use camelCase
      // (`keepAlive`) and are mapped to the SDK's snake_case wire fields.
      const request: OllamaPostApiEmbedBody = {
        model,
        input: texts,
      }
      if (modelOptions?.truncate !== undefined) {
        request.truncate = modelOptions.truncate
      }
      if (modelOptions?.keepAlive !== undefined) {
        // @ts-expect-error modelschemas gap: EmbedRequest keep_alive is string only; Ollama takes a number of seconds too (api/types.go Duration)
        request.keep_alive = modelOptions.keepAlive
      }
      if (modelOptions?.options !== undefined) {
        // Spread a fresh object to avoid aliasing the caller's options.
        request.options = { ...modelOptions.options }
      }

      logger.request(
        `activity=embed provider=${this.name} model=${model} inputs=${texts.length}`,
        { provider: this.name, model },
      )

      // An injected client cannot take a per-call signal.
      const response: EmbedResponse = this.clientConfig
        ? await (
            await ollamaPostApiEmbed({
              client: createOllamaFetchClient(this.clientConfig),
              body: request,
              signal: options.abortSignal,
            })
          ).response.json()
        : // @ts-expect-error public type mismatch: an injected `ollama` client takes the SDK EmbedRequest; same JSON
          await this.client.embed(request)

      // Include usage only when Ollama actually reported a prompt token count.
      const promptEvalCount = extractPromptEvalCount(response)
      const usage: TokenUsage | undefined =
        promptEvalCount !== undefined
          ? {
              promptTokens: promptEvalCount,
              completionTokens: 0,
              totalTokens: promptEvalCount,
            }
          : undefined

      return {
        id: generateId(this.name),
        model,
        embeddings: response.embeddings.map((vector, index) => ({
          vector,
          index,
        })),
        ...(usage !== undefined && { usage }),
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

/**
 * Creates an Ollama embedding adapter with explicit host (or client config).
 * Type resolution happens here at the call site.
 *
 * @param model - The model name (e.g., 'nomic-embed-text')
 * @param hostOrConfig - Ollama host URL or client config (defaults to http://localhost:11434)
 * @returns Configured Ollama embedding adapter instance with resolved types
 *
 * @example
 * ```typescript
 * const adapter = createOllamaEmbedding('nomic-embed-text', 'http://localhost:11434');
 *
 * const result = await embed({
 *   adapter,
 *   input: 'a red guitar'
 * });
 * ```
 */
export function createOllamaEmbedding<TModel extends OllamaEmbeddingModel>(
  model: TModel,
  hostOrConfig?: string | OllamaEmbeddingConfig,
): OllamaEmbeddingAdapter<TModel> {
  return new OllamaEmbeddingAdapter(hostOrConfig, model)
}

/**
 * Creates an Ollama embedding adapter with host from the `OLLAMA_HOST`
 * environment variable (falling back to the Ollama default).
 * Type resolution happens here at the call site.
 *
 * @param model - The model name (e.g., 'nomic-embed-text')
 * @returns Configured Ollama embedding adapter instance with resolved types
 *
 * @example
 * ```typescript
 * const adapter = ollamaEmbedding('mxbai-embed-large');
 *
 * const result = await embed({
 *   adapter,
 *   input: ['a red guitar', 'a blue drum kit']
 * });
 *
 * console.log(result.embeddings[0].vector)
 * ```
 */
export function ollamaEmbedding<TModel extends OllamaEmbeddingModel>(
  model: TModel,
  config?: Pick<OllamaEmbeddingConfig, 'defaultModelOptions'>,
): OllamaEmbeddingAdapter<TModel> {
  const host = getOllamaHostFromEnv()
  return new OllamaEmbeddingAdapter({ host, ...config }, model)
}
