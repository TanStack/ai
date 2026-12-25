import { BaseEvaluateAdapter } from '@tanstack/ai/adapters'
import { createTypesafeDecider } from '@tanstack/ai-typesafe'
import {
  NEON_ROUTES,
  getNeonTokenFromEnv,
  resolveNeonHost,
} from '../utils/client'
import type { TypesafeEvaluateConfig } from '@tanstack/ai-typesafe'
import type { NeonEvaluateModel } from '../model-meta'

export type NeonEvaluateConfig = Pick<
  TypesafeEvaluateConfig,
  'apiKey' | 'baseURL' | 'defaultHeaders' | 'defaultModelOptions' | 'fetch'
>

/** Neon serves the TypeSafe System One API under the branch's /typesafe path. */
export class NeonEvaluateAdapter<
  TModel extends NeonEvaluateModel,
> extends BaseEvaluateAdapter<TModel> {
  readonly name = 'neon' as const
  readonly evaluate: BaseEvaluateAdapter<TModel>['evaluate']

  constructor(
    { apiKey, baseURL, ...config }: NeonEvaluateConfig,
    model: TModel,
  ) {
    super({ defaultModelOptions: config.defaultModelOptions }, model)
    const decider = createTypesafeDecider(model, apiKey, {
      ...config,
      baseURL: resolveNeonHost(baseURL) + NEON_ROUTES.typesafe,
    })
    this.evaluate = decider.evaluate.bind(decider)
  }
}

export function createNeonDecider<TModel extends NeonEvaluateModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<NeonEvaluateConfig, 'apiKey'>,
) {
  return new NeonEvaluateAdapter({ ...config, apiKey }, model)
}

export function neonDecider<TModel extends NeonEvaluateModel>(
  model: TModel,
  config?: Omit<NeonEvaluateConfig, 'apiKey'>,
) {
  return createNeonDecider(model, getNeonTokenFromEnv(), config)
}
