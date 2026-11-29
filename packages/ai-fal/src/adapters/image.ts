import { resolveMediaPrompt } from '@tanstack/ai'
import { BaseImageAdapter } from '@tanstack/ai/adapters'
import {
  createAdapterFalClient,
  generateId as utilGenerateId,
} from '../utils/client'
import { buildFalUsage, takeBillableUnits } from '../utils/billing'
import { mapSizeToFalFormat } from '../image/image-provider-options'
import { mapImageInputsToFalFields } from '../image/image-inputs'
import type { OutputType, Result } from '@fal-ai/client'
import type { FalAdapterConfig } from '../utils/client'
import type { FalClient } from '../client/index'
import type {
  GeneratedImage,
  ImageGenerationOptions,
  ImageGenerationResult,
  ResolvedMediaPrompt,
} from '@tanstack/ai'
import type {
  FalImagePromptModalitiesFor,
  FalImageProviderOptions,
  FalModel,
  FalModelImageSize,
  FalModelInput,
} from '../model-meta'

/**
 * fal.ai image generation adapter with full type inference.
 *
 * Uses fal.ai's comprehensive type system to provide autocomplete
 *
 * and type safety for all 600+ supported models.
 *
 * @example
 * ```typescript
 * const adapter = falImage('fal-ai/flux/dev')
 * const result = await adapter.generateImages({
 *   model: 'fal-ai/flux/dev',
 *   prompt: 'a cat',
 *   modelOptions: {
 *     num_inference_steps: 28, // Type-safe! Autocomplete works
 *     guidance_scale: 3.5,
 *   },
 * })
 * ```
 */
export class FalImageAdapter<TModel extends FalModel> extends BaseImageAdapter<
  TModel,
  FalImageProviderOptions<TModel>,
  Record<TModel, FalImageProviderOptions<TModel>>,
  Record<TModel, FalModelImageSize<TModel>>,
  Record<TModel, FalImagePromptModalitiesFor<TModel>>
> {
  override readonly kind = 'image' as const
  readonly name = 'fal' as const
  private readonly client: FalClient
  readonly defaultModelOptions: FalImageProviderOptions<TModel> | undefined
  // Consumes fal storage URLs uploaded via falFiles().
  override readonly supportsFileSources = true

  constructor(
    model: TModel,
    config?: FalAdapterConfig<FalImageProviderOptions<TModel>>,
  ) {
    super(model, {})
    this.client = createAdapterFalClient(config)
    this.defaultModelOptions = config?.defaultModelOptions
  }

  async generateImages(
    options: ImageGenerationOptions<
      FalImageProviderOptions<TModel>,
      FalModelImageSize<TModel>
    >,
  ): Promise<ImageGenerationResult> {
    const { logger } = options

    logger.request(`activity=generateImage provider=fal model=${this.model}`, {
      provider: 'fal',
      model: this.model,
    })

    const resolved = resolveMediaPrompt(options.prompt)

    if (resolved.videos.length > 0) {
      throw new Error(
        `fal.generateImages does not support video prompt parts on model ${this.model}.`,
      )
    }
    if (resolved.audios.length > 0) {
      throw new Error(
        `fal.generateImages does not support audio prompt parts on model ${this.model}.`,
      )
    }

    let requestId: string | undefined
    try {
      const input = this.buildInput(options, resolved)
      // Pass the abortSignal per request, not in the client config, so it
      // cannot cancel other generations.
      const result = await this.client.subscribe(this.model, {
        input,
        ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
        onEnqueue: (id) => {
          requestId = id
        },
      })
      return this.transformResponse(result)
    } catch (error) {
      // The SDK stops waiting on abort but leaves the queued job running.
      // Cancel it so it stops billing.
      if (requestId && options.abortSignal?.aborted) {
        this.client.queue.cancel(this.model, { requestId }).catch(() => {})
      }
      logger.errors('fal.generateImage fatal', {
        error,
        source: 'fal.generateImage',
      })
      throw error
    }
  }

  private buildInput(
    options: ImageGenerationOptions<
      FalImageProviderOptions<TModel>,
      FalModelImageSize<TModel>
    >,
    resolved: ResolvedMediaPrompt,
  ): FalModelInput<TModel> {
    const sizeParams = mapSizeToFalFormat(options.size)
    // Order matters: derived image-input fields first, then modelOptions
    // (so explicit user overrides win for mask_url / control_image_url /
    // reference_image_urls), then the call-controlled size, prompt and
    // count. A call `size` therefore beats an `image_size` default. Set
    // num_images only when the call sets numberOfImages so a default
    // num_images is not replaced with undefined.
    const inputFields = mapImageInputsToFalFields(this.model, resolved.images)
    const input = {
      ...inputFields,
      ...options.modelOptions,
      ...sizeParams,
      // Media-only prompts (e.g. upscalers, background removal) omit the
      // prompt field entirely rather than sending an empty string.
      ...(resolved.text ? { prompt: resolved.text } : {}),
      ...(options.numberOfImages !== undefined
        ? { num_images: options.numberOfImages }
        : {}),
    } as FalModelInput<TModel>
    return input
  }

  protected override generateId(): string {
    return utilGenerateId(this.name)
  }

  private transformResponse(
    response: Result<OutputType<TModel>>,
  ): ImageGenerationResult {
    const images: Array<GeneratedImage> = []
    const data = response.data

    // Handle array of images (most models return { images: [...] })
    if ('images' in data && Array.isArray(data.images)) {
      for (const img of data.images) {
        images.push(this.parseImage(img))
      }
    }
    // Handle single image response (some models return { image: {...} })
    else if ('image' in data && data.image && typeof data.image === 'object') {
      images.push(this.parseImage(data.image))
    }

    if (images.length === 0) {
      throw new Error(
        'Unexpected fal image response shape. Expected images[] or image{}. Got keys: ' +
          Object.keys(data).join(','),
      )
    }

    const usage = buildFalUsage(takeBillableUnits(response.requestId))

    return {
      id: response.requestId || this.generateId(),
      model: this.model,
      images,
      ...(usage ? { usage } : {}),
    }
  }

  private parseImage(img: unknown): GeneratedImage {
    let url: string
    if (typeof img === 'string') {
      url = img
    } else if (
      img &&
      typeof img === 'object' &&
      'url' in img &&
      typeof img.url === 'string'
    ) {
      url = (img as { url: string }).url
    } else {
      throw new Error(
        `Invalid image payload from fal response: expected string or { url: string }, received ${
          img === null ? 'null' : typeof img
        }`,
      )
    }

    if (url.startsWith('data:')) {
      const base64Match = url.match(/^data:image\/[^;]+;base64,(.+)$/)
      if (base64Match && base64Match[1]) {
        return { b64Json: base64Match[1] }
      }
    }
    return { url }
  }
}

export function createFalImage<TModel extends FalModel>(
  model: TModel,
  config?: FalAdapterConfig<FalImageProviderOptions<TModel>>,
): FalImageAdapter<TModel> {
  return new FalImageAdapter(model, config)
}

export function falImage<TModel extends FalModel>(
  model: TModel,
  config?: FalAdapterConfig<FalImageProviderOptions<TModel>>,
): FalImageAdapter<TModel> {
  return createFalImage(model, config)
}
