import { ChatStreamSummarizeAdapter } from '@tanstack/ai/adapters'
import { getVercelGatewayApiKeyFromEnv } from '../utils/client'
import { VercelGatewayTextAdapter } from './text'
import type { InferTextProviderOptions } from '@tanstack/ai/adapters'
import type { VERCEL_GATEWAY_CHAT_MODELS } from '../model-meta'
import type { VercelGatewayClientConfig } from '../utils/client'

export interface VercelGatewaySummarizeConfig<
  TModel extends VercelGatewaySummarizeModel = VercelGatewaySummarizeModel,
> extends VercelGatewayClientConfig {
  /** Default `modelOptions` for every call, as on the text adapter. */
  defaultModelOptions?: InferTextProviderOptions<
    VercelGatewayTextAdapter<TModel>
  >
}

export type VercelGatewaySummarizeModel =
  (typeof VERCEL_GATEWAY_CHAT_MODELS)[number]

export function createVercelGatewaySummarize<
  TModel extends VercelGatewaySummarizeModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<VercelGatewaySummarizeConfig<TModel>, 'apiKey'>,
): ChatStreamSummarizeAdapter<
  TModel,
  InferTextProviderOptions<VercelGatewayTextAdapter<TModel>>
> {
  return new ChatStreamSummarizeAdapter(
    new VercelGatewayTextAdapter({ apiKey, ...config }, model),
    model,
    'vercel-gateway',
  )
}

export function vercelGatewaySummarize<
  TModel extends VercelGatewaySummarizeModel,
>(
  model: TModel,
  config?: Omit<VercelGatewaySummarizeConfig<TModel>, 'apiKey'>,
): ChatStreamSummarizeAdapter<
  TModel,
  InferTextProviderOptions<VercelGatewayTextAdapter<TModel>>
> {
  return createVercelGatewaySummarize(
    model,
    getVercelGatewayApiKeyFromEnv(),
    config,
  )
}
