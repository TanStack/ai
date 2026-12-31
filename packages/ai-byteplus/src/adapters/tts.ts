import { BaseTTSAdapter } from '@tanstack/ai/adapters'
import { generateId } from '@tanstack/ai-utils'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import {
  BYTEPLUS_VOICE_BASE_URL,
  bytePlusVoiceError,
  bytePlusVoiceHeaders,
  getBytePlusVoiceApiKeyFromEnv,
  readJsonBody,
  withBytePlusVoiceDefaults,
} from '../utils/client'
import {
  BYTEPLUS_TTS_3_MODEL,
  buildTTS3Request,
  readTTS3Stream,
} from '../audio/tts-3'
import type {
  TTSAlignment,
  TTSCapabilities,
  TTSOptions,
  TTSSegment,
  TTSTurn,
} from '@tanstack/ai'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type {
  BytePlusAdapterConfig,
  BytePlusVoiceConfig,
} from '../utils/client'
import type { BytePlusTTSModel } from '../model-meta'
import type {
  BytePlusTTSAudioConfig,
  BytePlusTTSAudioFormat,
  BytePlusTTSCreateRequest,
  BytePlusTTSCreateResponse,
  BytePlusTTSReference,
  BytePlusTTSSubtitle,
  BytePlusTTSSubtitleEntry,
} from '../audio/wire-types'
import type {
  BytePlusTTS3ProviderOptions,
  BytePlusTTSModelProviderOptionsByName,
  BytePlusTTSProviderOptions,
  BytePlusTTSResult,
} from '../audio/tts-provider-options'

/** The `modelOptions` type of one TTS model. */
type TTSModelOptions<TModel extends BytePlusTTSModel> =
  BytePlusTTSModelProviderOptionsByName[TModel]

/** Path of the synchronous Seed Speech synthesis endpoint. */
const TTS_CREATE_PATH = '/api/v3/tts/create'

/**
 * Name of the request field carrying the text to speak.
 *
 * **`text_prompt` is correct — do not "fix" this to `text`.** The endpoint
 * schema (docs.byteplus.com/en/docs/byteplusvoice/seedaudio-01) lists this
 * body as exactly `model`, `text_prompt`, `references`, `audio_config`,
 * `watermark`; there is no request-side `text`. The `text` spelling belongs
 * to the *other* endpoint, `/tts/unidirectional` (TTS 2.0), where it sits
 * under `req_params.text`. The name stays isolated here so the two spellings
 * never get conflated.
 */
const TTS_TEXT_FIELD = 'text_prompt' satisfies keyof BytePlusTTSCreateRequest

/**
 * Sample rate used when the caller doesn't pick one. The endpoint documents a
 * default of 40000, which is not among the rates it accepts — so the adapter
 * never relies on the server default and always sends this instead.
 */
const DEFAULT_SAMPLE_RATE = 24000

/**
 * True when a Seed Speech envelope's `code` means success.
 *
 * Seed Speech uses `0` for success and a flat numeric code otherwise
 * (`45000010 Invalid X-Api-Key`). The success envelope has not been confirmed
 * against a live key, so `code` is accepted as a number, its string form, or
 * absent — an envelope that omits `code` entirely is treated as success, which
 * is what the HTTP status already told us.
 */
function isZeroCode(code: number | string | undefined): boolean {
  if (code === undefined) return true
  return Number(code) === 0
}

/**
 * Voice used when neither `TTSOptions.voice` nor `modelOptions.speaker` is
 * set — the English female "Stokie" voice from the TTS 2.0 generation.
 */
export const BYTEPLUS_DEFAULT_TTS_SPEAKER = 'en_female_stokie_uranus_bigtts'

/**
 * Hard cap on a single Seed Speech synthesis, in seconds. Longer scripts must
 * be split across calls and stitched client-side.
 *
 * The cap applies to the *pre-rate* length the service bills on — the
 * `original_duration` it returns. The delivered clip can run longer than this
 * when `speech_rate` slows it down.
 */
export const BYTEPLUS_TTS_MAX_OUTPUT_SECONDS = 120

/**
 * Hard cap on the `references` array, and therefore on the number of distinct
 * voices one dialogue request can use. The markers that cite them in
 * `text_prompt` run `@Audio1`..`@Audio3`.
 */
export const BYTEPLUS_TTS_MAX_REFERENCES = 3

