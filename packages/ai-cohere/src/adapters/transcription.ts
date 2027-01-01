import { BaseTranscriptionAdapter } from '@tanstack/ai/adapters'
import { audioExtension, base64ToArrayBuffer } from '@tanstack/ai-utils'
import {
  fetchWithTimeout,
  getCohereApiKeyFromEnv,
  resolveCohereTransport,
} from '../utils/client'
import type {
  TranscriptionOptions,
  TranscriptionResult,
  TranscriptionWord,
} from '@tanstack/ai'
import type { CohereTranscriptionModel } from '../model-meta'
import type { CohereClientConfig } from '../utils/client'

export interface CohereTranscriptionProviderOptions {
  temperature?: number
  timestampGranularities?: ReadonlyArray<'word'>
  transcriptMode?: 'verbatim' | 'clean'
}

export interface CohereTranscriptionConfig extends CohereClientConfig {
  defaultModelOptions?: CohereTranscriptionProviderOptions
}

function toAudioFile(audio: TranscriptionOptions['audio']): File {
  if (audio instanceof File) return audio

  let data: BlobPart = audio
  let type = audio instanceof Blob ? audio.type || 'audio/mpeg' : 'audio/mpeg'
  if (typeof audio === 'string') {
    const match = /^data:([^;,]+)(?:;[^;,]+)*;base64,(.*)$/is.exec(audio)
    if (!match && audio.startsWith('data:')) {
      throw new Error('Cohere transcription needs a base64 data URL')
    }
    type = match?.[1] ?? type
    data = base64ToArrayBuffer(match?.[2] ?? audio)
  }

  const extension = audioExtension(type)
  if (!extension) throw new Error(`Unsupported Cohere audio type: ${type}`)
  return new File([data], `audio.${extension}`, { type })
}

function isTranscriptionWord(value: unknown): value is TranscriptionWord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'word' in value &&
    typeof value.word === 'string' &&
    'start' in value &&
    typeof value.start === 'number' &&
    'end' in value &&
    typeof value.end === 'number'
  )
}

export class CohereTranscriptionAdapter<
  TModel extends CohereTranscriptionModel,
> extends BaseTranscriptionAdapter<TModel, CohereTranscriptionProviderOptions> {
  readonly name = 'cohere' as const

  constructor(
    private readonly clientConfig: CohereTranscriptionConfig,
    model: TModel,
  ) {
    super(model, { defaultModelOptions: clientConfig.defaultModelOptions })
  }

  async transcribe(
    options: TranscriptionOptions<CohereTranscriptionProviderOptions>,
  ): Promise<TranscriptionResult> {
    const { model, audio, language, modelOptions, abortSignal, logger } =
      options
    const { baseUrl, headers } = resolveCohereTransport(this.clientConfig)
    const requestHeaders = new Headers(headers)
    requestHeaders.set('Authorization', `Bearer ${this.clientConfig.apiKey}`)
    requestHeaders.delete('Content-Type')

    const form = new FormData()
    form.set('model', model)
    form.set('language', language ?? 'auto')
    const responseFormat = options.responseFormat ?? 'verbose_json'
    if (responseFormat !== 'json' && responseFormat !== 'verbose_json') {
      throw new Error(
        `Unsupported Cohere transcription response format: ${responseFormat}`,
      )
    }
    form.set('response_format', responseFormat)
    if (modelOptions?.temperature !== undefined) {
      form.set('temperature', String(modelOptions.temperature))
    }
    if (modelOptions?.transcriptMode !== undefined) {
      form.set('transcript_mode', modelOptions.transcriptMode)
    }
    for (const granularity of modelOptions?.timestampGranularities ?? []) {
      form.append('timestamp_granularities[]', granularity)
    }
    form.set('file', toAudioFile(audio))

    logger.request(
      `activity=generateTranscription provider=cohere model=${model}`,
      { provider: this.name, model },
    )

    try {
      const json = await fetchWithTimeout(
        `${baseUrl}/v2/audio/transcriptions`,
        {
          method: 'POST',
          headers: requestHeaders,
          body: form,
          signal: abortSignal,
        },
        this.clientConfig.timeout ?? 30_000,
        async (response): Promise<unknown> => {
          if (!response.ok) {
            const detail = await response.text()
            throw new Error(
              `Cohere transcription request failed: ${response.status} ${detail}`,
            )
          }
          return response.json()
        },
        options.wrapFetch ? options.wrapFetch(fetch) : fetch,
      )

      if (
        typeof json !== 'object' ||
        json === null ||
        !('text' in json) ||
        typeof json.text !== 'string'
      ) {
        throw new Error('Cohere transcription response had an unexpected shape')
      }

      const words = 'words' in json ? json.words : undefined
      const resolvedLanguage =
        'language' in json && typeof json.language === 'string'
          ? json.language
          : language
      return {
        id: this.generateId(),
        model,
        text: json.text,
        ...(resolvedLanguage && resolvedLanguage !== 'auto'
          ? { language: resolvedLanguage }
          : {}),
        ...('duration' in json && typeof json.duration === 'number'
          ? { duration: json.duration }
          : {}),
        ...(Array.isArray(words) && words.every(isTranscriptionWord)
          ? { words }
          : {}),
      }
    } catch (error) {
      logger.errors('cohere.transcribe fatal', {
        error,
        source: 'cohere.transcribe',
      })
      throw error
    }
  }
}

export function createCohereTranscription<
  TModel extends CohereTranscriptionModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<CohereTranscriptionConfig, 'apiKey'>,
): CohereTranscriptionAdapter<TModel> {
  return new CohereTranscriptionAdapter({ ...config, apiKey }, model)
}

export function cohereTranscription<TModel extends CohereTranscriptionModel>(
  model: TModel,
  config?: Omit<CohereTranscriptionConfig, 'apiKey'>,
): CohereTranscriptionAdapter<TModel> {
  return createCohereTranscription(model, getCohereApiKeyFromEnv(), config)
}
