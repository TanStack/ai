import { detectImageMimeType, resolveMediaPrompt } from '@tanstack/ai'
import { BaseImageAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { buildImagesUsage, createOpenAIClient } from '@tanstack/openai-base'
import type {
  GeneratedImage,
  ImageGenerationOptions,
  ImageGenerationResult,
} from '@tanstack/ai'
import type { OpenAIClientLike } from '@tanstack/openai-base'
import type { ClientOptions } from 'openai'

const OUTPUT_FORMAT_CONTENT_TYPE: Record<string, string> = {
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
}

/** Configuration for a text-to-image model on an OpenAI-compatible server. */
export interface OpenAICompatibleImageConfig extends Omit<
  ClientOptions,
  'apiKey' | 'baseURL'
> {
  name?: string
  baseURL: string
  apiKey: NonNullable<ClientOptions['apiKey']>
  defaultModelOptions?: Record<string, unknown>
}

export class OpenAICompatibleImageAdapter<
  TModel extends string,
> extends BaseImageAdapter<
  TModel,
  Record<string, unknown>,
  Record<TModel, Record<string, unknown>>,
  Record<TModel, string>,
  Record<TModel, readonly []>
> {
  readonly name: string
  protected client: OpenAIClientLike

  constructor(model: TModel, config: OpenAICompatibleImageConfig) {
    const {
      name = 'openai-compatible',
      defaultModelOptions,
      ...clientOptions
    } = config
    super(model, { defaultModelOptions })
    this.name = name
    this.client = createOpenAIClient(clientOptions)
  }

  async generateImages(
    options: ImageGenerationOptions<Record<string, unknown>>,
  ): Promise<ImageGenerationResult> {
    const { model, numberOfImages, size, logger } = options
    const resolved = resolveMediaPrompt(options.prompt)
    if (
      resolved.images.length > 0 ||
      resolved.audios.length > 0 ||
      resolved.videos.length > 0 ||
      resolved.models3d.length > 0
    ) {
      throw new Error(
        `${this.name}.generateImages does not support image, audio, video, or 3D model prompt parts; use a text-only prompt (model: ${model}).`,
      )
    }
    const prompt = resolved.text
    if (prompt.length === 0) throw new Error('Prompt cannot be empty.')

    // generateImages returns a complete result, never a provider event stream.
    const { stream: _stream, ...modelOptions } = options.modelOptions ?? {}
    try {
      logger.request(`activity=image provider=${this.name} model=${model}`, {
        provider: this.name,
        model,
      })
      const response = await this.client.images.generate(
        {
          ...modelOptions,
          model,
          prompt,
          ...(numberOfImages !== undefined ? { n: numberOfImages } : {}),
          ...(size !== undefined ? { size } : {}),
        },
        { signal: options.abortSignal },
      )
      const images = (response.data ?? []).flatMap(
        (item): Array<GeneratedImage> => {
          const revisedPrompt =
            item.revised_prompt !== undefined
              ? { revisedPrompt: item.revised_prompt }
              : {}
          if (item.b64_json) {
            const contentType = response.output_format
              ? (OUTPUT_FORMAT_CONTENT_TYPE[
                  response.output_format.toLowerCase()
                ] ?? detectImageMimeType(item.b64_json))
              : detectImageMimeType(item.b64_json)
            return [
              {
                b64Json: item.b64_json,
                ...revisedPrompt,
                ...(contentType ? { contentType } : {}),
              },
            ]
          }
          if (item.url) return [{ url: item.url, ...revisedPrompt }]
          return []
        },
      )
      const usage = buildImagesUsage(response.usage)
      if (images.length === 0) {
        throw Object.assign(
          new Error(`${this.name}: image response contained no images`),
          { usage },
        )
      }
      return {
        id: this.generateId(),
        model,
        images,
        ...(usage ? { usage } : {}),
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

/** Create a text-to-image adapter for any OpenAI-compatible model ID. */
export function openaiCompatibleImage<const TModel extends string>(
  model: TModel,
  config: OpenAICompatibleImageConfig,
): OpenAICompatibleImageAdapter<TModel> {
  return new OpenAICompatibleImageAdapter(model, config)
}
