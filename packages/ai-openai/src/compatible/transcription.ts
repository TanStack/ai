import { BaseTranscriptionAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { base64ToArrayBuffer } from '@tanstack/ai-utils'
import { clientFor, createOpenAIClient } from '@tanstack/openai-base'
import { toFile } from 'openai/uploads'
import type { TranscriptionOptions, TranscriptionResult } from '@tanstack/ai'
import type { OpenAIClientLike } from '@tanstack/openai-base'
import type { ClientOptions } from 'openai'

const MIME_TO_EXTENSION: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/x-mpeg': 'mp3',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-flac': 'flac',
  'audio/x-m4a': 'm4a',
}

/** Configuration for a transcription model on an OpenAI-compatible server. */
export interface OpenAICompatibleTranscriptionConfig extends Omit<
  ClientOptions,
  'apiKey' | 'baseURL'
> {
  name?: string
  baseURL: string
  apiKey: NonNullable<ClientOptions['apiKey']>
  defaultModelOptions?: Record<string, unknown>
}

export class OpenAICompatibleTranscriptionAdapter<
  TModel extends string,
> extends BaseTranscriptionAdapter<TModel, Record<string, unknown>> {
  readonly name: string
  protected client: OpenAIClientLike
  /** The fetch that the adapter gave the client. */
  private readonly baseFetch: ClientOptions['fetch']

  constructor(model: TModel, config: OpenAICompatibleTranscriptionConfig) {
    const {
      name = 'openai-compatible',
      defaultModelOptions,
      ...clientOptions
    } = config
    super(model, { defaultModelOptions })
    this.name = name
    this.client = createOpenAIClient(clientOptions)
    this.baseFetch = clientOptions.fetch
  }

  async transcribe(
    options: TranscriptionOptions<Record<string, unknown>>,
  ): Promise<TranscriptionResult> {
    const { model, language, prompt, logger } = options
    try {
      let audio = options.audio
      let type = 'audio/mpeg'
      if (typeof audio === 'string') {
        if (audio.startsWith('data:')) {
          const comma = audio.indexOf(',')
          const header = audio.slice(0, comma)
          if (comma < 0 || !/;base64$/i.test(header)) {
            throw new Error(
              'Audio data URLs must contain base64-encoded audio.',
            )
          }
          type = /^data:([^;]+)/.exec(header)?.[1] || type
          audio = base64ToArrayBuffer(audio.slice(comma + 1))
        } else {
          audio = base64ToArrayBuffer(audio)
        }
      }
      if (audio instanceof Blob) type = audio.type || type
      const mime = type.split(';')[0]?.toLowerCase() || 'audio/mpeg'
      const extension = MIME_TO_EXTENSION[mime] || mime.split('/')[1] || 'mp3'
      const filename = audio instanceof File ? audio.name : `audio.${extension}`
      const file = await toFile(audio, filename, { type })

      logger.request(
        `activity=transcription provider=${this.name} model=${model}`,
        { provider: this.name, model },
      )
      const response:
        | string
        | Pick<
            TranscriptionResult,
            'text' | 'language' | 'duration' | 'segments' | 'words'
          > = await clientFor(
        this.client,
        options,
        this.baseFetch,
      ).audio.transcriptions.create(
        {
          ...options.modelOptions,
          model,
          file,
          // Some compatible servers reject even `stream: false`.
          stream: undefined,
          ...(language !== undefined ? { language } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(options.responseFormat !== undefined
            ? { response_format: options.responseFormat }
            : {}),
        },
        { signal: options.abortSignal },
      )
      const transcript =
        typeof response === 'string' ? { text: response } : response
      return {
        id: this.generateId(),
        model,
        text: transcript.text,
        ...(transcript.language !== undefined
          ? { language: transcript.language }
          : language !== undefined
            ? { language }
            : {}),
        ...(transcript.duration !== undefined
          ? { duration: transcript.duration }
          : {}),
        ...(transcript.segments !== undefined
          ? { segments: transcript.segments }
          : {}),
        ...(transcript.words !== undefined ? { words: transcript.words } : {}),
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

/** Create a transcription adapter for any OpenAI-compatible model ID. */
export function openaiCompatibleTranscription<const TModel extends string>(
  model: TModel,
  config: OpenAICompatibleTranscriptionConfig,
): OpenAICompatibleTranscriptionAdapter<TModel> {
  return new OpenAICompatibleTranscriptionAdapter(model, config)
}
