import { BaseTranscriptionAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { arrayBufferToBase64, generateId } from '@tanstack/ai-utils'
import { getVercelGatewayApiKeyFromEnv } from '../utils/client'
import { createGatewayModelCaller, isRecord } from '../utils/gateway-fetch'
import type { TranscriptionOptions } from '@tanstack/ai'
import type { VercelGatewayTranscriptionModel } from '../model-meta'
import type { VercelGatewayRoutingOptions } from '../text/text-provider-options'
import type { VercelGatewayClientConfig } from '../utils/client'

/**
 * `modelOptions` for the Vercel AI Gateway transcription adapter.
 *
 * The gateway has no shared `language` or `prompt` field. Set them for the
 * provider of your model under `providerOptions`, for example
 * `{ providerOptions: { openai: { language: 'en' } } }`.
 */
export interface VercelGatewayTranscriptionProviderOptions {
  /**
   * Media type of the audio, for example `'audio/mpeg'`. Required for raw
   * base64 strings and `ArrayBuffer` input. Data URLs and `Blob`s carry
   * their own type. When set, this value wins.
   */
  mediaType?: string
  /**
   * Options per provider, sent as the gateway `providerOptions`, for example
   * `{ elevenlabs: { numSpeakers: 2 }, gateway: { order: ['openai'] } }`.
   */
  providerOptions?: Record<string, Record<string, unknown>> & {
    gateway?: VercelGatewayRoutingOptions
  }
}

export interface VercelGatewayTranscriptionConfig extends VercelGatewayClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: VercelGatewayTranscriptionProviderOptions
}

async function toGatewayAudio(
  audio: TranscriptionOptions['audio'],
  explicitMediaType: string | undefined,
) {
  if (typeof audio === 'string' && /^https?:\/\//i.test(audio)) {
    // ponytail: the gateway takes bytes only. Fetch the URL yourself if you need it.
    throw new Error(
      'Vercel Gateway transcription does not accept audio URLs. Pass the audio as base64, a Blob, or an ArrayBuffer.',
    )
  }
  let data: string
  let mediaType = explicitMediaType
  if (typeof audio === 'string') {
    const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/is.exec(audio)
    if (audio.startsWith('data:') && !match) {
      throw new Error(
        'Vercel Gateway transcription requires a base64 audio data URL',
      )
    }
    mediaType ??= match?.[1]
    data = match?.[2] ?? audio
  } else if (audio instanceof Blob) {
    mediaType ??= audio.type || undefined
    data = arrayBufferToBase64(await audio.arrayBuffer())
  } else {
    data = arrayBufferToBase64(audio)
  }
  if (!data) {
    throw new Error('Vercel Gateway transcription requires nonempty audio')
  }
  if (!mediaType) {
    throw new Error(
      "Vercel Gateway transcription cannot tell the audio type. Set modelOptions.mediaType, for example 'audio/mpeg'.",
    )
  }
  return { audio: data, mediaType }
}

function toSegments(segments: Array<unknown>) {
  return segments.flatMap((segment, index) => {
    if (!isRecord(segment)) return []
    const { text, startSecond, endSecond } = segment
    const isSegment =
      typeof text === 'string' &&
      typeof startSecond === 'number' &&
      typeof endSecond === 'number'
    if (!isSegment) return []
    return [{ id: index, start: startSecond, end: endSecond, text }]
  })
}

function toWords(words: Array<unknown>) {
  return words.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const { text, startSecond, endSecond } = entry
    const isWord =
      typeof text === 'string' &&
      typeof startSecond === 'number' &&
      typeof endSecond === 'number'
    if (!isWord) return []
    return [{ word: text, start: startSecond, end: endSecond }]
  })
}

/**
 * Vercel AI Gateway transcription adapter.
 *
 * Sends the audio as base64 JSON to `POST /v4/ai/transcription-model`.
 * The core `language`, `prompt` and `responseFormat` options are not sent.
 * Set language and prompt under `modelOptions.providerOptions.<provider>`.
 */
