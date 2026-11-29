import { resolveMediaPrompt } from '@tanstack/ai'
import { BaseVideoAdapter } from '@tanstack/ai/adapters'
import {
  createAdapterFalClient,
  falValidationMessage,
  generateId as utilGenerateId,
} from '../utils/client'
import { buildFalUsage, takeBillableUnits } from '../utils/billing'
import {
  getFalVideoDurationOptions,
  mapVideoSizeToFalFormat,
} from '../video/video-provider-options'
import {
  contentSourceToFalUrl,
  mapImageInputsToFalVideoFields,
} from '../image/image-inputs'
import type { DurationOptions } from '@tanstack/ai/adapters'
import type {
  AudioPart,
  MediaInputMetadata,
  VideoGenerationOptions,
  VideoJobResult,
  VideoPart,
  VideoStatusResult,
  VideoUrlResult,
} from '@tanstack/ai'
import type {
  FalModel,
  FalModelInput,
  FalModelVideoDuration,
  FalModelVideoSize,
  FalVideoPromptModalitiesFor,
  FalVideoProviderOptions,
} from '../model-meta'
import type { FalAdapterConfig } from '../utils/client'
import type { FalClient } from '../client/index'

/**
 * Map video conditioning inputs onto fal field names.
 * Video-to-video endpoints on fal almost universally use `video_url`; the
 * occasional model takes `video_urls` (rare). Mirror the image-input logic
 * positionally with a `reference` role escape hatch via `reference_video_urls`.
 */
function mapVideoInputsToFalFields(
  videoInputs?: ReadonlyArray<VideoPart<MediaInputMetadata>>,
): Record<string, unknown> {
  if (!videoInputs || videoInputs.length === 0) return {}
  const references: Array<string> = []
  const sources: Array<string> = []
  for (const part of videoInputs) {
    const url = videoPartToUrl(part)
    if (
      part.metadata?.role === 'reference' ||
      part.metadata?.role === 'character'
    ) {
      references.push(url)
    } else {
      sources.push(url)
    }
  }
  const out: Record<string, unknown> = {}
  if (references.length > 0) out.reference_video_urls = references
  if (sources.length === 1) {
    out.video_url = sources[0]
  } else if (sources.length > 1) {
    out.video_urls = sources
  }
  return out
}

function mapAudioInputsToFalFields(
  audioInputs?: ReadonlyArray<AudioPart<MediaInputMetadata>>,
): Record<string, unknown> {
  if (!audioInputs || audioInputs.length === 0) return {}
  const [part, ...rest] = audioInputs
  if (!part || rest.length > 0) {
    throw new Error(
      `fal: exactly one audio prompt part is supported (received ${audioInputs.length}).`,
    )
  }
  return {
    audio_url: contentSourceToFalUrl(part.source),
  }
}

function videoPartToUrl(part: VideoPart<MediaInputMetadata>): string {
  return contentSourceToFalUrl(part.source)
}

type FalQueueStatus = 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED'

interface FalStatusResponse {
  status: FalQueueStatus
  queue_position?: number
  logs?: Array<{ message: string }>
}

interface FalVideoResultData {
  video?: { url: string }
  video_url?: string
}

/**
 * Maps fal.ai queue status to TanStack AI video status.
 *
 * Note: fal.ai does not return a FAILED queue status. Errors surface
 * as exceptions when fetching results from a COMPLETED job (e.g. 422
 * validation errors). Those are handled in getVideo().
 */
function mapFalStatusToVideoStatus(
  falStatus: FalQueueStatus,
): VideoStatusResult['status'] {
  switch (falStatus) {
    case 'IN_QUEUE':
      return 'pending'
    case 'IN_PROGRESS':
      return 'processing'
    case 'COMPLETED':
      return 'completed'
    default:
      return 'processing'
  }
}

/**
 * fal.ai video generation adapter.
 * Supports MiniMax, Luma, Kling, Hunyuan, and other fal.ai video models.
 *
 * Uses fal.ai's comprehensive type system to provide autocomplete
 * and type safety for all supported video models.
 */
export class FalVideoAdapter<TModel extends FalModel> extends BaseVideoAdapter<
  TModel,
  FalVideoProviderOptions<TModel>,
  Record<TModel, FalVideoProviderOptions<TModel>>,
  Record<TModel, FalModelVideoSize<TModel>>,
  Record<TModel, FalVideoPromptModalitiesFor<TModel>>,
  Record<TModel, FalModelVideoDuration<TModel>>
