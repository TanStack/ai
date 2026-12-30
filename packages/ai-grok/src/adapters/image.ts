import {
  isFileSource,
  resolveMediaPrompt,
  unsupportedFileSourceError,
} from '@tanstack/ai'
import { BaseImageAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { buildImagesUsage, createOpenAIClient } from '@tanstack/openai-base'
import { generateId } from '@tanstack/ai-utils'
import { mergeHeaders } from '@tanstack/ai-utils/http'
import { getGrokApiKeyFromEnv, withGrokDefaults } from '../utils/client'
import {
  isGrokImagineImageModel,
  parseGrokImagineSize,
  validateImageSize,
  validateNumberOfImages,
  validatePrompt,
} from '../image/image-provider-options'
import type {
  GeneratedImage,
  ImageGenerationOptions,
  ImageGenerationResult,
  ImagePart,
  MediaInputMetadata,
  ResolvedMediaPrompt,
} from '@tanstack/ai'
import type {
  OpenAIClientLike,
  OpenaiPostImagesGenerationsBody,
} from '@tanstack/openai-base'
import type { GrokImageModel } from '../model-meta'
import type {
  GrokImageModelInputModalitiesByName,
  GrokImageModelProviderOptionsByName,
  GrokImageModelSizeByName,
  GrokImagineImageProviderOptions,
} from '../image/image-provider-options'
import type { GrokClientConfig } from '../utils/client'

/**
 * Configuration for Grok image adapter
 */
export interface GrokImageConfig extends GrokClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: GrokImagineImageProviderOptions
}

/** Maximum source images accepted by xAI's image edit endpoint. */
const MAX_EDIT_IMAGES = 3

/**
 * Maps the generic `size` option onto Imagine API parameters: the
 * "aspectRatio_resolution" template ("16:9_2k") splits into `aspect_ratio`
 * and optional `resolution` request fields.
 */
function imagineSizeParams(size: string | undefined): {
  aspect_ratio?: string
  resolution?: string
} {
  if (!size) return {}
  const parsed = parseGrokImagineSize(size)
  if (!parsed) return {}
  return {
    aspect_ratio: parsed.aspectRatio,
    ...(parsed.resolution !== undefined && { resolution: parsed.resolution }),
  }
}

/**
 * Convert a TanStack ImagePart to the URL string accepted by xAI's edit
 * endpoint: public URLs pass through (fetched by xAI's servers), data
 * sources become base64 data URIs.
 */
function imagePartToUrl(part: ImagePart<MediaInputMetadata>): string {
  if (isFileSource(part.source)) throw unsupportedFileSourceError('grok')
  if (part.source.type === 'url') return part.source.value
  return `data:${part.source.mimeType};base64,${part.source.value}`
}

/** Response shape of xAI's `/v1/images/edits` endpoint. */
interface GrokImageEditResponse {
  data?: Array<{
    url?: string | null
    b64_json?: string | null
    mime_type?: string
  }>
}

/**
 * Grok Image Generation Adapter
 *
 * Tree-shakeable adapter for Grok image generation functionality.
 * Supports the grok-imagine image models. Image prompt parts use xAI's
 * `/v1/images/edits` endpoint (up to 3 source images).
 *
 * Features:
 * - Model-specific type-safe provider options
 * - Size / aspect-ratio validation per model
 * - Number of images validation
 */
export class GrokImageAdapter<
  TModel extends GrokImageModel,
> extends BaseImageAdapter<
  TModel,
  GrokImagineImageProviderOptions,
  GrokImageModelProviderOptionsByName,
  GrokImageModelSizeByName,
  GrokImageModelInputModalitiesByName
