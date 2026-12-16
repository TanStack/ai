import { isFileSource, unsupportedFileSourceError } from '@tanstack/ai'
import { BaseImageAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import {
  buildChatCompletionsUsage,
  createOpenAIClient,
} from '@tanstack/openai-base'
import {
  NEON_ROUTES,
  getNeonTokenFromEnv,
  resolveNeonHost,
} from '../utils/client'
import type {
  GeneratedImage,
  ImageGenerationOptions,
  ImageGenerationResult,
  MediaPrompt,
} from '@tanstack/ai'
import type { OpenAIClientLike } from '@tanstack/openai-base'
import type { ChatCompletionContentPart } from 'openai/resources/chat/completions'
import type { NeonImageModel } from '../model-meta'
import type { NeonClientConfig } from '../utils/client'

export type NeonImageConfig = NeonClientConfig

function imagePrompt(prompt: MediaPrompt) {
  if (typeof prompt === 'string') return prompt
  return prompt.map((part): ChatCompletionContentPart => {
    if (part.type === 'text') return { type: 'text', text: part.content }
    if (part.type !== 'image')
      throw new Error('Neon image prompts accept only text and images.')
    const { source } = part
    if (isFileSource(source)) throw unsupportedFileSourceError('neon')
    const url =
      source.type === 'url'
        ? source.value
        : `data:${source.mimeType};base64,${source.value}`
    return { type: 'image_url', image_url: { url } }
  })
}

// Neon returns an array of parts where the OpenAI client expects a string.
function readImages(content: unknown) {
  const images: Array<GeneratedImage> = []
  let text = ''
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part?.thought) continue
      if (part?.type === 'text' && typeof part.text === 'string')
        text += part.text
      if (part?.type !== 'image_url') continue
      const url = part.image_url?.url
      if (typeof url !== 'string') continue
      const match = /^data:(image\/[\w.+-]+);base64,(.+)$/.exec(url)
      if (match?.[2]) images.push({ contentType: match[1], b64Json: match[2] })
    }
  }
  if (!images.length) throw new Error('Neon returned no image for this prompt.')
  return { images, ...(text && { text }) }
}

/** Gemini image output on Neon's Chat Completions route. */
export class NeonImageAdapter<
  TModel extends NeonImageModel,
> extends BaseImageAdapter<
  TModel,
  Record<string, never>,
  Record<NeonImageModel, Record<string, never>>,
  Record<NeonImageModel, never>,
  Record<NeonImageModel, readonly ['image']>
> {
  readonly name = 'neon' as const
  private readonly client: OpenAIClientLike

  constructor(config: NeonImageConfig, model: TModel) {
    super(model)
    // The text route's fetch normalizer would discard the image_url parts.
    this.client = createOpenAIClient({
      ...config,
      baseURL: resolveNeonHost(config.baseURL) + NEON_ROUTES.chat,
    })
  }

  async generateImages(
    options: ImageGenerationOptions,
  ): Promise<ImageGenerationResult> {
    const { model, prompt, numberOfImages, size, abortSignal, logger } = options
    if (
      size !== undefined ||
      (numberOfImages !== undefined && numberOfImages !== 1)
    ) {
      throw new Error(
        'Neon Chat Completions supports one 1K image per request. Omit size and numberOfImages.',
      )
    }
    try {
      const content = imagePrompt(prompt)
      logger.request(`activity=generateImage provider=neon model=${model}`, {
        provider: this.name,
        model,
      })
      const response = await this.client.chat.completions.create(
        { model, messages: [{ role: 'user', content }] },
        { signal: abortSignal },
      )
      const reported = response.usage as
        | (NonNullable<typeof response.usage> & {
            reasoning_tokens?: number
          })
        | undefined
      const usage = buildChatCompletionsUsage(
        reported && typeof reported.reasoning_tokens === 'number'
          ? {
              ...reported,
              completion_tokens_details: {
                ...reported.completion_tokens_details,
                reasoning_tokens:
                  reported.completion_tokens_details?.reasoning_tokens ??
                  reported.reasoning_tokens,
              },
            }
          : reported,
      )
      try {
        return {
          id: response.id || this.generateId(),
          model,
          ...readImages(response.choices[0]?.message.content),
          usage,
        }
      } catch (error) {
        if (usage) Object.assign(error as object, { usage })
        throw error
      }
    } catch (error) {
      logger.errors('neon.generateImages fatal', {
        error: toRunErrorPayload(error, 'neon.generateImages failed'),
        source: 'neon.generateImages',
      })
      throw error
    }
  }
}

export function createNeonImage<TModel extends NeonImageModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<NeonImageConfig, 'apiKey'>,
) {
  return new NeonImageAdapter({ ...config, apiKey }, model)
}

export function neonImage<TModel extends NeonImageModel>(
  model: TModel,
  config?: Omit<NeonImageConfig, 'apiKey'>,
) {
  return createNeonImage(model, getNeonTokenFromEnv(), config)
}
