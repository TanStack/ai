import { BaseTTSAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { generateId } from '@tanstack/ai-utils'
import { getVercelGatewayApiKeyFromEnv } from '../utils/client'
import { createGatewayModelCaller, isRecord } from '../utils/gateway-fetch'
import { mergeGatewayProviderOptions } from '../utils/map-gateway-options'
import type { TTSOptions } from '@tanstack/ai'
import type { VercelGatewaySpeechModel } from '../model-meta'
import type { VercelGatewayRoutingOptions } from '../text/text-provider-options'
import type { VercelGatewayClientConfig } from '../utils/client'

/**
 * Model options for Vercel AI Gateway speech models.
 */
export interface VercelGatewaySpeechProviderOptions {
  /** How the voice must speak, e.g. "Speak in a calm voice". Only some models use it. */
  instructions?: string
  /** The language of the text, e.g. `en`. */
  language?: string
  /** Options for the upstream provider, by provider name, e.g. `{ openai: { ... } }`. */
  providerOptions?: Record<string, Record<string, unknown>>
  /** Gateway routing. The adapter sends it as `providerOptions.gateway`. */
  gateway?: VercelGatewayRoutingOptions
}

export interface VercelGatewaySpeechConfig extends VercelGatewayClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: VercelGatewaySpeechProviderOptions
}

type SpeechFormat = NonNullable<TTSOptions['format']>

function contentTypeFor(format: SpeechFormat) {
  switch (format) {
    case 'mp3':
      return 'audio/mpeg'
    case 'opus':
      return 'audio/opus'
    case 'aac':
      return 'audio/aac'
    case 'flac':
      return 'audio/flac'
    case 'wav':
      return 'audio/wav'
    case 'pcm':
      return 'audio/pcm'
  }
}

/**
 * Vercel AI Gateway speech (text-to-speech) adapter.
 *
 * Sends `POST /v4/ai/speech-model` and returns the audio as base64.
 */
export class VercelGatewaySpeechAdapter<
  TModel extends VercelGatewaySpeechModel,
> extends BaseTTSAdapter<TModel, VercelGatewaySpeechProviderOptions> {
  readonly name = 'vercel-gateway' as const

  private readonly post: ReturnType<typeof createGatewayModelCaller>

  constructor(
    { defaultModelOptions, ...config }: VercelGatewaySpeechConfig,
    model: TModel,
  ) {
    super(model, { defaultModelOptions })
    this.post = createGatewayModelCaller(config)
  }

  async generateSpeech(
    options: TTSOptions<VercelGatewaySpeechProviderOptions>,
  ) {
    const { model, text, voice, format, speed, modelOptions, logger } = options

    logger.request(
      `activity=tts provider=${this.name} model=${model} format=${format ?? 'default'} voice=${voice ?? 'default'}`,
      { provider: this.name, model },
    )

    try {
      // JSON.stringify drops the undefined keys.
      const json = await this.post({
        kind: 'speech',
        model,
        body: {
          text,
          voice,
          outputFormat: format,
          instructions: modelOptions?.instructions,
          speed,
          language: modelOptions?.language,
          providerOptions: mergeGatewayProviderOptions(modelOptions),
        },
        abortSignal: options.abortSignal,
      })

      const audio = isRecord(json) ? json.audio : undefined
      if (typeof audio !== 'string' || audio === '') {
        throw new Error(`${this.name}: speech response contained no audio`)
      }

      // ponytail: the gateway does not echo the format. Without a requested
      // format, assume mp3, the default of most speech models.
      const resolvedFormat = format ?? 'mp3'
      return {
        id: generateId(this.name),
        model,
        audio,
        format: resolvedFormat,
        contentType: contentTypeFor(resolvedFormat),
      }
    } catch (error: unknown) {
      logger.errors(`${this.name}.generateSpeech fatal`, {
        error: toRunErrorPayload(error, `${this.name}.generateSpeech failed`),
        source: `${this.name}.generateSpeech`,
      })
      throw error
    }
  }
}

/**
 * Create a Vercel AI Gateway speech adapter with an explicit API key.
 *
 * @param model Speech model id, e.g. `openai/tts-1-hd`.
 * @param apiKey Vercel AI Gateway API key or OIDC token.
 * @param config Optional client config and `defaultModelOptions`.
 *
 * @example
 * ```ts
 * const adapter = createVercelGatewaySpeech('openai/tts-1-hd', 'vck_...')
 * ```
 */
export function createVercelGatewaySpeech<
  TModel extends VercelGatewaySpeechModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<VercelGatewaySpeechConfig, 'apiKey'>,
) {
  return new VercelGatewaySpeechAdapter({ apiKey, ...config }, model)
}

/**
 * Create a Vercel AI Gateway speech adapter.
 *
 * Reads `AI_GATEWAY_API_KEY`, then `VERCEL_OIDC_TOKEN`.
 *
 * @param model Speech model id, e.g. `openai/tts-1-hd`.
 * @param config Optional client config and `defaultModelOptions`.
 *
 * @example
 * ```ts
 * import { generateSpeech } from '@tanstack/ai'
 * import { vercelGatewaySpeech } from '@tanstack/ai-vercel-gateway'
 *
 * const result = await generateSpeech({
 *   adapter: vercelGatewaySpeech('openai/tts-1-hd'),
 *   text: 'Hello from TanStack AI',
 *   voice: 'alloy',
 *   format: 'mp3',
 *   threadId,
 * })
 * ```
 */
export function vercelGatewaySpeech<TModel extends VercelGatewaySpeechModel>(
  model: TModel,
  config?: Omit<VercelGatewaySpeechConfig, 'apiKey'>,
) {
  return createVercelGatewaySpeech(
    model,
    getVercelGatewayApiKeyFromEnv(),
    config,
  )
}