> {
  override readonly kind = 'video' as const
  readonly name = 'fal' as const
  private readonly client: FalClient
  readonly defaultModelOptions: FalVideoProviderOptions<TModel> | undefined
  // Consumes fal storage URLs uploaded via falFiles().
  override readonly supportsFileSources = true

  constructor(
    model: TModel,
    config?: FalAdapterConfig<FalVideoProviderOptions<TModel>>,
  ) {
    super({}, model)
    this.client = createAdapterFalClient(config)
    this.defaultModelOptions = config?.defaultModelOptions
  }

  async createVideoJob(
    options: VideoGenerationOptions<
      FalVideoProviderOptions<TModel>,
      FalModelVideoSize<TModel>,
      FalModelVideoDuration<TModel>
    >,
  ): Promise<VideoJobResult> {
    const { size, duration, modelOptions, logger } = options

    logger.request(`activity=generateVideo provider=fal model=${this.model}`, {
      provider: 'fal',
      model: this.model,
    })

    try {
      const resolved = resolveMediaPrompt(options.prompt)
      const sizeParams = mapVideoSizeToFalFormat(size)
      const inputImageFields = mapImageInputsToFalVideoFields(
        this.model,
        resolved.images,
      )
      const videoFields = mapVideoInputsToFalFields(resolved.videos)
      const audioFields = mapAudioInputsToFalFields(resolved.audios)

      const input = {
        ...inputImageFields,
        ...videoFields,
        ...audioFields,
        // modelOptions applied after derived media fields so explicit user
        // overrides (video_url, reference_video_urls, audio_url, ...) win.
        ...modelOptions,
        // A call `size` beats an aspect_ratio / resolution default.
        ...sizeParams,
        // Media-only prompts omit the prompt field rather than sending an
        // empty string (e.g. pure image-to-video endpoints).
        ...(resolved.text ? { prompt: resolved.text } : {}),
        ...(duration !== undefined ? { duration } : {}),
      } as FalModelInput<TModel>

      // Submit to the queue and get the request ID. Pass the abortSignal per
      // request, not in the client config, so it cannot cancel other jobs.
      const { request_id } = await this.client.queue.submit(this.model, {
        input,
        ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
      })

      return {
        jobId: request_id,
        model: this.model,
      }
    } catch (error) {
      logger.errors('fal.createVideoJob fatal', {
        error,
        source: 'fal.createVideoJob',
      })
      throw error
    }
  }

  override availableDurations(): DurationOptions<
    FalModelVideoDuration<TModel>
  > {
    return getFalVideoDurationOptions(this.model)
  }

  /**
   * Cancels a queued request with the fal queue cancel endpoint. fal can refuse when the
   * request already runs, and then this rejects.
   */
  async cancelVideoJob(
    jobId: string,
    options?: { abortSignal?: AbortSignal },
  ): Promise<void> {
    await this.client.queue.cancel(this.model, {
      requestId: jobId,
      ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
    })
  }

  async getVideoStatus(
    jobId: string,
    options?: { abortSignal?: AbortSignal },
  ): Promise<VideoStatusResult> {
    const statusResponse = (await this.client.queue.status(this.model, {
      requestId: jobId,
      logs: true,
      ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
    })) as FalStatusResponse

    return {
      jobId,
      status: mapFalStatusToVideoStatus(statusResponse.status),
      ...(statusResponse.queue_position != null
        ? {
            progress: Math.max(0, 100 - statusResponse.queue_position * 10),
          }
        : {}),
    }
  }

  override async getVideo(
    jobId: string,
    options?: { abortSignal?: AbortSignal },
  ): Promise<VideoUrlResult> {
    let result
    try {
      result = await this.client.queue.result(this.model, {
        requestId: jobId,
        ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
      })
    } catch (error: unknown) {
      // A cancelled call is not a provider failure: keep the abort error.
      if (options?.abortSignal?.aborted) throw error
      // fal.ai may report COMPLETED status but throw on result fetch
      // (e.g. 422 validation errors). Extract the detailed error info.
      const validation = falValidationMessage(error)
      if (validation) {
        throw new Error(`Video generation failed: ${validation}`)
      }
      const err = error as { message?: string }
      throw new Error(
        `Failed to retrieve video result: ${err.message || String(error)}`,
      )
    }

    const data = result.data as FalVideoResultData

    // Different models return video URL in different formats
    const url = data.video?.url || data.video_url
    if (!url) {
      throw new Error('Video URL not found in response')
    }

    const usage = buildFalUsage(takeBillableUnits(result.requestId))

    return {
      jobId,
      url,
      ...(usage ? { usage } : {}),
    }
  }

  protected override generateId(): string {
    return utilGenerateId(this.name)
  }
}

/**
 * Create a fal.ai video adapter with an explicit API key.
 */
export function createFalVideo<TModel extends FalModel>(
  model: TModel,
  config?: FalAdapterConfig<FalVideoProviderOptions<TModel>>,
): FalVideoAdapter<TModel> {
  return new FalVideoAdapter(model, config)
}

/**
 * Create a fal.ai video adapter using config.apiKey or the FAL_KEY environment variable.
 */
export function falVideo<TModel extends FalModel>(
  model: TModel,
  config?: FalAdapterConfig<FalVideoProviderOptions<TModel>>,
): FalVideoAdapter<TModel> {
  return createFalVideo(model, config)
}
