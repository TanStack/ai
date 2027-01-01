import { buildBaseUsage } from '@tanstack/ai'
import { BaseEvaluateAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { buildHeaders, getOpenRouterApiKeyFromEnv } from '../utils'
import { extractUsageCost } from './cost'
import type { EvaluateOptions, WireAnswer } from '@tanstack/ai/adapters'
import type { OpenRouterClientConfig } from '../utils/client'
import type {
  OpenRouterEvaluateModel,
  OpenRouterEvaluateProviderOptions,
} from '../evaluate/evaluate-provider-options'

/** OpenRouter Decisions API. Jev is not chat completions. */
const DEFAULT_DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions'

/**
 * Decisions URL for a configured `baseURL`. The other OpenRouter adapters
 * take `baseURL` as the API base (`https://openrouter.ai/api/v1` by
 * default), but decisions lives under `alpha`, not `v1`, so a trailing
 * `/v1` is swapped for `/alpha/decisions`. A base with no path gets the
 * full `/api/alpha/decisions`; any other base gets `/alpha/decisions`
 * appended.
 */
function decisionsUrl(baseURL: string | undefined): string {
  if (!baseURL) return DEFAULT_DECISIONS_URL
  const parsed = new URL(baseURL)
  const pathname = parsed.pathname.replace(/\/+$/, '')
  if (pathname === '') {
    parsed.pathname = '/api/alpha/decisions'
  } else if (pathname.endsWith('/v1')) {
    parsed.pathname = `${pathname.slice(0, -'/v1'.length)}/alpha/decisions`
  } else {
    parsed.pathname = `${pathname}/alpha/decisions`
  }
  return parsed.toString()
}

export interface OpenRouterEvaluateConfig extends OpenRouterClientConfig {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNumberRecord(value: unknown): value is Record<string, number> {
  if (!isRecord(value)) return false
  const values = Object.values(value)
  for (const item of values) {
    if (typeof item !== 'number') return false
  }
  return true
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isRecord(value)) return false
  const values = Object.values(value)
  for (const item of values) {
    if (typeof item !== 'string') return false
  }
  return true
}

function isWireAnswer(value: unknown): value is WireAnswer {
  if (!isRecord(value)) return false
  switch (value.type) {
    case 'choice':
      return (
        typeof value.choice === 'string' &&
        typeof value.confidence === 'number' &&
        isNumberRecord(value.probabilities)
      )
    case 'score':
      return (
        typeof value.score === 'number' &&
        typeof value.confidence === 'number' &&
        isStringRecord(value.legend) &&
        isNumberRecord(value.probabilities)
      )
    case 'noul':
      return typeof value.noul === 'number'
    default:
      return false
  }
}

function isAnswers(value: unknown): value is Record<string, WireAnswer> {
  if (!isRecord(value)) return false
  const answers = Object.values(value)
  for (const answer of answers) {
    if (!isWireAnswer(answer)) return false
  }
  return true
}

function isDecisionsResponse(value: unknown): value is {
  model?: string
  answers: Record<string, WireAnswer>
  usage?: unknown
  id?: unknown
  provider?: unknown
} {
  if (!isRecord(value)) return false
  if (!isAnswers(value.answers)) return false
  if (value.model !== undefined && typeof value.model !== 'string') return false
  return true
}

function readNumber(record: Record<string, unknown>, keys: Array<string>) {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'number') return value
  }
  return undefined
}

function mapUsage(usage: unknown) {
  if (!isRecord(usage)) {
    return buildBaseUsage({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    })
  }
  const promptTokens = readNumber(usage, ['input_tokens', 'prompt_tokens']) ?? 0
  const completionTokens =
    readNumber(usage, ['output_tokens', 'completion_tokens']) ?? 0
  const totalTokens =
    readNumber(usage, ['total_tokens']) ?? promptTokens + completionTokens
  return {
    ...buildBaseUsage({
      promptTokens,
      completionTokens,
      totalTokens,
    }),
    ...extractUsageCost(usage),
  }
}