export class VercelGatewayTranscriptionAdapter<
  TModel extends VercelGatewayTranscriptionModel,
> extends BaseTranscriptionAdapter<
  TModel,
  VercelGatewayTranscriptionProviderOptions
> {
  readonly name = 'vercel-gateway' as const

  private readonly post: ReturnType<typeof createGatewayModelCaller>

  constructor(
    { defaultModelOptions, ...config }: VercelGatewayTranscriptionConfig,
    model: TModel,
  ) {
    super(model, { defaultModelOptions })
    this.post = createGatewayModelCaller(config)
  }

  async transcribe(
    options: TranscriptionOptions<VercelGatewayTranscriptionProviderOptions>,
  ) {
    const { model, logger, abortSignal, modelOptions } = options
    try {
      const input = await toGatewayAudio(options.audio, modelOptions?.mediaType)
      logger.request(
        `activity=transcription provider=${this.name} model=${model}`,
        { provider: this.name, model },
      )
      const json = await this.post({
        kind: 'transcription',
        model,
        body: {
          ...input,
          ...(modelOptions?.providerOptions
            ? { providerOptions: modelOptions.providerOptions }
            : {}),
        },
        abortSignal,
        ...(options.wrapFetch ? { wrapFetch: options.wrapFetch } : {}),
      })
      if (!isRecord(json) || typeof json.text !== 'string') {
        throw new Error(
          'Vercel Gateway transcription response had an unexpected shape',
        )
      }
      return {
        id: generateId(this.name),
        model,
        text: json.text,
        ...(typeof json.language === 'string' && { language: json.language }),
        ...(typeof json.durationInSeconds === 'number' && {
          duration: json.durationInSeconds,
        }),
        ...(Array.isArray(json.segments) && {
          segments: toSegments(json.segments),
        }),
        ...(Array.isArray(json.words) && {
          words: toWords(json.words),
        }),
      }
    } catch (error: unknown) {
      logger.errors(`${this.name}.transcribe fatal`, {
        error: toRunErrorPayload(error, `${this.name}.transcribe failed`),
        source: `${this.name}.transcribe`,
      })
      throw error
    }
  }
}

/**
 * Create a Vercel AI Gateway transcription adapter with an explicit API key.
 *
 * @param model Transcription model id, for example `'openai/whisper-1'`.
 * @param apiKey Vercel AI Gateway API key.
 * @param config Optional client config (`baseURL`, `fetch`, `defaultModelOptions`).
 *
 * @example
 * ```ts
 * const adapter = createVercelGatewayTranscription('openai/whisper-1', 'vck_...')
 * ```
 */
export function createVercelGatewayTranscription<
  TModel extends VercelGatewayTranscriptionModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<VercelGatewayTranscriptionConfig, 'apiKey'>,
) {
  return new VercelGatewayTranscriptionAdapter({ apiKey, ...config }, model)
}

/**
 * Create a Vercel AI Gateway transcription adapter.
 *
 * Reads `AI_GATEWAY_API_KEY`, then `VERCEL_OIDC_TOKEN`.
 *
 * @param model Transcription model id, for example `'openai/whisper-1'`.
 * @param config Optional client config (`baseURL`, `fetch`, `defaultModelOptions`).
 *
 * @example
 * ```ts
 * import { generateTranscription } from '@tanstack/ai'
 * import { vercelGatewayTranscription } from '@tanstack/ai-vercel-gateway'
 *
 * const result = await generateTranscription({
 *   adapter: vercelGatewayTranscription('openai/whisper-1'),
 *   audio: file,
 *   modelOptions: { providerOptions: { openai: { language: 'en' } } },
 * })
 * ```
 */
export function vercelGatewayTranscription<
  TModel extends VercelGatewayTranscriptionModel,
>(model: TModel, config?: Omit<VercelGatewayTranscriptionConfig, 'apiKey'>) {
  return createVercelGatewayTranscription(
    model,
    getVercelGatewayApiKeyFromEnv(),
    config,
  )
}
