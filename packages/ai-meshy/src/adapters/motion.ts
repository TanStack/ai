import { BaseMotion3dAdapter } from '@tanstack/ai/adapters'
import {
  cancelMeshyTask,
  createMeshyClient,
  mapMeshyStatus,
  meshyTaskPath,
} from '../client'
import type { Motion3dGenerationOptions } from '@tanstack/ai'
import type { MeshyAdapterConfig, MeshyClient, MeshyTask } from '../client'

/**
 * The Meshy motion model.
 *
 * - `prime`: text to motion, a higher quality FBX clip. Not in the EU, the
 *   UK, or South Korea.
 * - `swift`: text to motion, faster and cheaper, a BVH clip.
 * - `video`: video to motion. The prompt is the URL or data URI of an MP4,
 *   MOV, or AVI video of 2 to 60 seconds. It gives a GLB clip.
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export type MeshyMotion3dMode = 'prime' | 'swift' | 'video'

interface MeshyMotion3dTask extends MeshyTask {
  output?: {
    motion_url?: string | null
    motion_format?: string | null
  } | null
}

/**
 * Meshy motion adapter. Runs Meshy text to motion or video to motion tasks
 * and returns the motion clip URL. The clip is a raw skeletal animation, not
 * attached to a character.
 *
 * Text to motion needs `duration`: 2 to 10 seconds, in steps of 0.5. Video
 * to motion takes the length of the video, and rejects `duration`.
 *
 * `cancel3dMotionJob` cancels and refunds only a `PENDING` task. A running
 * task cannot be canceled. A finished task is kept, unless it finishes in
 * the short time between the status read and the cancel request.
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export class MeshyMotion3dAdapter<
  TMode extends MeshyMotion3dMode,
> extends BaseMotion3dAdapter<TMode, Record<string, never>> {
  readonly name = 'meshy' as const
  private readonly client: MeshyClient

  constructor(mode: TMode, config?: MeshyAdapterConfig<Record<string, never>>) {
    super(mode, { defaultModelOptions: config?.defaultModelOptions })
    this.client = createMeshyClient(config)
  }

  async create3dMotionJob(
    options: Motion3dGenerationOptions<Record<string, never>>,
  ) {
    const { logger, duration } = options
    const isVideo = this.model === 'video'
    if (isVideo && duration !== undefined) {
      throw new Error(
        'Meshy video to motion takes the length of the video. Remove the duration.',
      )
    }
    if (!isVideo && duration === undefined) {
      throw new Error(
        'Meshy text to motion needs a duration: 2 to 10 seconds, in steps of 0.5.',
      )
    }
    logger.request(
      `activity=generate3dMotion provider=meshy model=${this.model}`,
      { provider: 'meshy', model: this.model },
    )
    try {
      const { id } = await this.client.post<MeshyTask>(
        isVideo ? '/v2/video-to-motion' : '/v2/text-to-motion',
        isVideo
          ? { video_url: options.prompt }
          : { prompt: options.prompt, mode: this.model, duration },
        options.abortSignal,
      )
      return { jobId: id, model: this.model }
    } catch (error) {
      logger.errors('meshy.create3dMotionJob fatal', {
        error,
        source: 'meshy.create3dMotionJob',
      })
      throw error
    }
  }

  private readTask(jobId: string, signal?: AbortSignal) {
    return this.client.get<MeshyMotion3dTask>(meshyTaskPath(jobId), { signal })
  }

  async get3dMotionStatus(
    jobId: string,
    options?: { abortSignal?: AbortSignal },
  ) {
    const task = await this.readTask(jobId, options?.abortSignal)
    return { jobId, ...mapMeshyStatus(task) }
  }

  async get3dMotion(jobId: string, options?: { abortSignal?: AbortSignal }) {
    const task = await this.readTask(jobId, options?.abortSignal)
    if (task.status !== 'SUCCEEDED') {
      const { error } = mapMeshyStatus(task)
      throw new Error(
        error ?? `Meshy task ${jobId} is not finished (status ${task.status})`,
      )
    }
    const output = task.output
    if (!output?.motion_url) {
      throw new Error(`Meshy task ${jobId} succeeded but has no motion_url`)
    }
    const format = output.motion_format ?? 'glb'
    return {
      jobId,
      model: this.model,
      assets: [
        {
          url: output.motion_url,
          format,
          fileName: `meshy-${jobId}.${format}`,
        },
      ],
    }
  }

  /**
   * Cancels the Meshy task with `cancelMeshyTask`: a `PENDING` task is
   * canceled and refunded, and a finished task is kept. A task that finishes
   * between the read and the `DELETE` is still deleted.
   *
   * @throws {Error} When the task is already running.
   * @throws {MeshyApiError} For any other response that is not 2xx.
   */
  async cancel3dMotionJob(
    jobId: string,
    options?: { abortSignal?: AbortSignal },
  ) {
    await cancelMeshyTask(this.client, jobId, options?.abortSignal)
  }
}

/**
 * Creates a Meshy motion adapter for `generate3dMotion()`. Reads
 * `config.apiKey`, or `MESHY_API_KEY` from the environment.
 *
 * @param mode - `'prime'` (FBX clip) or `'swift'` (BVH clip) for text to
 *   motion, or `'video'` (GLB clip) for video to motion.
 * @param config - The API key, base URL, extra headers, and `fetch`.
 *
 * @example
 * ```ts
 * const job = await generate3dMotion({
 *   adapter: meshy3dMotion('prime'),
 *   prompt: 'a person jumps over a fence',
 *   duration: 4,
 *   threadId,
 * })
 *
 * const fromVideo = await generate3dMotion({
 *   adapter: meshy3dMotion('video'),
 *   prompt: 'https://example.com/dance.mp4',
 *   threadId,
 * })
 * ```
 *
 * @experimental Motion generation is an experimental feature and may change.
 */
export function meshy3dMotion<TMode extends MeshyMotion3dMode>(
  mode: TMode,
  config?: MeshyAdapterConfig<Record<string, never>>,
) {
  return new MeshyMotion3dAdapter(mode, config)
}