/**
 * OpenRouter evaluate adapter.
 *
 * Asks typed questions about a shared `state` through OpenRouter's
 * `/api/alpha/decisions` endpoint. Jev is not a chat model. Returns TypeSafe
 * wire answers; `decide()` maps those to the public shape.
 */
export class OpenRouterEvaluateAdapter<
  TModel extends OpenRouterEvaluateModel,
> extends BaseEvaluateAdapter<TModel, OpenRouterEvaluateProviderOptions> {
  readonly name = 'openrouter' as const

  private readonly clientConfig: OpenRouterClientConfig

  constructor(config: OpenRouterEvaluateConfig, model: TModel) {
    super({}, model)
    this.clientConfig = config
  }

  async evaluate(options: EvaluateOptions<OpenRouterEvaluateProviderOptions>) {
    const { model, state, questions, abortSignal, logger } = options
    const questionKeys = Object.keys(questions)

    logger.request(
      `activity=evaluate provider=${this.name} model=${model} questions=${questionKeys.length}`,
      { provider: this.name, model },
    )

    try {
      const send = options.wrapFetch ? options.wrapFetch(fetch) : fetch
      const response = await send(decisionsUrl(this.clientConfig.baseURL), {
        method: 'POST',
        headers: buildHeaders(this.clientConfig),
        body: JSON.stringify({ model, state, questions }),
        ...(abortSignal ? { signal: abortSignal } : {}),
      })

      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw Object.assign(
          new Error(
            `OpenRouter evaluate request failed: ${response.status} ${response.statusText}${
              detail ? ` — ${detail}` : ''
            }`,
          ),
          { status: response.status },
        )
      }

      const json: unknown = await response.json()
      if (!isDecisionsResponse(json)) {
        throw new Error('OpenRouter evaluate returned an unexpected response')
      }

      return {
        model: json.model ?? model,
        answers: json.answers,
        usage: mapUsage(json.usage),
        ...(typeof json.id === 'string' && { id: json.id }),
        ...(typeof json.provider === 'string' && { provider: json.provider }),
      }
    } catch (error) {
      logger.errors(`${this.name}.evaluate fatal`, {
        error: toRunErrorPayload(error, `${this.name}.evaluate failed`),
        source: `${this.name}.evaluate`,
      })
      throw error
    }
  }
}

/**
 * Creates an OpenRouter evaluate adapter with an explicit API key.
 *
 * Jev answers typed questions about `state`. It does not generate chat text.
 *
 * @param model OpenRouter Jev slug, for example `'~typesafe/jev-latest'`.
 * @param apiKey OpenRouter API key.
 * @param config Optional `baseURL` and headers such as `httpReferer` and `xTitle`.
 *
 * @example
 * ```typescript
 * const adapter = createOpenRouterDecider('~typesafe/jev-latest', 'sk-or-...')
 * ```
 */
export function createOpenRouterDecider<TModel extends OpenRouterEvaluateModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<OpenRouterEvaluateConfig, 'apiKey'>,
) {
  return new OpenRouterEvaluateAdapter({ apiKey, ...config }, model)
}

/**
 * Creates an OpenRouter evaluate adapter, reading `OPENROUTER_API_KEY` from
 * the environment.
 *
 * @param model OpenRouter Jev slug, for example `'~typesafe/jev-latest'`.
 * @param config Optional `baseURL` and headers such as `httpReferer` and `xTitle`.
 *
 * @example
 * ```typescript
 * import { decide, choice } from '@tanstack/ai'
 * import { openRouterDecider } from '@tanstack/ai-openrouter'
 *
 * const result = await decide({
 *   adapter: openRouterDecider('~typesafe/jev-latest'),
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
export function openRouterDecider<TModel extends OpenRouterEvaluateModel>(
  model: TModel,
  config?: Omit<OpenRouterEvaluateConfig, 'apiKey'>,
) {
  return createOpenRouterDecider(model, getOpenRouterApiKeyFromEnv(), config)
}
