import { BaseTTSAdapter } from '@tanstack/ai/adapters'
import {
  createGeminiClient,
  generateId,
  getGeminiApiKeyFromEnv,
} from '../utils'
import {
  GEMINI_SINGLE_VOICE_TTS_MODELS,
  GEMINI_TTS_VOICES,
} from '../model-meta'
import { buildGeminiUsage } from '../usage'
import type { GEMINI_TTS_MODELS, GeminiTTSVoice } from '../model-meta'
import type { TTSCapabilities, TTSOptions, TTSResult } from '@tanstack/ai'
import type { SpeechConfig } from '@google/genai'
import type { GeminiClient } from '../client/index'
import type { GeminiClientConfig } from '../utils/client'

/**
 * Configuration for a single speaker in a multi-speaker dialogue.
 * Supported by Gemini 3.1 Flash TTS Preview and the 2.5 TTS models.
 */
export interface GeminiSpeakerVoiceConfig {
  /** A name used in the prompt to refer to this speaker */
  speaker: string
  /** Voice configuration for this speaker */
  voiceConfig: {
    prebuiltVoiceConfig: {
      voiceName: GeminiTTSVoice
    }
  }
}

/**
 * Provider-specific options for Gemini TTS
 *
 * @experimental Gemini TTS is an experimental feature.
 * @see https://ai.google.dev/gemini-api/docs/speech-generation
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-tts-preview
 */
export interface GeminiTTSProviderOptions {
  /**
   * Voice configuration for single-speaker TTS.
   * Choose from 30 available voices with different characteristics.
   *
   * Use `multiSpeakerVoiceConfig` instead for dialogues.
   */
  voiceConfig?: {
    prebuiltVoiceConfig?: {
      /**
       * The voice name to use for speech synthesis.
       * @see https://ai.google.dev/gemini-api/docs/speech-generation#voices
       */
      voiceName?: GeminiTTSVoice
    }
  }

  /**
   * Multi-speaker voice configuration (up to 2 speakers).
   * Supported by Gemini 3.1 Flash TTS Preview and the 2.5 TTS models.
   *
   * Each speaker's lines in the prompt are prefixed with the name defined
   * here, e.g.:
   *
   * ```text
   * Joe: Hey, how's it going?
   * Jane: Not bad, you?
   * ```
   */
  multiSpeakerVoiceConfig?: {
    speakerVoiceConfigs: Array<GeminiSpeakerVoiceConfig>
  }

  /**
   * System instruction for controlling speech style.
   * Use natural language to describe the desired speaking style,
   * pace, tone, accent, or other characteristics.
   *
   * With Gemini 3.1 Flash TTS, you can also use inline audio tags like
   * `[whispering]`, `[laughs]`, `[excited]` directly in the input text
   * to control delivery.
   *
   * The Gemini 3.8 TTS models reject it. Use `speechMetadata.style`.
   *
   * @example "Speak slowly and calmly, as if telling a bedtime story"
   * @example "Use an upbeat, enthusiastic tone with moderate pace"
   * @example "Speak with a British accent"
   */
  systemInstruction?: string

  /**
   * `style` tells the model how to say the whole text, in plain words.
   * The adapter sends a non-empty `style` for every model. Google documents
   * it only for the Gemini 3.8 TTS models. On Vertex AI and Gemini
   * Enterprise the adapter rejects it for now.
   *
   * @example { style: 'whispered, nervous' }
   * @see https://ai.google.dev/gemini-api/docs/speech-generation
   */
  speechMetadata?: {
    style?: string
  }

  /**
   * Language code hint for the speech synthesis.
   * Gemini 3.1 Flash TTS supports 70+ languages with auto-detection;
   * the 2.5 TTS models support 24 languages.
   *
   * @example "en-US" for American English
   * @example "es-ES" for Spanish (Spain)
   * @example "ja-JP" for Japanese
   */
  languageCode?: string
}

/**
 * Configuration for Gemini TTS adapter
 *
 * @experimental Gemini TTS is an experimental feature.
 */
export interface GeminiTTSConfig extends GeminiClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: GeminiTTSProviderOptions
}

/** Model type for Gemini TTS */
export type GeminiTTSModel = (typeof GEMINI_TTS_MODELS)[number]

/**
 * `modelOptions` for one model. The single-voice models have no
 * `systemInstruction` and no `multiSpeakerVoiceConfig`.
 */
export type GeminiTTSModelOptions<TModel extends string> =
  TModel extends (typeof GEMINI_SINGLE_VOICE_TTS_MODELS)[number]
    ? Omit<
        GeminiTTSProviderOptions,
        'systemInstruction' | 'multiSpeakerVoiceConfig'
      >
    : GeminiTTSProviderOptions