/**
 * BytePlus Seed Speech text-to-speech adapter.
 *
 * The model picks the endpoint on the Seed Speech voice host:
 *
 * - `dola-seed-tts-3.0` — `POST {baseURL}/api/v3/text-to-speech/{voice_id}/streaming`.
 *   One voice, 100+ languages, audio tags in the text, word timings. The
 *   adapter reads the whole JSONL stream and returns one clip. See
 *   `../audio/tts-3.ts`.
 * - `seed-audio-1.0` — `POST {baseURL}/api/v3/tts/create`. Multi-role
 *   dialogue and voice references. The rest of this comment is about it.
 *
 * Two things differ from the Ark-hosted adapters in this package:
 *
 * - **Separate API key.** Seed Speech authenticates with `X-Api-Key` and its
 *   own key (`BYTEPLUS_VOICE_API_KEY`). An `ARK_API_KEY` sent here is
 *   rejected with `45000010 Invalid X-Api-Key`.
 * - **120 s output cap.** A single call synthesises at most
 *   {@link BYTEPLUS_TTS_MAX_OUTPUT_SECONDS} seconds of audio; longer scripts
 *   have to be split and stitched client-side. The cap is measured before
 *   `speech_rate` is applied, so a slowed clip can play for longer than that
 *   — `result.duration` is the delivered length and `result.originalDuration`
 *   is the metered one.
 *
 * Streaming synthesis (`tts/unidirectional` and the WebSocket API) is not
 * covered by this adapter — note that endpoint spells the text field `text`,
 * while this one uses `text_prompt`.
 *
 * @example
 * ```ts
 * const adapter = byteplusSpeech('dola-seed-tts-3.0')
 * const result = await generateSpeech({
 *   adapter,
 *   text: '[happy] welcome to the guitar store',
 *   voice: 'multi_female_stokie_v3_uranus_bigtts',
 *   format: 'mp3',
 * })
 * ```
 */
export class BytePlusTTSAdapter<
  TModel extends BytePlusTTSModel = BytePlusTTSModel,