> {
  override readonly kind = 'image' as const
  readonly name = 'grok' as const

  protected client: OpenAIClientLike
  private readonly clientConfig: GrokClientConfig

  constructor(
    { defaultModelOptions, ...config }: GrokImageConfig,
    model: TModel,
  ) {
    super(model, { defaultModelOptions })
    this.clientConfig = withGrokDefaults(config)
    this.client = createOpenAIClient(this.clientConfig)
  }

  async generateImages(
    options: ImageGenerationOptions<GrokImagineImageProviderOptions>,
  ): Promise<ImageGenerationResult> {
    const { model, numberOfImages, size, modelOptions } = options

    if (!isGrokImagineImageModel(model)) {
      throw new Error(
        `Unknown image model: ${model}. Supported models: ` +
          `grok-imagine-image, grok-imagine-image-2.0, grok-imagine-image-quality.`,
      )
    }

    const resolved = resolveMediaPrompt(options.prompt)
    const prompt = resolved.text

    if (resolved.videos.length > 0 || resolved.audios.length > 0) {
      throw new Error(
        `grok.generateImages does not support video / audio prompt parts on model ${model}.`,
      )
    }

    if (resolved.images.length > 0) {
      return await this.editImages(options, resolved)
    }

    validatePrompt(prompt)
    validateImageSize(model, size)
    validateNumberOfImages(model, numberOfImages)

    // The generic `size` option carries an "aspectRatio_resolution" template
    // (e.g. '16:9_2k', like Gemini native image models) and maps to the
    // Imagine API's `aspect_ratio` / `resolution` parameters.
    const request: OpenaiPostImagesGenerationsBody & { stream: false } = {
      model,
      prompt,
      n: numberOfImages ?? 1,
      ...imagineSizeParams(size),
      stream: false,
      ...modelOptions,
    }

    try {
      options.logger.request(
        `activity=image provider=${this.name} model=${model} n=${request.n ?? 1} size=${request.size ?? 'default'}`,
        { provider: this.name, model },
      )
      const response = await this.client.images.generate(request, {
        signal: options.abortSignal,
      })

      const images: Array<GeneratedImage> = (response.data ?? []).flatMap(
        (item): Array<GeneratedImage> => {
          const revisedPrompt = item.revised_prompt
          if (item.b64_json) {
            return [
              {
                b64Json: item.b64_json,
                ...(revisedPrompt !== undefined && { revisedPrompt }),
              },
            ]
          }
          if (item.url) {
            return [
              {
                url: item.url,
                ...(revisedPrompt !== undefined && { revisedPrompt }),
              },
            ]
          }
          return []
        },
      )

      const usage = buildImagesUsage(response.usage)

      return {
        id: generateId(this.name),
        model,
        images,
        ...(usage ? { usage } : {}),
      }
    } catch (error: unknown) {
      options.logger.errors(`${this.name}.generateImages fatal`, {
        error: toRunErrorPayload(error, `${this.name}.generateImages failed`),
        source: `${this.name}.generateImages`,
      })
      throw error
    }
  }

  /**
   * Image-conditioned generation via xAI's Imagine API.
   *
   * The `/v1/images/edits` endpoint takes `application/json` (the OpenAI
   * SDK's `images.edit()` sends `multipart/form-data`, which xAI rejects),
   * so this path issues the request directly. One input is sent as
   * `image: { url }`; multiple inputs (up to 3) as `images: [{ url }, ...]`,
   * addressed by xAI in the order they are sent. The prompt text is sent
   * verbatim — no referencing markers are injected.
   */
  private async editImages(
    options: ImageGenerationOptions<GrokImagineImageProviderOptions>,
    resolved: ResolvedMediaPrompt,
  ): Promise<ImageGenerationResult> {
    const { model, numberOfImages, size, modelOptions, logger } = options
    const prompt = resolved.text
    const imageInputs = resolved.images

    const unsupportedRole = imageInputs.find(
      (part) =>
        part.metadata?.role === 'mask' || part.metadata?.role === 'control',
    )
    if (unsupportedRole) {
      throw new Error(
        `grok: the Imagine API has no ${unsupportedRole.metadata?.role} input; ` +
          `only source/reference images are supported.`,
      )
    }
    if (imageInputs.length > MAX_EDIT_IMAGES) {
      throw new Error(
        `grok: model "${model}" accepts at most ${MAX_EDIT_IMAGES} source images; received ${imageInputs.length}.`,
      )
    }

    validatePrompt(prompt)
    validateImageSize(model, size)
    validateNumberOfImages(model, numberOfImages)

    const urls = imageInputs.map((part) => imagePartToUrl(part))
    const request: Record<string, unknown> = {
      model,
      prompt,
      ...(urls.length === 1
        ? { image: { url: urls[0] } }
        : { images: urls.map((url) => ({ url })) }),
      ...(numberOfImages !== undefined && { n: numberOfImages }),
      ...imagineSizeParams(size),
      ...modelOptions,
    }

    try {
      logger.request(
        `activity=image provider=${this.name} model=${model} edit images=${urls.length}`,
        { provider: this.name, model },
      )

      // Honor the configured `fetch` and `defaultHeaders`, like the
      // generation path through the client and the video adapter's direct
      // requests. `defaultHeaders` merges last, as in the SDK, so a `null`
      // value removes a header. The global fetch is bound for workerd.
      const fetchFn =
        this.clientConfig.fetch ?? globalThis.fetch.bind(globalThis)
      const response = await fetchFn(
        `${this.clientConfig.baseURL}/images/edits`,
        {
          method: 'POST',
          headers: mergeHeaders(
            {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${this.clientConfig.apiKey}`,
            },
            this.clientConfig.defaultHeaders,
          ),
          body: JSON.stringify(request),
          signal: options.abortSignal,
        },
      )
      if (!response.ok) {
        const body = await response.text()
        throw new Error(
          `grok: image edit request failed (${response.status} ${response.statusText}): ${body}`,
        )
      }

      const result = (await response.json()) as GrokImageEditResponse
      const images: Array<GeneratedImage> = (result.data ?? []).flatMap(
        (item): Array<GeneratedImage> => {
          if (item.b64_json) return [{ b64Json: item.b64_json }]
          if (item.url) return [{ url: item.url }]
          return []
        },
      )
      if (images.length === 0) {
        throw new Error('grok: image edit response contained no images')
      }

      return {
        id: generateId(this.name),
        model,
        images,
      }
    } catch (error: unknown) {
      logger.errors(`${this.name}.generateImages fatal`, {
        error: toRunErrorPayload(error, `${this.name}.generateImages failed`),
        source: `${this.name}.generateImages`,
      })
      throw error
    }
  }
}

/**
 * Creates a Grok image adapter with explicit API key.
 * Type resolution happens here at the call site.
 *
 * @param model - The model name (e.g., 'grok-imagine-image-2.0')
 * @param apiKey - Your xAI API key
 * @param config - Optional additional configuration
 * @returns Configured Grok image adapter instance with resolved types
 *
 * @example
 * ```typescript
 * const adapter = createGrokImage('grok-imagine-image-2.0', "xai-...");
 *
 * const result = await generateImage({
 *   adapter,
 *   prompt: 'A cute baby sea otter'
 * });
 * ```
 */
export function createGrokImage<TModel extends GrokImageModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<GrokImageConfig, 'apiKey'>,
): GrokImageAdapter<TModel> {
  return new GrokImageAdapter({ apiKey, ...config }, model)
}

/**
 * Creates a Grok image adapter with automatic API key detection from environment variables.
 * Type resolution happens here at the call site.
 *
 * Looks for `XAI_API_KEY` in:
 * - `process.env` (Node.js)
 * - `window.env` (Browser with injected env)
 *
 * @param model - The model name (e.g., 'grok-imagine-image-2.0')
 * @param config - Optional configuration (excluding apiKey which is auto-detected)
 * @returns Configured Grok image adapter instance with resolved types
 * @throws Error if XAI_API_KEY is not found in environment
 *
 * @example
 * ```typescript
 * // Automatically uses XAI_API_KEY from environment
 * const adapter = grokImage('grok-imagine-image-2.0');
 *
 * const result = await generateImage({
 *   adapter,
 *   prompt: 'A beautiful sunset over mountains'
 * });
 * ```
 */
export function grokImage<TModel extends GrokImageModel>(
  model: TModel,
  config?: Omit<GrokImageConfig, 'apiKey'>,
): GrokImageAdapter<TModel> {
  const apiKey = getGrokApiKeyFromEnv()
  return createGrokImage(model, apiKey, config)
}