/**
 * Gemini Text-to-Speech Adapter
 *
 * Tree-shakeable adapter for Gemini TTS functionality.
 *
 * **IMPORTANT**: Gemini TTS uses the Live API (WebSocket-based) which requires
 * different handling than traditional REST APIs. This adapter provides a
 * simplified interface but may have limitations.
 *
 * @experimental Gemini TTS is an experimental feature and may change.
 *
 * Models:
 * - gemini-2.5-flash-preview-tts
 */
export class GeminiTTSAdapter<
  TModel extends GeminiTTSModel,
> extends BaseTTSAdapter<TModel, GeminiTTSModelOptions<TModel>> {
  readonly name = 'gemini' as const

  /**
   * Gemini multi-speaker TTS tops out at 2 voices, and reports no timings.
   * The Gemini 3.8 TTS models take one voice in this adapter.
   */
  override readonly capabilities: TTSCapabilities

  private readonly client: GeminiClient

  constructor(
    { defaultModelOptions, ...config }: GeminiTTSConfig,
    model: TModel,
  ) {
    super(model, { ...config, defaultModelOptions })
    this.capabilities = SINGLE_VOICE_MODELS.has(model) ? {} : { maxSpeakers: 2 }
    this.client = createGeminiClient(config)
  }

  /**
   * Generate speech from text using Gemini's TTS model.
   *
   * @experimental This implementation is experimental and may change.
   * @see https://ai.google.dev/gemini-api/docs/speech-generation
   */
  async generateSpeech(
    options: TTSOptions<GeminiTTSProviderOptions>,
  ): Promise<TTSResult> {
    const { model, modelOptions, voice, logger, turns } = options

    logger.request(`activity=generateSpeech provider=gemini model=${model}`, {
      provider: 'gemini',
      model,
    })

    const style = modelOptions?.speechMetadata?.style
    if (SINGLE_VOICE_MODELS.has(model)) {
      if (modelOptions?.multiSpeakerVoiceConfig) {
        throw new Error(
          `Gemini TTS model "${model}" does not support multiSpeakerVoiceConfig in this adapter yet. Use one voice, or use gemini-3.1-flash-tts-preview for a dialogue.`,
        )
      }
      if (modelOptions?.systemInstruction) {
        throw new Error(
          `Gemini TTS model "${model}" does not support systemInstruction. ${
            this.client.vertexai
              ? 'Vertex AI and Gemini Enterprise have no speech style option for this model yet.'
              : 'Put the delivery style in modelOptions.speechMetadata.style.'
          }`,
        )
      }
    }
    // The SDK client of Vertex AI and Gemini Enterprise drops `speechMetadata`.
    if (style && this.client.vertexai) {
      throw new Error(
        'speechMetadata.style is not supported on Vertex AI or Gemini Enterprise yet. Use the Gemini API with an API key for a speech style.',
      )
    }

    const speechConfig: SpeechConfig = {}
    // Gemini has no turn structure on the wire: speakers are named in the
    // prompt and mapped to voices in the config. `turns` carries voice names,
    // so the voice name doubles as the speaker label.
    const text = turns
      ? turns.map((turn) => `${turn.voice}: ${turn.text}`).join('\n')
      : options.text

    if (turns) {
      const voiceNames = [...new Set(turns.map((turn) => turn.voice))].map(
        toGeminiVoice,
      )
      speechConfig.multiSpeakerVoiceConfig = {
        speakerVoiceConfigs: voiceNames.map((voiceName) => ({
          speaker: voiceName,
          voiceConfig: { prebuiltVoiceConfig: { voiceName } },
        })),
      }
    } else if (modelOptions?.multiSpeakerVoiceConfig) {
      // 3.8 models read the speaker from each part, not from labels in the
      // text, so one text part cannot carry a dialogue.
      if (!legacy) {
        throw new Error(
          `Gemini TTS model ${model} does not read speaker labels from the text. Pass \`turns\` for multi-speaker speech.`,
        )
      }
      // Validate multi-speaker config: 1 or 2 speakers allowed.
      const speakerConfigs =
        modelOptions.multiSpeakerVoiceConfig.speakerVoiceConfigs
      if (
        !Array.isArray(speakerConfigs) ||
        speakerConfigs.length < 1 ||
        speakerConfigs.length > 2
      ) {
        throw new Error(
          `Gemini TTS multiSpeakerVoiceConfig.speakerVoiceConfigs must contain 1 or 2 speakers; received ${Array.isArray(speakerConfigs) ? speakerConfigs.length : 'non-array'}.`,
        )
      }
      speechConfig.multiSpeakerVoiceConfig =
        modelOptions.multiSpeakerVoiceConfig
    } else {
      // Honor the standard TTSOptions.voice (used by every other TTS adapter)
      // as a fallback for the prebuilt voice name. If an explicit
      // modelOptions.voiceConfig is supplied its values win — but we still
      // fall back to `voice` / 'Kore' if the supplied voiceConfig is missing
      // prebuiltVoiceConfig.voiceName.
      const defaultVoiceName =
        voice !== undefined ? toGeminiVoice(voice) : 'Kore'
      const supplied = modelOptions?.voiceConfig
      const resolvedVoiceName =
        supplied?.prebuiltVoiceConfig?.voiceName ?? defaultVoiceName
      speechConfig.voiceConfig = {
        prebuiltVoiceConfig: { voiceName: resolvedVoiceName },
      }
    }

    if (modelOptions?.languageCode) {
      speechConfig.languageCode = modelOptions.languageCode
    }

    try {
      const response = await this.client.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [{ text, ...(style && { speechMetadata: { style } }) }],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig,
          ...(options.abortSignal && { abortSignal: options.abortSignal }),
          // systemInstruction belongs inside `config` per the @google/genai
          // contract — matches sibling Gemini adapters (summarize, text).
          ...(modelOptions?.systemInstruction && {
            systemInstruction: modelOptions.systemInstruction,
          }),
        },
      })

      // Surface token usage (with per-modality breakdown) when Gemini reports
      // it. Spread conditionally for exactOptionalPropertyTypes. The no-audio
      // errors carry it too, because the provider already billed the tokens.
      const usageField = response.usageMetadata
        ? { usage: buildGeminiUsage(response.usageMetadata) }
        : {}

      // Extract audio data from response
      const candidate = response.candidates?.[0]
      const parts = candidate?.content?.parts

      if (!parts || parts.length === 0) {
        throw Object.assign(
          new Error('No audio output received from Gemini TTS'),
          usageField,
        )
      }

      // Look for inline data (audio)
      const audioPart = parts.find((part: any) =>
        part.inlineData?.mimeType?.startsWith('audio/'),
      )

      if (!audioPart || !audioPart.inlineData || !audioPart.inlineData.data) {
        throw Object.assign(
          new Error('No audio data in Gemini TTS response'),
          usageField,
        )
      }

      const audioBase64 = audioPart.inlineData.data
      // mime is guaranteed by the `startsWith('audio/')` find predicate above.
      const mimeType = audioPart.inlineData.mimeType as string

      // Gemini TTS models return raw 16-bit LE PCM with a mime type like
      // `audio/L16;codec=pcm;rate=24000`. That isn't playable in an <audio>
      // element and the bare string isn't a usable file extension, so we
      // prepend a RIFF/WAV header here and normalize the result to audio/wav.
      const pcm = parsePcmMimeType(mimeType)
      if (pcm) {
        const wavBase64 = wrapPcmBase64AsWav(
          audioBase64,
          pcm.sampleRate,
          pcm.channels,
          pcm.bitsPerSample,
        )
        return {
          id: generateId(this.name),
          model,
          audio: wavBase64,
          format: 'wav',
          contentType: 'audio/wav',
          ...usageField,
        }
      }

      // Strip any mime parameters (e.g. `audio/ogg;codec=opus`) before pulling
      // the subtype out as the file format. `String.split` always returns at
      // least one element, so [0] is defined.
      const format = (mimeType.split(';')[0] ?? '').split('/')[1] || 'wav'

      return {
        id: generateId(this.name),
        model,
        audio: audioBase64,
        format,
        contentType: mimeType,
        ...usageField,
      }
    } catch (error) {
      logger.errors('gemini.generateSpeech fatal', {
        error,
        source: 'gemini.generateSpeech',
      })
      throw error
    }
  }
}