> extends BaseTTSAdapter<TModel, TTSModelOptions<TModel>> {
  readonly name = 'byteplus' as const

  /**
   * Seed Audio 1.0 does multi-role dialogue in one pass, addressed through
   * `references` (capped at 3 entries), and returns word/sentence timings
   * when `audio_config.enable_subtitle` is set. Seed TTS 3.0 reads one voice
   * and returns word timings when `enable_subtitle` is set.
   */
  override readonly capabilities: TTSCapabilities

  private readonly apiKey: string
  private readonly baseURL: string
  private readonly defaultHeaders: Record<string, string>
  private readonly fetchImpl: typeof fetch

  constructor(
    model: TModel,
    {
      defaultModelOptions,
      ...config
    }: BytePlusAdapterConfig<BytePlusVoiceConfig, TTSModelOptions<TModel>>,
  ) {
    super(model, { ...config, defaultModelOptions })
    this.capabilities =
      model === BYTEPLUS_TTS_3_MODEL
        ? { timestamps: true }
        : { maxSpeakers: BYTEPLUS_TTS_MAX_REFERENCES, timestamps: true }
    const resolved = withBytePlusVoiceDefaults(config)
    this.apiKey = resolved.apiKey
    this.baseURL = resolved.baseURL ?? BYTEPLUS_VOICE_BASE_URL
    this.defaultHeaders = resolved.defaultHeaders ?? {}
    this.fetchImpl = resolved.fetch ?? globalThis.fetch.bind(globalThis)
  }

  async generateSpeech(
    options: TTSOptions<TTSModelOptions<TModel>>,
  ): Promise<BytePlusTTSResult> {
    const { logger, model, text, voice, format, speed, turns } = options

    logger.request(`activity=generateSpeech provider=byteplus model=${model}`, {
      provider: 'byteplus',
      model,
    })

    // TypeScript cannot tie `model` to `TTSModelOptions<TModel>`. The model
    // check is the proof, so each branch states its options type once.
    if (model === BYTEPLUS_TTS_3_MODEL) {
      return await this.generateTTS3Speech(
        options as TTSOptions<BytePlusTTS3ProviderOptions>,
      )
    }
    const modelOptions = options.modelOptions as
      | BytePlusTTSProviderOptions
      | undefined

    const { body, audioFormat, sampleRate } = buildTTSRequestBody({
      model,
      text,
      turns,
      voice,
      format,
      speed,
      modelOptions,
      timestamps: options.timestamps,
      logger,
    })

    try {
      const response = await this.fetchImpl(
        `${this.baseURL}${TTS_CREATE_PATH}`,
        {
          method: 'POST',
          headers: bytePlusVoiceHeaders(this.apiKey, {
            ...this.defaultHeaders,
            // Client-generated per-request id. BytePlus echoes it in their
            // request logs, which is what support asks for when diagnosing a
            // synthesis failure.
            'X-Api-Request-Id': newRequestId(),
          }),
          body: JSON.stringify(body),
          ...(options.abortSignal && { signal: options.abortSignal }),
        },
      )

      const payload = await readJsonBody(response)

      if (!response.ok) {
        throw bytePlusVoiceError(response.status, payload, 'text-to-speech')
      }

      const data = payload as BytePlusTTSCreateResponse

      // Seed Speech reports status in the body, not only in the HTTP status:
      // a 200 can carry a non-zero `code`. Check it before looking at `audio`,
      // because a failed call may still return a partial or placeholder
      // payload that would otherwise be handed back as if it were valid.
      //
      // `code` is accepted as a number *or* a string. The success envelope was
      // never confirmed against a live key (no voice key yet — see
      // `audio/wire-types.ts`), and `readStringField` already tolerates both
      // forms when rendering the error, so requiring a number here would let
      // `{"code": "45000010"}` through both this gate and the one below.
      if (!isZeroCode(data.code)) {
        throw bytePlusVoiceError(response.status, payload, 'text-to-speech')
      }

      // Belt and braces for a 200 that reports success but carries nothing to
      // play. Say that the adapter rejected it, rather than reusing the
      // envelope-error phrasing — a bare "failed (200)" gives no hint that the
      // response was well-formed and simply empty.
      if (typeof data.audio !== 'string' || data.audio.length === 0) {
        throw new Error(
          `BytePlus Seed Speech text-to-speech returned a success response ` +
            `with no audio (model ${model}).`,
        )
      }

      const duration = toDurationSeconds(data.duration)
      const originalDuration = toDurationSeconds(data.original_duration)

      return {
        id: generateId(this.name),
        model,
        audio: data.audio,
        format: audioFormat,
        contentType: getContentType(audioFormat, sampleRate),
        ...(duration !== undefined && { duration }),
        ...(originalDuration !== undefined && { originalDuration }),
        ...(data.subtitle !== undefined && { subtitle: data.subtitle }),
        ...toAlignmentFields(data.subtitle),
        ...(data.url !== undefined && { url: data.url }),
      }
    } catch (error) {
      logger.errors('byteplus.generateSpeech fatal', {
        error: toRunErrorPayload(error, 'byteplus.generateSpeech failed'),
        source: 'byteplus.generateSpeech',
      })
      throw error
    }
  }

  /** Seed TTS 3.0: one request, a JSONL stream back. See `../audio/tts-3.ts`. */
  private async generateTTS3Speech(
    options: TTSOptions<BytePlusTTS3ProviderOptions>,
  ): Promise<BytePlusTTSResult> {
    const { logger, model } = options
    const { path, body, audioFormat, sampleRate } = buildTTS3Request(options)

    try {
      const response = await this.fetchImpl(`${this.baseURL}${path}`, {
        method: 'POST',
        headers: bytePlusVoiceHeaders(this.apiKey, {
          ...this.defaultHeaders,
          'X-Request-Id': newRequestId(),
        }),
        body: JSON.stringify(body),
        ...(options.abortSignal && { signal: options.abortSignal }),
      })

      if (!response.ok) {
        throw bytePlusVoiceError(
          response.status,
          await readJsonBody(response),
          'text-to-speech',
        )
      }

      const { audio, error, complete, ...timings } = readTTS3Stream(
        await response.text(),
        logger,
      )
      // A stream can open with 200 and then report a failure as an event.
      if (error) {
        throw bytePlusVoiceError(response.status, error, 'text-to-speech')
      }
      if (!complete) {
        throw new Error(
          `BytePlus Seed Speech text-to-speech stream ended before its final ` +
            `event, so the audio is not complete (model ${model}).`,
        )
      }
      if (audio.length === 0) {
        throw new Error(
          `BytePlus Seed Speech text-to-speech returned a success response ` +
            `with no audio (model ${model}).`,
        )
      }

      return {
        id: generateId(this.name),
        model,
        audio,
        format: audioFormat,
        contentType: getContentType(audioFormat, sampleRate),
        ...timings,
      }
    } catch (error) {
      logger.errors('byteplus.generateSpeech fatal', {
        error: toRunErrorPayload(error, 'byteplus.generateSpeech failed'),
        source: 'byteplus.generateSpeech',
      })
      throw error
    }
  }
}

