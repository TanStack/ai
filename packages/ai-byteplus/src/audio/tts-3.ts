/**
 * Seed TTS 3.0 (`dola-seed-tts-3.0`) on the Seed Speech voice host.
 *
 * `POST /api/v3/text-to-speech/{voice_id}/streaming` takes the whole text in
 * one request and answers with newline-delimited JSON events: `ready`, then
 * `audio` chunks (base64), optional `alignment` segments, and `final`.
 *
 * Docs-derived from
 * docs.byteplus.com/en/docs/byteplusvoice/seed-tts-3-0-http-streaming
 * (2026-12-08). No Seed Speech key was available, so nothing here was
 * confirmed against the live endpoint.
 */
import { arrayBufferToBase64, base64ToUint8Array } from '@tanstack/ai-utils'
import type { TTSAlignment, TTSOptions, TTSSegment } from '@tanstack/ai'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type { BytePlusTTS3ProviderOptions } from './tts-provider-options'
import type {
  BytePlusTTS3AudioFormat,
  BytePlusTTS3Request,
  BytePlusTTS3StreamEvent,
} from './wire-types'

/** The Seed TTS 3.0 model id, sent as `model_id`. */
export const BYTEPLUS_TTS_3_MODEL = 'dola-seed-tts-3.0'

/**
 * Voice used when neither `TTSOptions.voice` nor `modelOptions.voice_id` is
 * set: the "Stokie" voice of the TTS 3.0 voice list. TTS 3.0 has its own
 * voice ids. A TTS 2.0 id such as `en_female_stokie_uranus_bigtts` is not in
 * that list.
 */
export const BYTEPLUS_DEFAULT_TTS_3_VOICE =
  'multi_female_stokie_v3_uranus_bigtts'

/** Sample rate sent when the caller picks none. `ogg_opus` is always 48000. */
const DEFAULT_SAMPLE_RATE = 24000

/**
 * Build the path and JSON body for one Seed TTS 3.0 request.
 *
 * The voice goes in the path, not in the body. Where a cross-provider
 * `TTSOptions` field covers the same ground (`voice`, `format`, `speed`,
 * `timestamps`), the `modelOptions` field wins.
 */
export function buildTTS3Request(
  options: Pick<
    TTSOptions<BytePlusTTS3ProviderOptions>,
    | 'model'
    | 'text'
    | 'voice'
    | 'format'
    | 'speed'
    | 'timestamps'
    | 'modelOptions'
    | 'logger'
  >,
): {
  path: string
  body: BytePlusTTS3Request
  audioFormat: BytePlusTTS3AudioFormat
  sampleRate: number
} {
  const { model, text, voice, format, speed, logger } = options
  const {
    voice_id,
    ssml,
    format: formatOverride,
    sample_rate,
    bit_rate,
    voice_settings,
    enable_subtitle,
    ...passthrough
  } = options.modelOptions ?? {}

  const audioFormat = formatOverride ?? pickTTS3Format(format, logger)
  const sampleRate =
    audioFormat === 'ogg_opus' ? 48000 : (sample_rate ?? DEFAULT_SAMPLE_RATE)
  if (
    voice_settings?.speed !== undefined &&
    Number.isNaN(voice_settings.speed)
  ) {
    throw new Error(
      'BytePlus voice_settings.speed must be a number (received NaN)',
    )
  }
  const speedSetting =
    voice_settings?.speed ??
    (speed !== undefined ? clampTTS3Speed(speed, logger) : undefined)
  const voiceSettings = {
    ...voice_settings,
    ...(speedSetting !== undefined && { speed: speedSetting }),
  }
  const enableSubtitle = enable_subtitle ?? (options.timestamps || undefined)

  return {
    path: `/api/v3/text-to-speech/${encodeURIComponent(
      voice_id ?? voice ?? BYTEPLUS_DEFAULT_TTS_3_VOICE,
    )}/streaming`,
    body: {
      ...passthrough,
      // `text` and `ssml` are mutually exclusive.
      ...(ssml !== undefined ? { ssml } : { text }),
      model_id: model,
      output_format: {
        format: audioFormat,
        sample_rate: sampleRate,
        ...(bit_rate !== undefined && { bit_rate }),
      },
      ...(Object.keys(voiceSettings).length > 0 && {
        voice_settings: voiceSettings,
      }),
      ...(enableSubtitle !== undefined && { enable_subtitle: enableSubtitle }),
    },
    audioFormat,
    sampleRate,
  }
}