const SINGLE_VOICE_MODELS: ReadonlySet<string> = new Set(
  GEMINI_SINGLE_VOICE_TTS_MODELS,
)

/** Narrow a caller-supplied voice string to a known Gemini voice, or throw. */
function toGeminiVoice(voice: string): GeminiTTSVoice {
  const match = GEMINI_TTS_VOICES.find((known) => known === voice)
  if (!match) {
    throw new Error(
      `Invalid Gemini TTS voice "${voice}". Valid voices are: ${GEMINI_TTS_VOICES.join(', ')}.`,
    )
  }
  return match
}

function parsePcmMimeType(
  mimeType: string,
): { sampleRate: number; channels: number; bitsPerSample: number } | undefined {
  const normalized = mimeType.toLowerCase()
  const subtype = (normalized.split(';')[0] ?? '').split('/')[1] ?? ''
  // Exclude containerized wav (e.g. `audio/wav;codec=pcm`) — those already
  // carry a RIFF header and must not be re-wrapped.
  if (subtype.includes('wav')) return undefined

  // Accept the variants Gemini and other providers actually emit:
  //   - audio/L16;codec=pcm;rate=24000 (IANA PCM with bit depth in the type)
  //   - audio/L24 and friends
  //   - audio/pcm and audio/x-pcm
  //   - anything else that explicitly tags codec=pcm and isn't wav-containered
  const bitDepthMatch = /^audio\/l(\d+)/.exec(normalized)
  const isPcm =
    bitDepthMatch !== null ||
    normalized.startsWith('audio/pcm') ||
    normalized.startsWith('audio/x-pcm') ||
    normalized.includes('codec=pcm')
  if (!isPcm) return undefined

  const rateMatch = /rate=(\d+)/.exec(normalized)
  const channelsMatch = /channels=(\d+)/.exec(normalized)
  // Default to 16-bit when the mime type doesn't specify — matches Gemini's
  // audio/L16;codec=pcm;rate=24000 response.
  const bitsPerSample = bitDepthMatch ? Number(bitDepthMatch[1]) : 16
  return {
    sampleRate: rateMatch ? Number(rateMatch[1]) : 24000,
    channels: channelsMatch ? Number(channelsMatch[1]) : 1,
    bitsPerSample,
  }
}