/**
 * Build the JSON body for `POST /api/v3/tts/create`, resolving the voice,
 * output format and rate fields in one place.
 *
 * Returns the request `body`, the resolved `audioFormat` and the
 * `sampleRate`, which the caller reports on the result and turns into a
 * `contentType`.
 */
export function buildTTSRequestBody(options: {
  model: string
  text: string
  /** Dialogue turns, when the caller asked for multi-role synthesis. */
  turns?: Array<TTSTurn>
  voice: string | undefined
  format: TTSOptions['format'] | undefined
  speed: number | undefined
  modelOptions: BytePlusTTSProviderOptions | undefined
  /** Core `timestamps: true` — turns on `audio_config.enable_subtitle`. */
  timestamps?: boolean
  logger: InternalLogger
}): {
  body: BytePlusTTSCreateRequest
  audioFormat: BytePlusTTSAudioFormat
  sampleRate: number
} {
  const { model, text, turns, voice, format, speed, modelOptions, logger } =
    options

  const audioFormat = pickAudioFormat(modelOptions?.format, format, logger)
  // Always explicit: the documented server default (40000) is not one of the
  // rates the endpoint accepts, so relying on it is a coin flip.
  const sampleRate = modelOptions?.sample_rate ?? DEFAULT_SAMPLE_RATE

  const audioConfig: BytePlusTTSAudioConfig = {
    format: audioFormat,
    sample_rate: sampleRate,
  }
  if (modelOptions?.pitch_rate !== undefined) {
    audioConfig.pitch_rate = modelOptions.pitch_rate
  }
  if (modelOptions?.loudness_rate !== undefined) {
    audioConfig.loudness_rate = modelOptions.loudness_rate
  }
  // `modelOptions.enable_subtitle` still wins, so an explicit `false` can
  // opt out of the flag even when core asked for timestamps. A `timestamps`
  // the caller never set stays off the body entirely.
  const enableSubtitle =
    modelOptions?.enable_subtitle ?? (options.timestamps || undefined)
  if (enableSubtitle !== undefined) {
    audioConfig.enable_subtitle = enableSubtitle
  }

  // An explicit `speech_rate` always wins over the derived one — it is the
  // native unit and the only way to reach the extremes precisely.
  if (
    modelOptions?.speech_rate !== undefined &&
    Number.isNaN(modelOptions.speech_rate)
  ) {
    throw new Error(
      'BytePlus speech_rate must be a number (received NaN)',
    )
  }
  const speechRate =
    modelOptions?.speech_rate ??
    (speed !== undefined ? toSpeechRate(speed, logger) : undefined)
  if (speechRate !== undefined) {
    audioConfig.speech_rate = speechRate
  }

  const dialogue = turns ? buildDialoguePrompt(turns) : undefined

  const body: BytePlusTTSCreateRequest = {
    model,
    [TTS_TEXT_FIELD]: dialogue?.textPrompt ?? text,
    // The voice belongs inside `references`, not at the top level — a
    // top-level `speaker` is silently ignored by the server.
    references: modelOptions?.references ??
      dialogue?.references ?? [
        {
          speaker:
            modelOptions?.speaker ?? voice ?? BYTEPLUS_DEFAULT_TTS_SPEAKER,
        },
      ],
    audio_config: audioConfig,
  }
  if (modelOptions?.watermark !== undefined) {
    // The endpoint wants an object. `true` means the audible marker, which is
    // what a caller passing a boolean is asking for.
    body.watermark =
      typeof modelOptions.watermark === 'boolean'
        ? { aigc_watermark: modelOptions.watermark }
        : modelOptions.watermark
  }

  return { body, audioFormat, sampleRate }
}

