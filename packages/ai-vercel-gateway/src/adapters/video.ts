import { isFileSource, resolveMediaPrompt } from '@tanstack/ai'
import { BaseVideoAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { arrayBufferToBase64, base64ToUint8Array } from '@tanstack/ai-utils'
import { getVercelGatewayApiKeyFromEnv } from '../utils/client'
import { createGatewayModelCaller, isRecord } from '../utils/gateway-fetch'
import { mergeGatewayProviderOptions } from '../utils/map-gateway-options'
import { getVideoDurationOptions } from '../video/video-provider-options'
import type {
  ContentPartSource,
  ImagePart,
  MediaInputMetadata,
  VideoGenerationOptions,
  VideoPart,
  VideoStatusResult,
} from '@tanstack/ai'
import type {
  VercelGatewayVideoModel,
  VercelGatewayVideoModelDurationByName,
  VercelGatewayVideoModelInputModalitiesByName,
  VercelGatewayVideoModelSizeByName,
} from '../model-meta'
import type {
  VercelGatewayVideoModelProviderOptionsByName,
  VercelGatewayVideoProviderOptions,
} from '../video/video-provider-options'
import type { VercelGatewayClientConfig } from '../utils/client'

export interface VercelGatewayVideoConfig<
  TModel extends VercelGatewayVideoModel = VercelGatewayVideoModel,
> extends VercelGatewayClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: VercelGatewayVideoProviderOptions<TModel>
}

const NAME = 'vercel-gateway'

/** The gateway file shape for image and video inputs. */
function toGatewayFile(source: ContentPartSource) {
  if (isFileSource(source)) {
    throw new Error(
      `${NAME}: video inputs must be a url or data source, not a provider file handle.`,
    )
  }
  if (source.type === 'url') {
    return { type: 'url', url: source.value, mediaType: source.mimeType }
  }
  return { type: 'file', mediaType: source.mimeType, data: source.value }
}

/**
 * Route prompt images and videos onto the gateway start body:
 *
 * - image, no role or `start_frame` -> `image` (or the first frame when there is also an end frame)
 * - image `end_frame` -> `frameImages` last frame
 * - image or video `reference` / `character` -> `inputReferences`
 * - video, no role -> `inputReferences`
 */
function mapMediaInputs(
  model: string,
  images: Array<ImagePart<MediaInputMetadata>>,
  videos: Array<VideoPart<MediaInputMetadata>>,
) {
  const starts: Array<ReturnType<typeof toGatewayFile>> = []
  const ends: Array<ReturnType<typeof toGatewayFile>> = []
  const references: Array<ReturnType<typeof toGatewayFile>> = []

  for (const part of images) {
    const role = part.metadata?.role
    switch (role) {
      case undefined:
      case 'start_frame':
        starts.push(toGatewayFile(part.source))
        break
      case 'end_frame':
        ends.push(toGatewayFile(part.source))
        break
      case 'reference':
      case 'character':
        references.push(toGatewayFile(part.source))
        break
      case 'mask':
      case 'control':
        throw new Error(
          `${NAME}: image role '${role}' is not supported for video (model: ${model}). Use 'start_frame', 'end_frame' or 'reference'.`,
        )
    }
  }
  for (const part of videos) {
    const role = part.metadata?.role
    const isReference =
      role === undefined || role === 'reference' || role === 'character'
    if (!isReference) {
      throw new Error(
        `${NAME}: video role '${role}' is not supported (model: ${model}). Video inputs are sent as references.`,
      )
    }
    references.push(toGatewayFile(part.source))
  }

  if (starts.length > 1 || ends.length > 1) {
    throw new Error(
      `${NAME}: send at most one start frame and one end frame (model: ${model}). Mark other images with metadata.role 'reference'.`,
    )
  }

  const [start] = starts
  const [end] = ends
  const inputReferences = references.length > 0 ? references : undefined
  if (!end) return { image: start, inputReferences }
  return {
    frameImages: [
      ...(start ? [{ image: start, frameType: 'first_frame' }] : []),
      { image: end, frameType: 'last_frame' },
    ],
    inputReferences,
  }
}