function wrapPcmBase64AsWav(
  pcmBase64: string,
  sampleRate: number,
  channels = 1,
  bitsPerSample = 16,
): string {
  // The WAV writer below emits a 16-bit PCM fmt chunk. If the source claims a
  // different bit depth we'd be lying about the payload, so bail out loudly
  // rather than producing a corrupt file.
  if (bitsPerSample !== 16) {
    throw new Error(
      `Unsupported PCM bit depth ${bitsPerSample}: only 16-bit PCM can be wrapped as WAV.`,
    )
  }

  const pcmBytes =
    typeof Buffer !== 'undefined'
      ? new Uint8Array(Buffer.from(pcmBase64, 'base64'))
      : decodeBase64(pcmBase64)

  const byteRate = (sampleRate * channels * bitsPerSample) / 8
  const blockAlign = (channels * bitsPerSample) / 8
  const dataSize = pcmBytes.byteLength
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)
  new Uint8Array(buffer, 44).set(pcmBytes)

  if (typeof Buffer !== 'undefined') {
    return Buffer.from(buffer).toString('base64')
  }
  let binary = ''
  const bytes = new Uint8Array(buffer)
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i))
  }
}

/**
 * Creates a Gemini TTS adapter with explicit API key.
 * Type resolution happens here at the call site.
 *
 * @experimental Gemini TTS is an experimental feature and may change.
 *
 * @param model - The model name (e.g., 'gemini-2.5-flash-preview-tts')
 * @param apiKey - Your Google API key
 * @param config - Optional additional configuration
 * @returns Configured Gemini TTS adapter instance with resolved types
 *
 * @example
 * ```typescript
 * const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', "your-api-key");
 *
 * const result = await generateSpeech({
 *   adapter,
 *   text: 'Hello, world!'
 * });
 * ```
 */
export function createGeminiSpeech<TModel extends GeminiTTSModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<GeminiTTSConfig, 'apiKey'>,
): GeminiTTSAdapter<TModel> {
  // Put apiKey LAST so caller-supplied config can't silently override the
  // explicit argument.
  return new GeminiTTSAdapter({ ...config, apiKey }, model)
}

/**
 * Creates a Gemini speech adapter with automatic API key detection from environment variables.
 * Type resolution happens here at the call site.
 *
 * @experimental Gemini TTS is an experimental feature and may change.
 *
 * Looks for `GOOGLE_API_KEY` or `GEMINI_API_KEY` in:
 * - `process.env` (Node.js)
 * - `window.env` (Browser with injected env)
 *
 * @param model - The model name (e.g., 'gemini-2.5-flash-preview-tts')
 * @param config - Optional configuration (excluding apiKey which is auto-detected)
 * @returns Configured Gemini speech adapter instance with resolved types
 * @throws Error if GOOGLE_API_KEY or GEMINI_API_KEY is not found in environment
 *
 * @example
 * ```typescript
 * // Automatically uses GOOGLE_API_KEY from environment
 * const adapter = geminiSpeech('gemini-2.5-flash-preview-tts');
 *
 * const result = await generateSpeech({
 *   adapter,
 *   text: 'Welcome to TanStack AI!'
 * });
 * ```
 */
export function geminiSpeech<TModel extends GeminiTTSModel>(
  model: TModel,
  config?: Omit<GeminiTTSConfig, 'apiKey'>,
): GeminiTTSAdapter<TModel> {
  const apiKey = getGeminiApiKeyFromEnv()
  return createGeminiSpeech(model, apiKey, config)
}