/**
 * Convert the cross-provider `TTSOptions.speed` multiplier into Seed Speech's
 * `speech_rate` percentage.
 *
 * ```
 * speech_rate = clamp(round((speed - 1) * 100), -50, 100)
 * ```
 *
 * so `0.5 → -50`, `1.0 → 0`, `1.5 → 50`, `2.0 → 100`.
 *
 * The range `-50`..`100` and both multiplier anchors (`-50` = 0.5×,
 * `100` = 2×) are documented, and hold on both the `/tts/create` and
 * `/tts/unidirectional` endpoints.
 *
 * `TTSOptions.speed` spans a wider 0.25×–4× than the endpoint supports, so
 * anything outside 0.5×–2× clamps (and warns) rather than erroring.
 */
export function toSpeechRate(speed: number, logger?: InternalLogger): number {
  // NaN slips through Math.min/Math.max clamping and would be sent as
  // `speech_rate: null` once the body is JSON-encoded.
  if (Number.isNaN(speed)) {
    throw new Error('BytePlus speech speed must be a number (received NaN)')
  }
  const rate = Math.round((speed - 1) * 100)
  const clamped = Math.min(100, Math.max(-50, rate))
  if (clamped !== rate) {
    logger?.warn(
      `Speed ${speed}× is outside the range BytePlus Seed Speech documents (0.5×–2×) — clamping speech_rate from ${rate} to ${clamped}.`,
      { provider: 'byteplus', requestedSpeed: speed, speechRate: clamped },
    )
  }
  return clamped
}

/**
 * Map the cross-provider `TTSOptions.format` onto a Seed Speech output
 * format. An explicit `modelOptions.format` always wins.
 *
 * Seed Speech produces `wav`, `mp3`, `pcm` and `ogg_opus`. The generic
 * `opus` maps onto `ogg_opus`; `aac` and `flac` have no equivalent and fall
 * back to `mp3` (matching how the other non-OpenAI TTS adapters in this repo
 * handle unsupported codecs). The fallback is logged so it isn't silent.
 */
function pickAudioFormat(
  override: BytePlusTTSAudioFormat | undefined,
  format: TTSOptions['format'] | undefined,
  logger: InternalLogger,
): BytePlusTTSAudioFormat {
  if (override) return override
  if (!format) return 'mp3'
  switch (format) {
    case 'mp3':
    case 'wav':
    case 'pcm':
      return format
    case 'opus':
      return 'ogg_opus'
    case 'aac':
    case 'flac':
      logger.warn(
        `BytePlus Seed Speech does not support ${format} output — falling back to mp3. Set modelOptions.format to choose between wav, mp3, pcm and ogg_opus.`,
        { provider: 'byteplus', requestedFormat: format },
      )
      return 'mp3'
  }
}

/**
 * Build a per-request id for the `X-Api-Request-Id` header. Falls back to the
 * package's own id generator on runtimes without `crypto.randomUUID`.
 */
function newRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? generateId('byteplus-tts')
}

/**
 * MIME type for a Seed Speech output format.
 *
 * `pcm` is raw little-endian 16-bit samples, so its media type has to carry
 * the sample rate (RFC 3551/3555). The adapter always resolves a rate, so one
 * is always available here.
 */
export function getContentType(
  format: BytePlusTTSAudioFormat,
  sampleRate?: number,
): string {
  switch (format) {
    case 'mp3':
      return 'audio/mpeg'
    case 'wav':
      return 'audio/wav'
    case 'ogg_opus':
      return 'audio/ogg;codecs=opus'
    case 'pcm':
      return `audio/L16;rate=${sampleRate ?? 24000}`
  }
}

/**
 * Turn dialogue turns into the one-prompt form Seed Audio 1.0 takes: each
 * distinct voice becomes a `references` entry, and every line of the script
 * cites its voice by the reference's 1-based position (`@Audio1`..`@Audio3`),
 * which is the marker convention the reference array already uses.
 *
 * **The prompt form is unprobed.** The flat `references[]` member shape is
 * confirmed (see `BytePlusTTSReference`), and the model card documents
 * multi-role dialogue and positional reference markers, but no worked
 * multi-speaker example was available and no Seed Speech key existed to
 * confirm how lines should cite their voice.
 */
function buildDialoguePrompt(turns: Array<TTSTurn>): {
  textPrompt: string
  references: Array<BytePlusTTSReference>
} {
  const voices = [...new Set(turns.map((turn) => turn.voice))]
  return {
    textPrompt: turns
      .map((turn) => `@Audio${voices.indexOf(turn.voice) + 1}: ${turn.text}`)
      .join('\n'),
    references: voices.map((speaker) => ({ speaker })),
  }
}

