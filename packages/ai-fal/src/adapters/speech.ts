import { BaseTTSAdapter } from '@tanstack/ai/adapters'
import {
  arrayBufferToBase64,
  createAdapterFalClient,
  extractUrlExtension,
  generateId as utilGenerateId,
} from '../utils/client'
import { buildFalUsage, takeBillableUnits } from '../utils/billing'
import type { Result } from '@fal-ai/client'
import type { TTSOptions, TTSResult } from '@tanstack/ai'
import type { FalAdapterConfig } from '../utils/client'
import type { FalClient } from '../client/index'
import type { FalModel, FalModelInput, FalModelOutput } from '../model-meta'

/**
 * Provider options for TTS, excluding fields TanStack AI handles.
 */
export type FalSpeechProviderOptions<TModel extends string> = Omit<
  FalModelInput<TModel>,
  'prompt' | 'text'
>

/**
 * fal.ai text-to-speech adapter.
 *
 * Supports fal.ai TTS models like kokoro, elevenlabs, etc.
 *
 * @example
 * ```typescript
 * const adapter = falSpeech('fal-ai/kokoro/american-english')
 * const result = await generateSpeech({
 *   adapter,
 *   text: 'Hello, world!',
 *   voice: 'af_heart',
 * })
 * ```
 */
export class FalSpeechAdapter<TModel extends FalModel> extends BaseTTSAdapter<
  TModel,
  FalSpeechProviderOptions<TModel>
> {
  readonly name = 'fal' as const
  private readonly client: FalClient
  private readonly configuredFetch: typeof fetch | undefined

  constructor(
    model: TModel,
    config?: FalAdapterConfig<FalSpeechProviderOptions<TModel>>,
  ) {
    super(model, { defaultModelOptions: config?.defaultModelOptions })
    this.client = createAdapterFalClient(config)
    this.configuredFetch = config?.fetch
  }

  async generateSpeech(
    options: TTSOptions<FalSpeechProviderOptions<TModel>>,
  ): Promise<TTSResult> {
    const { logger } = options
    logger.request(`activity=generateSpeech provider=fal model=${this.model}`, {
      provider: 'fal',
      model: this.model,
    })
    let requestId: string | undefined
    try {
      const input = this.buildInput(options)
      // Pass the abortSignal per request, not in the client config.
      const result = await this.client.subscribe(this.model, {
        input,
        ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
        onEnqueue: (id) => {
          requestId = id
        },
      })
      return await this.transformResponse(result, options.abortSignal)
    } catch (error) {
      // The SDK stops waiting on abort but leaves the queued job running.
      // Cancel it so it stops billing.
      if (requestId && options.abortSignal?.aborted) {
        this.client.queue.cancel(this.model, { requestId }).catch(() => {})
      }
      logger.errors('fal.generateSpeech fatal', {
        error,
        source: 'fal.generateSpeech',
      })
      throw error
    }
  }

  private buildInput(
    options: TTSOptions<FalSpeechProviderOptions<TModel>>,
  ): FalModelInput<TModel> {
    const input = {
      ...options.modelOptions,
      // Map text to both prompt and text fields (different models use different fields)
      prompt: options.text,
      text: options.text,
      ...(options.voice ? { voice: options.voice } : {}),
      ...(options.speed ? { speed: options.speed } : {}),
    } as FalModelInput<TModel>
    return input
  }

  protected override generateId(): string {
    return utilGenerateId(this.name)
  }

  private async transformResponse(
    response: Result<FalModelOutput<TModel>>,
    abortSignal: AbortSignal | undefined,
  ): Promise<TTSResult> {
    const data = response.data as Record<string, unknown>

    // fal returns { audio: { url, content_type } } or { audio_url: string }
    let audioUrl: string | undefined
    let contentType: string | undefined

    if (
      data['audio'] &&
      typeof data['audio'] === 'object' &&
      'url' in data['audio']
    ) {
      const audioObj = data['audio'] as { url: string; content_type?: string }
      audioUrl = audioObj.url
      contentType = audioObj.content_type
    } else if (typeof data.audio_url === 'string') {
      audioUrl = data.audio_url
    }

    if (!audioUrl) {
      throw new Error('Audio URL not found in fal TTS response')
    }

    // Fetch the audio and convert to base64 to match TTSResult contract.
    // Using a chunked helper here — spreading Uint8Array into btoa exceeds
    // V8's argument limit (~65k) for any realistic TTS clip.
    // Download through the configured fetch, like every other fal request:
    // a proxy/instrumentation/test fetch must not be bypassed for the audio.
    const fetchImpl =
      this.configuredFetch ?? globalThis.fetch.bind(globalThis)
    const audioResponse = await fetchImpl(
      audioUrl,
      abortSignal ? { signal: abortSignal } : undefined,
    )
    if (!audioResponse.ok) {
      throw new Error(
        `Failed to fetch audio from ${audioUrl}: ${audioResponse.status} ${audioResponse.statusText}`,
      )
    }
    const arrayBuffer = await audioResponse.arrayBuffer()
    const base64 = arrayBufferToBase64(arrayBuffer)

    // Strip parameters like `; charset=...` from contentType, and only use
    // the URL extension as a fallback when it looks like a real extension.
    const contentTypeMime = contentType?.split(';')[0]?.trim()
    const safeUrlExtension = extractUrlExtension(audioUrl)
    // Prefer URL-derived extension when available (more canonical for file
    // consumers), otherwise derive from the content-type mime subtype, then
    // fall back to `wav`. Normalize `mpeg` → `mp3` so the format field is a
    // usable file extension rather than the IANA subtype.
    const rawFormat =
      safeUrlExtension || contentTypeMime?.split('/')[1] || 'wav'
    const format = rawFormat === 'mpeg' ? 'mp3' : rawFormat

    const usage = buildFalUsage(takeBillableUnits(response.requestId))

    return {
      id: response.requestId || this.generateId(),
      model: this.model,
      audio: base64,
      format,
      contentType: contentTypeMime || `audio/${format}`,
      ...(usage ? { usage } : {}),
    }
  }
}

export function falSpeech<TModel extends FalModel>(
  model: TModel,
  config?: FalAdapterConfig<FalSpeechProviderOptions<TModel>>,
): FalSpeechAdapter<TModel> {
  return new FalSpeechAdapter(model, config)
}