/**
 * Map `TTSOptions.format` onto a Seed TTS 3.0 format. TTS 3.0 has no `wav`,
 * `aac` or `flac`: those fall back to `mp3`, and the fallback is logged.
 */
function pickTTS3Format(
  format: TTSOptions['format'] | undefined,
  logger: InternalLogger,
): BytePlusTTS3AudioFormat {
  switch (format) {
    case undefined:
    case 'mp3':
      return 'mp3'
    case 'pcm':
      return 'pcm'
    case 'opus':
      return 'ogg_opus'
    case 'wav':
    case 'aac':
    case 'flac':
      logger.warn(
        `BytePlus Seed TTS 3.0 does not support ${format} output — falling back to mp3. Set modelOptions.format to choose between mp3, pcm and ogg_opus.`,
        { provider: 'byteplus', requestedFormat: format },
      )
      return 'mp3'
  }
}

/** `voice_settings.speed` is a multiplier from 0.5 to 2.0. */
function clampTTS3Speed(speed: number, logger: InternalLogger): number {
  // NaN slips through Math.min/Math.max clamping and would be sent as
  // `speed: null` once the body is JSON-encoded.
  if (Number.isNaN(speed)) {
    throw new Error('BytePlus speech speed must be a number (received NaN)')
  }
  const clamped = Math.min(2, Math.max(0.5, speed))
  if (clamped !== speed) {
    logger.warn(
      `Speed ${speed}× is outside the range BytePlus Seed TTS 3.0 documents (0.5×–2×) — clamping to ${clamped}.`,
      { provider: 'byteplus', requestedSpeed: speed, speed: clamped },
    )
  }
  return clamped
}

/**
 * Read a Seed TTS 3.0 JSONL body into one audio payload plus timings.
 *
 * Each `audio` event is its own base64 string, so the chunks are decoded one
 * by one and the bytes joined. A line that is not JSON is skipped with a
 * warning. An `error` event is returned for the caller to throw, and so is
 * `complete: false` when the stream has no `final` event.
 */
export function readTTS3Stream(
  jsonl: string,
  logger: InternalLogger,
): {
  audio: string
  alignment?: TTSAlignment
  segments?: Array<TTSSegment>
  error?: BytePlusTTS3StreamEvent
  /** False when the body ended before the `final` event: the audio is cut. */
  complete: boolean
} {
  const chunks: Array<Uint8Array> = []
  const alignment: TTSAlignment = {
    unit: 'word',
    texts: [],
    startSeconds: [],
    endSeconds: [],
  }
  const segments: Array<TTSSegment> = []
  let complete = false

  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue
    let event: BytePlusTTS3StreamEvent
    try {
      event = JSON.parse(line)
    } catch {
      logger.warn(
        'byteplus: skipped a Seed TTS 3.0 stream line that is not JSON.',
        {
          provider: 'byteplus',
        },
      )
      continue
    }
    if (event.event === 'error') {
      return { audio: '', error: event, complete: false }
    }
    if (event.event === 'final') complete = true
    if (event.event === 'audio' && event.audio) {
      chunks.push(base64ToUint8Array(event.audio))
    }
    if (event.event === 'alignment') {
      const [first] = event.words ?? []
      if (!first) continue
      const segment: TTSSegment = {
        startSeconds: first.startTime,
        endSeconds: first.endTime,
        ...(event.text !== undefined && { text: event.text }),
      }
      for (const word of event.words ?? []) {
        alignment.texts.push(word.word)
        alignment.startSeconds.push(word.startTime)
        alignment.endSeconds.push(word.endTime)
        segment.endSeconds = word.endTime
      }
      segments.push(segment)
    }
  }

  const bytes = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.length, 0),
  )
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }

  return {
    audio: arrayBufferToBase64(bytes.buffer),
    complete,
    ...(segments.length > 0 && { alignment, segments }),
  }
}
