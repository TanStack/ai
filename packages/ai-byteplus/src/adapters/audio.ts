import { BaseAudioAdapter } from '@tanstack/ai/adapters'
import { generateId } from '@tanstack/ai-utils'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import {
  bytePlusArkError,
  bytePlusArkHeaders,
  bytePlusTimeoutSignal,
  getBytePlusArkApiKeyFromEnv,
  readJsonBody,
  toHeaderRecord,
  withBytePlusArkDefaults,
} from '../utils/client'
import { getContentType } from './tts'
import type {
  AudioGenerationOptions,
  AudioGenerationResult,
} from '@tanstack/ai'
import type { BytePlusAudioModel } from '../model-meta'
import type { BytePlusArkConfig } from '../utils/client'
import type {
  BytePlusAudioGenerationContent,
  BytePlusAudioGenerationRequest,
  BytePlusAudioGenerationResponse,
  BytePlusAudioProviderOptions,
} from '../audio/audio-generation'

/** Configuration for the BytePlus audio generation adapter. */
export interface BytePlusAudioConfig extends BytePlusArkConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: BytePlusAudioProviderOptions
}

/**
 * BytePlus-specific extension of `AudioGenerationResult`. `audio` is the first
 * track. `content` is the whole response block: the other tracks of a track
 * separation, the subtitle files and the dubbed video. Its URLs are valid for
 * 24 hours.
 *
 * `generateAudio()` returns the cross-provider type, so annotate the result
 * to read `content`:
 *
 * ```ts
 * const result: BytePlusAudioResult = await generateAudio({
 *   adapter,
 *   prompt,
 *   threadId: 'thread-1',
 * })
 * ```
 */
export interface BytePlusAudioResult extends AudioGenerationResult {
  /** Always set by this adapter. */
  content?: BytePlusAudioGenerationContent
}

/**
 * BytePlus audio generation adapter (Dola-Seed-Audio-1.5).
 *
 * Talks to `POST {baseURL}/contents/generations` on the Ark host, with the Ark
 * key. The request is synchronous and the audio comes back as a URL.
 *
 * The prompt is the text part. Reference audio, voices, an image or a video
 * go in `modelOptions.content`, and so do the inputs of the two other tasks,
 * track separation and video dubbing.
 *
 * @example
 * ```ts
 * const adapter = byteplusAudio('dola-seed-audio-1-5-261128')
 * const result = await generateAudio({
 *   adapter,
 *   prompt: 'A calm female voice says: welcome to the guitar store. About 5 seconds. Soft rain behind her.',
 *   threadId: 'thread-1',
 *   modelOptions: { output_format: 'mp3' },
 * })
 * console.log(result.audio.url)
 * ```
 */
export class BytePlusAudioAdapter<
  TModel extends BytePlusAudioModel,
> extends BaseAudioAdapter<TModel, BytePlusAudioProviderOptions> {
  readonly name = 'byteplus' as const

  /** Config with the Ark base URL resolved and trailing slashes trimmed. */
  private readonly clientConfig: Omit<BytePlusArkConfig, 'baseURL'> & {
    baseURL: string
  }

  constructor(
    model: TModel,
    { defaultModelOptions, ...config }: BytePlusAudioConfig,
  ) {
    super(model, { defaultModelOptions })
    this.clientConfig = withBytePlusArkDefaults(config)
  }

  async generateAudio(
    options: AudioGenerationOptions<BytePlusAudioProviderOptions>,
  ): Promise<BytePlusAudioResult> {
    const { logger, prompt, duration } = options
    const model = this.model
    const { content = [], ...modelOptions } = options.modelOptions ?? {}

    logger.request(`activity=generateAudio provider=byteplus model=${model}`, {
      provider: 'byteplus',
      model,
    })

    if (duration !== undefined) {
      logger.warn(
        'BytePlus audio generation has no duration field — the `duration` option is ignored. Describe the length in the prompt.',
        { provider: 'byteplus', model },
      )
    }

    const request: BytePlusAudioGenerationRequest = {
      ...modelOptions,
      model,
      // Video dubbing takes no text, so an empty prompt sends no text part.
      content: [
        ...(prompt ? [{ type: 'text', text: prompt } as const] : []),
        ...content,
      ],
    }

    try {
      const signal = bytePlusTimeoutSignal(
        this.clientConfig.timeout,
        options.abortSignal,
      )
      const fetchImpl = this.clientConfig.fetch ?? globalThis.fetch
      const response = await fetchImpl(
        `${this.clientConfig.baseURL}/contents/generations`,
        {
          method: 'POST',
          ...(signal && { signal }),
          headers: bytePlusArkHeaders(
            this.clientConfig.apiKey,
            toHeaderRecord(this.clientConfig.defaultHeaders),
          ),
          body: JSON.stringify(request),
        },
      )

      const body = await readJsonBody(response)
      // A 200 can carry an `error` object, which `bytePlusArkError` reads.
      const failed =
        typeof body !== 'object' || body === null || 'error' in body
      if (!response.ok || failed) {
        throw bytePlusArkError(response.status, body, 'audio generation')
      }

      const payload: BytePlusAudioGenerationResponse = body
      const url = payload.content?.audios?.[0]?.url
      if (!payload.content || !url) {
        throw bytePlusArkError(
          response.status,
          body,
          'audio generation returned no audio',
        )
      }

      const billedMs = payload.usage?.duration_ms
      // `duration_ms` is the billed length, not the length of the clip.
      const durationMs = payload.usage?.final_duration_ms

      return {
        id: payload.id ?? generateId(this.name),
        model: payload.model ?? model,
        audio: {
          url,
          contentType: getContentType(
            payload.output_format ?? modelOptions.output_format ?? 'wav',
            payload.audio_config?.sample_rate ??
              modelOptions.audio_config?.sample_rate ??
              44100,
          ),
          ...(durationMs !== undefined && { duration: durationMs / 1000 }),
        },
        content: payload.content,
        ...(billedMs !== undefined && {
          usage: {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            billed: { quantity: billedMs / 1000, unit: 'seconds' },
          },
        }),
      }
    } catch (error) {
      logger.errors('byteplus.generateAudio fatal', {
        error: toRunErrorPayload(error, 'byteplus.generateAudio failed'),
        source: 'byteplus.generateAudio',
      })
      throw error
    }
  }
}

/**
 * Creates a BytePlus audio generation adapter with an explicit Ark API key.
 *
 * @example
 * ```ts
 * const adapter = createBytePlusAudio('dola-seed-audio-1-5-261128', 'ark-...')
 * ```
 */
export function createBytePlusAudio<TModel extends BytePlusAudioModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<BytePlusAudioConfig, 'apiKey'>,
): BytePlusAudioAdapter<TModel> {
  return new BytePlusAudioAdapter(model, { apiKey, ...config })
}

/**
 * Creates a BytePlus audio generation adapter, reading `ARK_API_KEY` from the
 * environment.
 *
 * @throws Error if `ARK_API_KEY` is not set.
 */
export function byteplusAudio<TModel extends BytePlusAudioModel>(
  model: TModel,
  config?: Omit<BytePlusAudioConfig, 'apiKey'>,
): BytePlusAudioAdapter<TModel> {
  return createBytePlusAudio(model, getBytePlusArkApiKeyFromEnv(), config)
}
