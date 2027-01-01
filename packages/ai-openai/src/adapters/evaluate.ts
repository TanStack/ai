import { clientFor, createOpenAIClient } from '@tanstack/openai-base'
import type { OpenAIClientLike } from '@tanstack/openai-base'
import { buildBaseUsage } from '@tanstack/ai'
import {
  BaseEvaluateAdapter,
  EVALUATE_REFUSAL_CODE,
  EvaluateError,
} from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { getOpenAIApiKeyFromEnv } from '../utils/client'
import type {
  EvaluateOptions,
  WireAnswer,
  WireQuestion,
} from '@tanstack/ai/adapters'
import type {
  Decision,
  DecisionCreateParams,
  DecisionInputImage,
} from 'openai/resources/decisions'
import type { OpenAIClientConfig } from '../utils/client'

/** Models served by the OpenAI Decisions API. */
export const OPENAI_EVALUATE_MODELS = ['gpt-6-luna'] as const

export type OpenAIEvaluateModel =
  | (typeof OPENAI_EVALUATE_MODELS)[number]
  | (string & {})

/**
 * Provider options for the OpenAI evaluate adapter: the Decisions API body
 * fields that `decide()` does not set.
 */
export type OpenAIEvaluateProviderOptions = Omit<
  DecisionCreateParams,
  'model' | 'input' | 'questions'
> & {
  /** Inline image data URLs to send alongside the text or JSON state. */
  images?: ReadonlyArray<Omit<DecisionInputImage, 'type'>>
}

/**
 * Configuration for OpenAI evaluate adapter
 */
export interface OpenAIEvaluateConfig extends OpenAIClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: OpenAIEvaluateProviderOptions
}

type DecisionQuestion = DecisionCreateParams['questions'][number]
type DecisionAnswer = Decision['answers'][number]

function toText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function decisionInput(
  state: unknown,
  images: OpenAIEvaluateProviderOptions['images'],
): DecisionCreateParams['input'] {
  const text = toText(state)
  if (!images?.length) return text
  const parts = images.map(({ image_url, detail }): DecisionInputImage => {
    if (
      !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(
        image_url,
      )
    ) {
      throw new TypeError(
        'Decisions images must be inline base64 image data URLs.',
      )
    }
    return { type: 'input_image', image_url, detail }
  })
  return [{ role: 'user', content: [{ type: 'input_text', text }, ...parts] }]
}

function toDecisionQuestion(
  name: string,
  question: WireQuestion,
): DecisionQuestion {
  const instructions = toText(question.instructions)
  switch (question.type) {
    case 'choice':
      return {
        type: 'choice',
        name,
        instructions,
        choices: Object.entries(question.criteria).map(
          ([value, description]) => ({
            value,
            ...(description !== null && { description }),
          }),
        ),
      }
    case 'score':
      return {
        type: 'score',
        name,
        instructions,
        levels: question.criteria.map((label) => ({ label })),
      }
    case 'noul': {
      // OpenAI predicates have no criteria field, so fold the yes/no meanings
      // into the instructions.
      const hints = [
        question.criteria?.true && `True means: ${question.criteria.true}`,
        question.criteria?.false && `False means: ${question.criteria.false}`,
      ].filter(Boolean)
      return {
        type: 'predicate',
        name,
        instructions: [instructions, ...hints].join('\n'),
      }
    }
  }
}

function toWireAnswer(answer: DecisionAnswer): WireAnswer | undefined {
  switch (answer.type) {
    case 'predicate':
      return { type: 'noul', noul: answer.probability }
    case 'choice':
      return {
        type: 'choice',
        choice: String(answer.choice),
        probabilities: Object.fromEntries(
          answer.probabilities.map((p) => [String(p.value), p.probability]),
        ),
        confidence: answer.confidence,
      }
    case 'score':
      return {
        type: 'score',
        score: answer.score,
        legend: Object.fromEntries(
          answer.probabilities.map((p) => [String(p.value), p.label]),
        ),
        probabilities: Object.fromEntries(
          answer.probabilities.map((p) => [String(p.value), p.probability]),
        ),
        confidence: answer.confidence,
      }
    case 'refusal':
      return undefined
  }
}

/**
 * OpenAI evaluate adapter.
 *
 * Asks typed questions about a shared `state` through the OpenAI Decisions
 * API (`/v1/decisions`). Returns TypeSafe wire answers; `decide()` maps those
 * to the public shape.
 */
export class OpenAIEvaluateAdapter<
  TModel extends OpenAIEvaluateModel,
