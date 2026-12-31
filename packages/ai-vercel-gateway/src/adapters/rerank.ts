import { BaseRerankAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { getVercelGatewayApiKeyFromEnv } from '../utils/client'
import { createGatewayModelCaller, isRecord } from '../utils/gateway-fetch'
import { mergeGatewayProviderOptions } from '../utils/map-gateway-options'
import type { RerankOptions } from '@tanstack/ai'
import type { VercelGatewayRerankingModel } from '../model-meta'
import type { VercelGatewayRoutingOptions } from '../text/text-provider-options'
import type { VercelGatewayClientConfig } from '../utils/client'

/**
 * Model options for Vercel AI Gateway rerank models.
 */
export interface VercelGatewayRerankProviderOptions {
  /** Options for the upstream provider, by provider name, e.g. `{ cohere: { ... } }`. */
  providerOptions?: Record<string, Record<string, unknown>>
  /** Gateway routing. The adapter sends it as `providerOptions.gateway`. */
  gateway?: VercelGatewayRoutingOptions
}

export interface VercelGatewayRerankConfig extends VercelGatewayClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: VercelGatewayRerankProviderOptions
}

function toRanking(json: unknown) {
  const ranking = isRecord(json) ? json.ranking : undefined
  if (!Array.isArray(ranking)) {
    throw new Error('vercel-gateway: rerank response was missing ranking')
  }
  return ranking.map((entry: unknown) => {
    const index = isRecord(entry) ? entry.index : undefined
    const score = isRecord(entry) ? entry.relevanceScore : undefined
    if (typeof index !== 'number' || typeof score !== 'number') {
      throw new Error(
        'vercel-gateway: rerank response had an unexpected ranking entry',
      )
    }
    return { index, score }
  })
}

/**
 * Vercel AI Gateway rerank adapter.
 *
 * Sends `POST /v4/ai/reranking-model` and returns scored indices into the
 * submitted documents. The `rerank()` activity maps them back to the
 * caller's documents.
 */
export class VercelGatewayRerankAdapter<
  TModel extends VercelGatewayRerankingModel,
> extends BaseRerankAdapter<TModel, VercelGatewayRerankProviderOptions> {
  readonly name = 'vercel-gateway' as const

  private readonly post: ReturnType<typeof createGatewayModelCaller>

  constructor(
    { defaultModelOptions, ...config }: VercelGatewayRerankConfig,
    model: TModel,
  ) {
    super({ defaultModelOptions }, model)
    this.post = createGatewayModelCaller(config)
  }

  async rerank(options: RerankOptions<VercelGatewayRerankProviderOptions>) {
    const { model, query, documents, topN, modelOptions, abortSignal, logger } =
      options

    logger.request(
      `activity=rerank provider=${this.name} model=${model} documents=${documents.length}`,
      { provider: this.name, model },
    )

    try {
      // The activity serializes every document to a string, so the body
      // always uses the `text` form of the AI SDK `documents` union.
      // JSON.stringify drops the undefined keys.
      const json = await this.post({
        kind: 'reranking',
        model,
        body: {
          query,
          documents: { type: 'text', values: documents },
          topN,
          providerOptions: mergeGatewayProviderOptions(modelOptions),
        },
        abortSignal,
      })

      return {
        id: this.generateId(),
        ranking: toRanking(json),
        // The gateway rerank response reports no usage.
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      }
    } catch (error: unknown) {
      logger.errors(`${this.name}.rerank fatal`, {
        error: toRunErrorPayload(error, `${this.name}.rerank failed`),
        source: `${this.name}.rerank`,
      })
      throw error
    }
  }
}

/**
 * Create a Vercel AI Gateway rerank adapter with an explicit API key.
 *
 * @param model Rerank model id, e.g. `cohere/rerank-v3.5`.
 * @param apiKey Vercel AI Gateway API key or OIDC token.
 * @param config Optional client config and `defaultModelOptions`.
 *
 * @example
 * ```ts
 * const adapter = createVercelGatewayRerank('cohere/rerank-v3.5', 'vck_...')
 * ```
 */
export function createVercelGatewayRerank<
  TModel extends VercelGatewayRerankingModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<VercelGatewayRerankConfig, 'apiKey'>,
) {
  return new VercelGatewayRerankAdapter({ apiKey, ...config }, model)
}

/**
 * Create a Vercel AI Gateway rerank adapter.
 *
 * Reads `AI_GATEWAY_API_KEY`, then `VERCEL_OIDC_TOKEN`.
 *
 * @param model Rerank model id, e.g. `cohere/rerank-v3.5`.
 * @param config Optional client config and `defaultModelOptions`.
 *
 * @example
 * ```ts
 * import { rerank } from '@tanstack/ai'
 * import { vercelGatewayRerank } from '@tanstack/ai-vercel-gateway'
 *
 * const { rerankedDocuments } = await rerank({
 *   adapter: vercelGatewayRerank('cohere/rerank-v3.5'),
 *   query: 'talk about rain',
 *   documents: ['sunny day', 'rainy afternoon'],
 * })
 * ```
 */
export function vercelGatewayRerank<TModel extends VercelGatewayRerankingModel>(
  model: TModel,
  config?: Omit<VercelGatewayRerankConfig, 'apiKey'>,
) {
  return createVercelGatewayRerank(
    model,
    getVercelGatewayApiKeyFromEnv(),
    config,
  )
}
