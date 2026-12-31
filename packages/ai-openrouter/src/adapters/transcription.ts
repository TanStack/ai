import { BaseTranscriptionAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { arrayBufferToBase64 } from '@tanstack/ai-utils'
import { createCaller } from '../client/http'
import { clientForCall } from '../internal/wrap-fetch'
import { getOpenRouterApiKeyFromEnv } from '../utils/client'
import type { OpenRouterClientOptions } from '../client/http'
import type { TranscriptionOptions, TranscriptionResult } from '@tanstack/ai'
import type {
  OpenRouterTranscriptionAudioFormat,
  OpenRouterTranscriptionModel,
  OpenRouterTranscriptionProviderOptions,
} from '../transcription/transcription-provider-options'

export interface OpenRouterTranscriptionConfig extends OpenRouterClientOptions {
  defaultModelOptions?: OpenRouterTranscriptionProviderOptions
}

const FORMATS: Record<string, OpenRouterTranscriptionAudioFormat> = {
  wav: 'wav',
  'x-wav': 'wav',
  wave: 'wav',
  mp3: 'mp3',
  mpeg: 'mp3',
  flac: 'flac',
  'x-flac': 'flac',
  m4a: 'm4a',
  mp4: 'm4a',
  'x-m4a': 'm4a',
  ogg: 'ogg',
  webm: 'webm',
  aac: 'aac',
}

async function inputAudio(
  audio: TranscriptionOptions['audio'],
  explicitFormat: OpenRouterTranscriptionAudioFormat | undefined,
) {
  if (typeof audio === 'string' && /^https?:\/\//i.test(audio)) {
    return explicitFormat
      ? { url: audio, format: explicitFormat }
      : { url: audio }
  }
  let format: string | undefined = explicitFormat
  let data: string
  if (typeof audio === 'string') {
    const match = /^data:audio\/([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i.exec(
      audio,
    )
    if (audio.startsWith('data:') && !match) {
      throw new Error(
        'OpenRouter transcription requires a base64 audio data URL',
      )
    }
    format ??= match?.[1]?.toLowerCase()
    data = match?.[2] ?? audio
    if (
      !data ||
      data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    ) {
      throw new Error('OpenRouter transcription requires valid base64 audio')
    }
  } else {
    if (audio instanceof Blob) {
      const subtype = audio.type.split(';')[0]?.split('/')[1]?.toLowerCase()
      format ??=
        subtype && Object.hasOwn(FORMATS, subtype) ? subtype : undefined
      if (!format && typeof File !== 'undefined' && audio instanceof File) {
        format = audio.name.split('.').pop()?.toLowerCase()
      }
      data = arrayBufferToBase64(await audio.arrayBuffer())
    } else {
      data = arrayBufferToBase64(audio)
    }
    if (!data)
      throw new Error('OpenRouter transcription requires nonempty audio')
  }
  const normalized =
    format && Object.hasOwn(FORMATS, format) ? FORMATS[format] : undefined
  if (!normalized) {
    throw new Error('Set modelOptions.audioFormat to a supported audio format')
  }
  return { data, format: normalized }
}

interface TranscriptionResponse {
  text: string
  language?: string
  duration?: number
  segments?: Array<{
    id?: number
    start: number
    end: number
    text: string
    speaker?: number | string
    speaker_label?: string
  }>
  words?: TranscriptionResult['words']
  usage?: {
    seconds?: number
    input_tokens?: number
    output_tokens?: number
    total_tokens?: number
    cost?: number
  }
}

/** File transcription through OpenRouter's dedicated STT endpoint. */
export class OpenRouterTranscriptionAdapter<
  TModel extends OpenRouterTranscriptionModel,
> extends BaseTranscriptionAdapter<
  TModel,
  OpenRouterTranscriptionProviderOptions
> {
  readonly name = 'openrouter' as const
  private readonly call: ReturnType<typeof createCaller>
  private readonly sdkOptions: OpenRouterClientOptions

  constructor(
    { defaultModelOptions, ...config }: OpenRouterTranscriptionConfig,
    model: TModel,
  ) {
    super(model, { defaultModelOptions })
    this.call = createCaller(config)
    this.sdkOptions = config
  }

  async transcribe(
    options: TranscriptionOptions<OpenRouterTranscriptionProviderOptions>,
  ): Promise<TranscriptionResult> {
    const {
      model,
      audio,
      language,
      prompt,
      responseFormat,
      logger,
      abortSignal,
    } = options
    try {
      abortSignal?.throwIfAborted()
      if (
        responseFormat &&
        responseFormat !== 'json' &&
        responseFormat !== 'verbose_json'
      ) {
        throw new Error(
          'OpenRouter transcription supports json and verbose_json response formats',
        )
      }
      const { audioFormat, ...modelOptions } = options.modelOptions ?? {}
      if (modelOptions.diarize === true && responseFormat !== 'verbose_json') {
        throw new Error(
          'OpenRouter diarize requires responseFormat verbose_json',
        )
      }
      const input = await inputAudio(audio, audioFormat)
      abortSignal?.throwIfAborted()
      logger.request(
        `activity=transcription provider=${this.name} model=${model}`,
        { provider: this.name, model },
      )
      const { response } = await clientForCall(
        this.call,
        this.sdkOptions,
        options.wrapFetch,
        createCaller,
      )(
        {
          method: 'POST',
          path: 'audio/transcriptions',
          body: JSON.stringify({
            ...modelOptions,
            model,
            input_audio: input,
            language,
            prompt,
            response_format: responseFormat,
          }),
          accept: 'application/json',
          okStatus: 200,
          okTypes: ['application/json'],
          errorStatuses: [
            400, 401, 402, 403, 404, 408, 413, 422, 429, 500, 502, 503, 524,
            529,
          ],
        },
        abortSignal ? { fetchOptions: { signal: abortSignal } } : undefined,
      )
      const data = (await response.json()) as TranscriptionResponse | null
      if (!data || typeof data.text !== 'string')
        throw new Error('OpenRouter transcription returned an invalid response')
      const usage = data.usage
      return {
        id: response.headers.get('x-generation-id') ?? this.generateId(),
        model,
        text: data.text,
        ...(data.language !== undefined && { language: data.language }),
        ...(data.duration !== undefined && { duration: data.duration }),
        ...(data.segments && {
          segments: data.segments.map((s, index) => {
            const speaker =
              s.speaker_label ??
              (s.speaker !== undefined ? String(s.speaker) : undefined)
            return {
              id: s.id ?? index,
              start: s.start,
              end: s.end,
              text: s.text,
              ...(speaker !== undefined && { speaker }),
            }
          }),
        }),
        ...(data.words && { words: data.words }),
        ...(usage && {
          usage: {
            promptTokens: usage.input_tokens ?? 0,
            completionTokens: usage.output_tokens ?? 0,
            totalTokens:
              usage.total_tokens ??
              (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
            ...(usage.seconds !== undefined && {
              billed: { quantity: usage.seconds, unit: 'seconds' },
            }),
            ...(usage.cost !== undefined && { cost: usage.cost }),
          },
        }),
      }
    } catch (error) {
      logger.errors(`${this.name}.transcribe fatal`, {
        error: toRunErrorPayload(error, `${this.name}.transcribe failed`),
        source: `${this.name}.transcribe`,
      })
      throw error
    }
  }
}

export function createOpenRouterTranscription<
  TModel extends OpenRouterTranscriptionModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<OpenRouterTranscriptionConfig, 'apiKey'>,
) {
  return new OpenRouterTranscriptionAdapter({ apiKey, ...config }, model)
}

export function openRouterTranscription<
  TModel extends OpenRouterTranscriptionModel,
>(model: TModel, config?: Omit<OpenRouterTranscriptionConfig, 'apiKey'>) {
  return createOpenRouterTranscription(
    model,
    getOpenRouterApiKeyFromEnv(),
    config,
  )
}
