import { BaseEvaluateAdapter } from '@tanstack/ai/adapters'
import { sendWith } from '@tanstack/ai-utils/kubb'
import { typesafePostV1Systemone } from '../generated/client/sdk'
import type { EvaluateOptions } from '@tanstack/ai/adapters'
import type { TokenUsage, WireAnswer } from '@tanstack/ai'
import {
  getTypesafeApiKeyFromEnv,
  resolveTypesafeTransport,
} from '../utils/client'
import type { TypesafeClientConfig } from '../utils/client'
import type { TypesafeEvaluateModel } from '../model-meta'

/** Configuration for the TypeSafe evaluate adapter. */
export interface TypesafeEvaluateConfig extends TypesafeClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: Record<string, unknown>
}

/** Default request timeout, matching `TypesafeClientConfig.timeout`. */
const DEFAULT_TIMEOUT_MS = 30_000

/**
 * The signal for one request: the caller's `abortSignal` combined with the
 * configured `timeout` (default 30s). A non-positive or non-finite timeout
 * disables the deadline, so only the caller's signal can abort.
 */
function requestSignal(
  timeout: number | undefined,
  abortSignal: AbortSignal | undefined,
): AbortSignal | undefined {
  const ms = timeout ?? DEFAULT_TIMEOUT_MS
  const timeoutSignal =
    Number.isFinite(ms) && ms > 0 ? AbortSignal.timeout(ms) : undefined
  return timeoutSignal && abortSignal
    ? AbortSignal.any([timeoutSignal, abortSignal])
    : (timeoutSignal ?? abortSignal)
}

/** Shape of the TypeSafe `POST /v1/systemone` response we depend on. */
interface TypesafeEvaluateResponse {
  model: string
  answers: Record<string, WireAnswer>
  usage: { input_tokens: number; output_tokens: number }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTypesafeEvaluateResponse(
  value: unknown,
): value is TypesafeEvaluateResponse {
  if (!isRecord(value)) return false
  const usage = value['usage']
  const answers = value['answers']
  return (
    typeof value['model'] === 'string' &&
    isRecord(answers) &&
    isRecord(usage) &&
    typeof usage['input_tokens'] === 'number' &&
    typeof usage['output_tokens'] === 'number'
  )
}

/**
 * TypeSafe evaluate adapter.
 *
 * Talks to TypeSafe's `POST /v1/systemone` endpoint over raw `fetch` — no SDK.
 * Returns the provider wire answers. The `decide()` activity maps
 * those to the unified public result.
 */
export class TypesafeEvaluateAdapter<
  TModel extends TypesafeEvaluateModel,
> extends BaseEvaluateAdapter<TModel, Record<string, unknown>> {
  readonly name = 'typesafe' as const

  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly headers: Record<string, string>
  private readonly timeout: number | undefined
  private readonly fetchFn: typeof fetch | undefined

  constructor(config: TypesafeEvaluateConfig, model: TModel) {
    const { defaultModelOptions, ...clientConfig } = config
    super({ defaultModelOptions }, model)
    this.apiKey = clientConfig.apiKey
    const transport = resolveTypesafeTransport(clientConfig)
    this.baseUrl = transport.baseUrl
    this.headers = transport.headers
    this.timeout = clientConfig.timeout
    this.fetchFn = clientConfig.fetch
  }

  /**
   * POST `{ ...modelOptions, model, state, questions }` to TypeSafe and return wire answers
   * plus mapped token usage. Does not invent unified `.value` fields.
   *
   * @throws An `Error` with a numeric `status` (the HTTP status code) when
   * TypeSafe answers with a non-OK response.
   */
  async evaluate(options: EvaluateOptions) {
    const { model, state, questions, modelOptions, abortSignal, logger } =
      options
    const baseFetch = this.fetchFn ?? globalThis.fetch
    const fetchFn = options.wrapFetch ? options.wrapFetch(baseFetch) : baseFetch

    logger.request(`activity=evaluate provider=${this.name} model=${model}`, {
      provider: this.name,
      model,
    })

    let response: Response
    try {
      ;({ response } = await typesafePostV1Systemone({
        client: sendWith(async (request) => {
          const res = await fetchFn(`${this.baseUrl}${request.path}`, {
            method: request.method,
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json',
              ...this.headers,
            },
            body: request.body,
            ...(request.signal ? { signal: request.signal } : {}),
          })
          if (!res.ok) {
            const detail = await res.text().catch(() => '')
            throw Object.assign(
              new Error(
                `TypeSafe evaluate request failed: ${res.status} ${res.statusText}${
                  detail ? ` — ${detail}` : ''
                }`,
              ),
              { status: res.status },
            )
          }
          return res
        }),
        body: {
          ...modelOptions,
          model,
          // @ts-expect-error public type mismatch: EvaluateJsonValue uses `object`, the document an index-signature record
          state,
          // @ts-expect-error public type mismatch: WireQuestion instructions take EvaluateJsonValue (`object`), the document an index-signature record
          questions,
        },
        signal: requestSignal(this.timeout, abortSignal),
      }))
    } catch (error) {
      logger.errors(`${this.name}.evaluate fatal`, {
        error,
        source: `${this.name}.evaluate`,
      })
      throw error
    }

    const json: unknown = await response.json()
    if (!isTypesafeEvaluateResponse(json)) {
      throw new Error('TypeSafe evaluate response had an unexpected shape')
    }

    const promptTokens = json.usage.input_tokens
    const completionTokens = json.usage.output_tokens
    const usage: TokenUsage = {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    }

    return {
      model: json.model,
      answers: json.answers,
      usage,
    }
  }
}

/**
 * Creates a TypeSafe evaluate adapter with an explicit API key.
 *
 * @example
 * ```typescript
 * const adapter = createTypesafeDecider('jev-latest', 'ts-...')
 * ```
 */
export function createTypesafeDecider<TModel extends TypesafeEvaluateModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<TypesafeEvaluateConfig, 'apiKey'>,
) {
  return new TypesafeEvaluateAdapter({ apiKey, ...config }, model)
}

/**
 * Creates a TypeSafe evaluate adapter, reading `TYPESAFE_API_KEY` from the
 * environment.
 *
 * @throws Error if `TYPESAFE_API_KEY` is not found.
 *
 * @example
 * ```typescript
 * import { decide, boolean } from '@tanstack/ai'
 * import { typesafeDecider } from '@tanstack/ai-typesafe'
 *
 * const result = await decide({
 *   adapter: typesafeDecider('jev-latest'),
 *   state: ticket,
 *   questions: {
 *     refund: boolean({
 *       instructions: 'Is the customer asking for a refund?',
 *     }),
 *   },
 * })
 * ```
 */
export function typesafeDecider<TModel extends TypesafeEvaluateModel>(
  model: TModel,
  config?: Omit<TypesafeEvaluateConfig, 'apiKey'>,
) {
  return createTypesafeDecider(model, getTypesafeApiKeyFromEnv(), config)
}