/** Encode the gateway's opaque `operation` as a URL-safe job id. */
function encodeJobId(operation: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(operation))
  return arrayBufferToBase64(bytes.buffer)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function decodeJobId(jobId: string): unknown {
  try {
    const base64 = jobId.replaceAll('-', '+').replaceAll('_', '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    return JSON.parse(new TextDecoder().decode(base64ToUint8Array(padded)))
  } catch {
    throw new Error(
      `${NAME}: invalid video job id '${jobId}'. Pass the jobId that createVideoJob returned.`,
    )
  }
}

function readVideo(value: unknown) {
  if (!isRecord(value) || typeof value.mediaType !== 'string') return undefined
  const { mediaType } = value
  if (value.type === 'url' && typeof value.url === 'string') {
    return { type: 'url' as const, url: value.url, mediaType }
  }
  if (value.type === 'base64' && typeof value.data === 'string') {
    return { type: 'base64' as const, data: value.data, mediaType }
  }
  if (value.type === 'uploaded') return { type: 'uploaded' as const, mediaType }
  return undefined
}

/** Parse the status response. `video` is the first finished video. */
function readStatus(json: unknown) {
  if (!isRecord(json)) return { status: 'unknown' as const }
  switch (json.status) {
    case 'pending':
      return { status: 'pending' as const }
    case 'completed': {
      const videos = Array.isArray(json.videos) ? json.videos : []
      return { status: 'completed' as const, video: readVideo(videos[0]) }
    }
    case 'error':
      return {
        status: 'error' as const,
        error: typeof json.error === 'string' ? json.error : 'unknown error',
      }
    case 'cancelled':
      return {
        status: 'error' as const,
        error: 'Video generation was cancelled.',
      }
    default:
      return { status: 'unknown' as const }
  }
}

function toCoreStatus(
  status: ReturnType<typeof readStatus>['status'],
): VideoStatusResult['status'] {
  switch (status) {
    case 'completed':
      return 'completed'
    case 'error':
      return 'failed'
    case 'pending':
    case 'unknown':
      return 'processing'
  }
}

/**
 * Vercel AI Gateway video adapter.
 *
 * Starts a job with `POST /v4/ai/video-model/start`, then polls
 * `POST /v4/ai/video-model/status`. The job id carries the gateway's
 * operation, so any server can poll it.
 */
export class VercelGatewayVideoAdapter<
  TModel extends VercelGatewayVideoModel,
> extends BaseVideoAdapter<
  TModel,
  VercelGatewayVideoProviderOptions<TModel>,
  VercelGatewayVideoModelProviderOptionsByName,
  VercelGatewayVideoModelSizeByName,
  VercelGatewayVideoModelInputModalitiesByName,
  VercelGatewayVideoModelDurationByName
> {
  readonly name = NAME

  private readonly post: ReturnType<typeof createGatewayModelCaller>

  constructor(
    { defaultModelOptions, ...config }: VercelGatewayVideoConfig<TModel>,
    model: TModel,
  ) {
    super({ defaultModelOptions }, model)
    this.post = createGatewayModelCaller(config)
  }

  async createVideoJob(
    options: VideoGenerationOptions<
      VercelGatewayVideoProviderOptions<TModel>,
      VercelGatewayVideoModelSizeByName[TModel],
      VercelGatewayVideoModelDurationByName[TModel]
    >,
  ) {
    const { size, duration, modelOptions, logger } = options
    const resolved = resolveMediaPrompt(options.prompt)
    if (resolved.audios.length > 0) {
      throw new Error(
        `${this.name}: audio prompt parts are not supported for video (model: ${this.model}). Pass audio through modelOptions.providerOptions.`,
      )
    }
    const media = mapMediaInputs(this.model, resolved.images, resolved.videos)

    logger.request(
      `activity=video.create provider=${this.name} model=${this.model} size=${size ?? 'default'} duration=${duration ?? 'default'}`,
      { provider: this.name, model: this.model },
    )

    try {
      // JSON.stringify drops the undefined keys.
      const json = await this.post({
        kind: 'video',
        path: 'start',
        model: this.model,
        body: {
          prompt: resolved.text || undefined,
          aspectRatio: size,
          duration,
          resolution: modelOptions?.resolution,
          fps: modelOptions?.fps,
          seed: modelOptions?.seed,
          generateAudio: modelOptions?.generateAudio,
          providerOptions: mergeGatewayProviderOptions(modelOptions),
          ...media,
        },
        abortSignal: options.abortSignal,
      })
      const hasOperation = isRecord(json) && json.operation !== undefined
      if (!hasOperation) {
        throw new Error(`${this.name}: video start response has no operation`)
      }
      return { jobId: encodeJobId(json.operation), model: this.model }
    } catch (error: unknown) {
      logger.errors(`${this.name}.createVideoJob fatal`, {
        error: toRunErrorPayload(error, `${this.name}.createVideoJob failed`),
        source: `${this.name}.createVideoJob`,
      })
      throw error
    }
  }

  override availableDurations() {
    return getVideoDurationOptions(this.model)
  }

  private async fetchStatus(jobId: string, abortSignal?: AbortSignal) {
    const json = await this.post({
      kind: 'video',
      path: 'status',
      model: this.model,
      body: { operation: decodeJobId(jobId) },
      abortSignal,
    })
    return readStatus(json)
  }

  async getVideoStatus(jobId: string, options?: { abortSignal?: AbortSignal }) {
    const result = await this.fetchStatus(jobId, options?.abortSignal)
    return {
      jobId,
      status: toCoreStatus(result.status),
      ...(result.status === 'error' ? { error: result.error } : {}),
    }
  }

  async getVideo(jobId: string, options?: { abortSignal?: AbortSignal }) {
    const result = await this.fetchStatus(jobId, options?.abortSignal)
    if (result.status === 'error') {
      throw new Error(`${this.name}: video job failed: ${result.error}`)
    }
    if (result.status !== 'completed') {
      throw new Error(
        `${this.name}: video job is not finished yet. Poll until the status is completed.`,
      )
    }
    const { video } = result
    if (!video) {
      throw new Error(`${this.name}: video job finished with no video`)
    }
    switch (video.type) {
      case 'url':
        return { jobId, url: video.url }
      case 'base64':
        return { jobId, url: `data:${video.mediaType};base64,${video.data}` }
      case 'uploaded':
        throw new Error(
          `${this.name}: the gateway uploaded the video to your storage, so there is no URL to return.`,
        )
    }
  }
}

/**
 * Create a Vercel AI Gateway video adapter with an explicit API key.
 *
 * @param model Video model id, e.g. `google/veo-3.1-generate-001`.
 * @param apiKey Vercel AI Gateway API key or OIDC token.
 * @param config Optional client config and `defaultModelOptions`.
 *
 * @example
 * ```ts
 * const adapter = createVercelGatewayVideo('google/veo-3.1-generate-001', 'vck_...')
 * ```
 */
export function createVercelGatewayVideo<
  TModel extends VercelGatewayVideoModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<VercelGatewayVideoConfig<TModel>, 'apiKey'>,
) {
  return new VercelGatewayVideoAdapter({ apiKey, ...config }, model)
}

/**
 * Create a Vercel AI Gateway video adapter.
 *
 * Reads `AI_GATEWAY_API_KEY`, then `VERCEL_OIDC_TOKEN`.
 *
 * @param model Video model id, e.g. `google/veo-3.1-generate-001`.
 * @param config Optional client config and `defaultModelOptions`.
 *
 * @example
 * ```ts
 * import { generateVideo } from '@tanstack/ai'
 * import { vercelGatewayVideo } from '@tanstack/ai-vercel-gateway'
 *
 * const { jobId } = await generateVideo({
 *   adapter: vercelGatewayVideo('google/veo-3.1-generate-001'),
 *   prompt: 'A paper boat on a rainy street',
 *   size: '16:9',
 *   duration: 8,
 *   threadId,
 * })
 * ```
 */
export function vercelGatewayVideo<TModel extends VercelGatewayVideoModel>(
  model: TModel,
  config?: Omit<VercelGatewayVideoConfig<TModel>, 'apiKey'>,
) {
  return createVercelGatewayVideo(
    model,
    getVercelGatewayApiKeyFromEnv(),
    config,
  )
}
