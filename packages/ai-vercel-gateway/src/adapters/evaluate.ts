import {
  BaseEvaluateAdapter,
  EVALUATE_REFUSAL_CODE,
  EvaluateError,
} from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { getVercelGatewayApiKeyFromEnv } from '../utils/client'
import { createGatewayModelCaller, isRecord } from '../utils/gateway-fetch'
import type {
  EvaluateOptions,
  EvaluateState,
  WireAnswer,
  WireQuestion,
} from '@tanstack/ai/adapters'
import type { VercelGatewayClientConfig } from '../utils/client'
import type { VercelGatewayRoutingOptions } from '../text/text-provider-options'
import type { VercelGatewayEvaluationModel } from '../model-meta'

/** Any decision model the gateway serves, for example `'typesafe-ai/jev'`. */
export type VercelGatewayEvaluateModel = VercelGatewayEvaluationModel

/**
 * `modelOptions` for the evaluate adapter. `maxOutputTokens` and `reasoning`
 * go to the request body. Every other key (for example `gateway` or
 * `typesafe`) goes to `providerOptions`.
 */
export type VercelGatewayEvaluateProviderOptions = Record<string, unknown> & {
  /** The most output tokens the model can use. */
  maxOutputTokens?: number
  /** Reasoning effort, for models that support it. */
  reasoning?:
    | 'provider-default'
    | 'none'
    | 'minimal'
    | 'low'
    | 'medium'
    | 'high'
    | 'xhigh'
    | 'max'
  gateway?: VercelGatewayRoutingOptions
}

export interface VercelGatewayEvaluateConfig extends VercelGatewayClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: VercelGatewayEvaluateProviderOptions
}

function isNumberRecord(value: unknown): value is Record<string, number> {
  return (
    isRecord(value) && Object.values(value).every((v) => typeof v === 'number')
  )
}

/** Same as `prepareDecisionState` in the AI SDK: text for a string, else one JSON part. */
function toStateParts(state: EvaluateState) {
  if (typeof state === 'string') return [{ type: 'text', text: state }]
  return [{ type: 'json', value: state }]
}

/** The gateway calls core's `noul` question `boolean`. Other types match. */
function toGatewayQuestion(question: WireQuestion) {
  return question.type === 'noul' ? { ...question, type: 'boolean' } : question
}

/** TypeSafe sends `confidence` per question in `providerMetadata.typesafe`. */
function confidenceMap(providerMetadata: unknown) {
  if (!isRecord(providerMetadata)) return undefined
  const typesafe = providerMetadata.typesafe
  if (!isRecord(typesafe) || !isNumberRecord(typesafe.confidence)) {
    return undefined
  }
  return typesafe.confidence
}

function probabilities(answer: Record<string, unknown>) {
  return isNumberRecord(answer.probabilities) ? answer.probabilities : {}
}

/** Returns `null` for a refusal. */
function toWireAnswer(
  key: string,
  answer: Record<string, unknown>,
  question: WireQuestion | undefined,
  confidence: number,
) {
  switch (answer.type) {
    case 'refusal':
      return null
    case 'boolean':
      if (typeof answer.probability !== 'number') break
      return { type: 'noul' as const, noul: answer.probability }
    case 'choice':
      if (typeof answer.choice !== 'string') break
      return {
        type: 'choice' as const,
        choice: answer.choice,
        probabilities: probabilities(answer),
        confidence,
      }
    case 'score': {
      if (typeof answer.score !== 'number') break
      // The gateway keys score probabilities by level index, so the legend
      // maps each index back to the level label the caller sent.
      const levels = question?.type === 'score' ? question.criteria : []
      return {
        type: 'score' as const,
        score: answer.score,
        legend: Object.fromEntries(
          levels.map((label, index) => [String(index), label]),
        ),
        probabilities: probabilities(answer),
        confidence,
      }
    }
  }
  throw new Error(
    `Vercel Gateway decision answer "${key}" had an unexpected shape`,
  )
}

/**
 * Vercel AI Gateway evaluate adapter for any gateway decision model.
 *
 * Sends `POST /v4/ai/decision-model`. A question the model declines to
 * answer makes `evaluate` throw an `EvaluateError` with code
 * `EVALUATE_REFUSAL_CODE`.
 */
export class VercelGatewayEvaluateAdapter<
  TModel extends VercelGatewayEvaluateModel,