> extends BaseEvaluateAdapter<TModel, OpenAIEvaluateProviderOptions> {
  readonly name = 'openai' as const

  protected client: OpenAIClientLike
  /** The fetch that the adapter gave the client. */
  private readonly baseFetch: OpenAIClientConfig['fetch']

  constructor(config: OpenAIEvaluateConfig, model: TModel) {
    const { defaultModelOptions, ...clientConfig } = config
    super({ defaultModelOptions }, model)
    this.client = createOpenAIClient(clientConfig)
    this.baseFetch = clientConfig.fetch
  }

  async evaluate(options: EvaluateOptions<OpenAIEvaluateProviderOptions>) {
    const { model, state, questions, modelOptions, abortSignal, logger } =
      options
    const questionKeys = Object.keys(questions)

    logger.request(
      `activity=evaluate provider=${this.name} model=${model} questions=${questionKeys.length}`,
      { provider: this.name, model },
    )

    try {
      const { images, ...providerOptions } = modelOptions ?? {}
      const decision = await clientFor(
        this.client,
        options,
        this.baseFetch,
        // Keep the resolved endpoint even if OPENAI_BASE_URL changed.
        (fetch) =>
          this.client.withOptions({ baseURL: this.client.baseURL, fetch }),
      ).decisions.create(
        {
          ...providerOptions,
          model,
          input: decisionInput(state, images),
          questions: Object.entries(questions).map(([name, question]) =>
            toDecisionQuestion(name, question),
          ),
        },
        abortSignal ? { signal: abortSignal } : undefined,
      )

      // Answers come back in question order. `name` is null only for
      // unnamed questions, and we always send names. Object.fromEntries keeps
      // a question named "__proto__" as an own key.
      const refused: Array<string> = []
      const answers: Record<string, WireAnswer> = Object.fromEntries(
        decision.answers.flatMap((answer, index) => {
          const name = answer.name ?? questionKeys[index] ?? String(index)
          const wire = toWireAnswer(answer)
          if (!wire) {
            refused.push(name)
            return []
          }
          return [[name, wire]]
        }),
      )
      const usage = buildBaseUsage({
        promptTokens: decision.usage.input_tokens,
        completionTokens: decision.usage.output_tokens,
        totalTokens: decision.usage.total_tokens,
      })
      // Only include the details the response reports (zero means none).
      // The SDK types mark the details as required, but a response can omit
      // them.
      const cachedTokens = decision.usage.input_tokens_details?.cached_tokens
      const cacheWriteTokens =
        decision.usage.input_tokens_details?.cache_write_tokens
      if (cachedTokens || cacheWriteTokens) {
        usage.promptTokensDetails = {
          ...(cachedTokens && { cachedTokens }),
          ...(cacheWriteTokens && { cacheWriteTokens }),
        }
      }
      const reasoningTokens =
        decision.usage.output_tokens_details?.reasoning_tokens
      if (reasoningTokens) {
        usage.completionTokensDetails = { reasoningTokens }
      }

      if (refused.length > 0) {
        throw new EvaluateError({
          message: `OpenAI declined to answer question "${refused[0]}"`,
          code: EVALUATE_REFUSAL_CODE,
          usage,
          model: decision.model,
          answers,
        })
      }

      return { model: decision.model, answers, usage }
    } catch (error) {
      // toRunErrorPayload keeps request headers (and the API key) out of logs.
      logger.errors(`${this.name}.evaluate fatal`, {
        error: toRunErrorPayload(error, `${this.name}.evaluate failed`),
        source: `${this.name}.evaluate`,
      })
      throw error
    }
  }
}

/**
 * Creates an OpenAI evaluate adapter with an explicit API key.
 *
 * @param model Decisions model, for example `'gpt-6-luna'`.
 * @param apiKey OpenAI API key.
 * @param config Optional OpenAI client options.
 *
 * @example
 * ```typescript
 * const adapter = createOpenaiDecider('gpt-6-luna', 'sk-...')
 * ```
 */
export function createOpenaiDecider<TModel extends OpenAIEvaluateModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<OpenAIEvaluateConfig, 'apiKey'>,
) {
  return new OpenAIEvaluateAdapter({ apiKey, ...config }, model)
}

/**
 * Creates an OpenAI evaluate adapter, reading `OPENAI_API_KEY` from the
 * environment.
 *
 * @param model Decisions model, for example `'gpt-6-luna'`.
 * @param config Optional OpenAI client options.
 *
 * @example
 * ```typescript
 * import { decide, choice } from '@tanstack/ai'
 * import { openaiDecider } from '@tanstack/ai-openai'
 *
 * const result = await decide({
 *   adapter: openaiDecider('gpt-6-luna'),
 *   state: ticket,
 *   questions: {
 *     queue: choice({
 *       instructions: 'Which team should handle this ticket?',
 *       options: {
 *         billing: 'Payments, invoices, refunds',
 *         tech: 'Bugs, outages, integrations',
 *       },
 *     }),
 *   },
 * })
 * ```
 */
export function openaiDecider<TModel extends OpenAIEvaluateModel>(
  model: TModel,
  config?: Omit<OpenAIEvaluateConfig, 'apiKey'>,
) {
  return createOpenaiDecider(model, getOpenAIApiKeyFromEnv(), config)
}