/**
 * Map the BytePlus `subtitle` block onto the cross-provider `alignment` /
 * `segments` fields.
 *
 * `words` is the finest granularity Seed Speech reports, so it becomes
 * `alignment`; `sentences` is utterance segmentation, so it becomes
 * `segments`. **Subtitle times are milliseconds** while the rest of the
 * response is seconds — the conversion happens here, once.
 *
 * The raw block stays on {@link BytePlusTTSResult.subtitle} for callers
 * already reading it.
 */
function toAlignmentFields(subtitle: BytePlusTTSSubtitle | undefined): {
  alignment?: TTSAlignment
  segments?: Array<TTSSegment>
} {
  if (!subtitle) return {}
  const fields: { alignment?: TTSAlignment; segments?: Array<TTSSegment> } = {}
  const words = subtitle.words?.filter(isTimedEntry)
  if (words && words.length > 0) {
    fields.alignment = {
      unit: 'word',
      texts: words.map((word) => word.text ?? ''),
      startSeconds: words.map((word) => word.start_time / 1000),
      endSeconds: words.map((word) => word.end_time / 1000),
    }
  }
  const sentences = subtitle.sentences?.filter(isTimedEntry)
  if (sentences && sentences.length > 0) {
    fields.segments = sentences.map((sentence) => ({
      startSeconds: sentence.start_time / 1000,
      endSeconds: sentence.end_time / 1000,
      ...(sentence.text !== undefined && { text: sentence.text }),
    }))
  }
  return fields
}

/** Both times present, so the entry can be placed on the timeline. */
function isTimedEntry(
  entry: BytePlusTTSSubtitleEntry,
): entry is BytePlusTTSSubtitleEntry & {
  start_time: number
  end_time: number
} {
  return (
    typeof entry.start_time === 'number' && typeof entry.end_time === 'number'
  )
}

/**
 * Coerce a `duration` / `original_duration` field to a usable number of
 * seconds.
 *
 * Both are documented as float **seconds**, so this only parses the string
 * form and drops values that can't be a length (zero, negative, non-numeric).
 * Note that `duration` may legitimately exceed
 * {@link BYTEPLUS_TTS_MAX_OUTPUT_SECONDS} — a clip synthesised at
 * `speech_rate: -50` runs at half speed, so up to 120 s of billed audio can
 * be delivered as up to 240 s of playback. Do not "correct" a large value
 * here; the cap applies to `original_duration`.
 *
 * The subtitle timings are the mixed-unit exception: those are milliseconds
 * and are passed through untouched on {@link BytePlusTTSResult.subtitle}.
 */
export function toDurationSeconds(
  raw: number | string | undefined,
): number | undefined {
  const value = typeof raw === 'string' ? Number(raw) : raw
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return undefined
  }
  return value
}

/**
 * Creates a BytePlus Seed Speech TTS adapter with an explicit API key.
 *
 * The key is the **Seed Speech** key, not the Ark key used by the chat, image
 * and video adapters.
 *
 * @example
 * ```ts
 * const adapter = createBytePlusSpeech('dola-seed-tts-3.0', process.env.BYTEPLUS_VOICE_API_KEY!)
 * ```
 */
export function createBytePlusSpeech<
  TModel extends BytePlusTTSModel = BytePlusTTSModel,
>(
  model: TModel,
  apiKey: string,
  config?: Omit<
    BytePlusAdapterConfig<BytePlusVoiceConfig, TTSModelOptions<TModel>>,
    'apiKey'
  >,
): BytePlusTTSAdapter<TModel> {
  return new BytePlusTTSAdapter(model, { ...config, apiKey })
}

/**
 * Creates a BytePlus Seed Speech TTS adapter, reading the API key from
 * `BYTEPLUS_VOICE_API_KEY`.
 *
 * @throws Error if `BYTEPLUS_VOICE_API_KEY` is not set.
 */
export function byteplusSpeech<
  TModel extends BytePlusTTSModel = BytePlusTTSModel,
>(
  model: TModel,
  config?: Omit<
    BytePlusAdapterConfig<BytePlusVoiceConfig, TTSModelOptions<TModel>>,
    'apiKey'
  >,
): BytePlusTTSAdapter<TModel> {
  return createBytePlusSpeech(model, getBytePlusVoiceApiKeyFromEnv(), config)
}