> extends BaseEvaluateAdapter<TModel, VercelGatewayEvaluateProviderOptions> {
  readonly name = 'vercel-gateway' as const

  private readonly post: ReturnType<typeof createGatewayModelCaller>

  constructor(
    { defaultModelOptions, ...config }: VercelGatewayEvaluateConfig,
    model: TModel,
  ) {
    super({ defaultModelOptions }, model)
    this.post = createGatewayModelCaller(config)
  }

  async evaluate(
    options: EvaluateOptions<VercelGatewayEvaluateProviderOptions>,
  ) {
    const { model, state, questions, modelOptions, abortSignal, logger } =
      options
    const { maxOutputTokens, reasoning, ...providerOptions } =
      modelOptions ?? {}

    logger.request(`activity=evaluate provider=${this.name} model=${model}`, {
      provider: this.name,
      model,
    })

    try {
      const json = await this.post({
        kind: 'decision',
        model,
        body: {
          stateParts: toStateParts(state),
          questions: Object.fromEntries(
            Object.entries(questions).map(([key, question]) => [
              key,
              toGatewayQuestion(question),
            ]),
          ),
          maxOutputTokens,
          reasoning,
          providerOptions:
            Object.keys(providerOptions).length > 0
              ? providerOptions
              : undefined,
        },
        abortSignal,
        ...(options.wrapFetch ? { wrapFetch: options.wrapFetch } : {}),
      })
      if (!isRecord(json) || !isRecord(json.answers)) {
        throw new Error('Vercel Gateway decision response was missing answers')
      }

      const resolvedModel = typeof json.model === 'string' ? json.model : model
      const usage = isRecord(json.usage) ? json.usage : {}
      const promptTokens =
        typeof usage.inputTokens === 'number' ? usage.inputTokens : 0
      const completionTokens =
        typeof usage.outputTokens === 'number' ? usage.outputTokens : 0
      const tokenUsage = {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      }

      const confidence = confidenceMap(json.providerMetadata)
      const answers: Record<string, WireAnswer> = {}
      const refused: Array<string> = []
      const entries = Object.entries(json.answers)
      for (const [key, answer] of entries) {
        if (!isRecord(answer)) {
          throw new Error(
            `Vercel Gateway decision answer "${key}" had an unexpected shape`,
          )
        }
        const wire = toWireAnswer(
          key,
          answer,
          questions[key],
          confidence?.[key] ?? 0,
        )
        if (wire) answers[key] = wire
        else refused.push(key)
      }

      if (refused.length > 0) {
        throw new EvaluateError({
          message: `Vercel Gateway declined to answer question "${refused[0]}"`,
          code: EVALUATE_REFUSAL_CODE,
          usage: tokenUsage,
          model: resolvedModel,
          answers,
        })
      }

      return { model: resolvedModel, answers, usage: tokenUsage }
    } catch (error: unknown) {
      logger.errors(`${this.name}.evaluate fatal`, {
        error: toRunErrorPayload(error, `${this.name}.evaluate failed`),
        source: `${this.name}.evaluate`,
      })
      throw error
    }
  }
}

/**
 * Create a Vercel AI Gateway evaluate adapter with an explicit API key.
 *
 * @param model Any gateway decision model id, for example `'typesafe-ai/jev'`.
 * @param apiKey Vercel AI Gateway API key.
 * @param config Optional client config (`baseURL`, `defaultHeaders`, `fetch`).
 *
 * @example
 * ```ts
 * const adapter = createVercelGatewayDecider('typesafe-ai/jev', 'vck_...')
 * ```
 */
export function createVercelGatewayDecider<
  TModel extends VercelGatewayEvaluateModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<VercelGatewayEvaluateConfig, 'apiKey'>,
) {
  return new VercelGatewayEvaluateAdapter({ apiKey, ...config }, model)
}

/**
 * Create a Vercel AI Gateway evaluate adapter.
 *
 * Reads `AI_GATEWAY_API_KEY`, then `VERCEL_OIDC_TOKEN`.
 *
 * @param model Any gateway decision model id, for example `'typesafe-ai/jev'`.
 * @param config Optional client config (`baseURL`, `defaultHeaders`, `fetch`).
 *
 * @example
 * ```ts
 * import { decide, boolean } from '@tanstack/ai'
 * import { vercelGatewayDecider } from '@tanstack/ai-vercel-gateway'
 *
 * const result = await decide({
 *   adapter: vercelGatewayDecider('typesafe-ai/jev'),
 *   state: ticket,
 *   questions: {
 *     refund: boolean({
 *       instructions: 'Is the customer asking for a refund?',
 *     }),
 *   },
 * })
 * ```
 */
export function vercelGatewayDecider<TModel extends VercelGatewayEvaluateModel>(
  model: TModel,
  config?: Omit<VercelGatewayEvaluateConfig, 'apiKey'>,
) {
  return createVercelGatewayDecider(
    model,
    getVercelGatewayApiKeyFromEnv(),
    config,
  )
}
