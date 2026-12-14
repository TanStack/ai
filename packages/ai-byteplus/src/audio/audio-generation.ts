/**
 * Wire types and provider options for the Ark audio generation API,
 * `POST /contents/generations` (Dola-Seed-Audio-1.5).
 *
 * This is the Ark host with the Ark key, not the Seed Speech voice host that
 * `seed-audio-1.0` uses. The request is synchronous: the response carries the
 * download URLs.
 *
 * Docs-derived from docs.byteplus.com/en/docs/modelark/generate-audio-api
 * (2026-12-08). `GET /models` lists the model, but the probing account had
 * not activated it (404 `ModelNotOpen`), so nothing here was confirmed against
 * a live response.
 */

/** Output formats of the audio generation API. Defaults to `wav`. */
export type BytePlusAudioOutputFormat = 'wav' | 'mp3' | 'pcm' | 'ogg_opus'

/**
 * One non-text entry of the request's `content[]` array. The `role` names the
 * task, and the four tasks cannot be mixed in one request:
 *
 * - `reference_audio`, `reference_image`, `reference_video` — multimodal
 *   reference-to-audio. At most 6 audio clips, 1 video and 1 image. An image
 *   cannot go with audio or video.
 * - `separate_audio` — audio track separation. One clip.
 * - `dubbing_video` — video translation and dubbing. One video, and no text.
 *
 * An audio `url` is an HTTP(S) URL, a `data:audio/...;base64,` URL, a preset
 * voice (`speaker://<SPEAKER_ID>`), or a voice registered through the Files
 * API (`file://<FILE_ID>`).
 */
export type BytePlusAudioContentPart =
  | {
      type: 'audio_url'
      audio_url: { url: string }
      role: 'reference_audio' | 'separate_audio'
    }
  | {
      type: 'image_url'
      image_url: { url: string }
      role: 'reference_image'
    }
  | {
      type: 'video_url'
      video_url: { url: string }
      role: 'reference_video' | 'dubbing_video'
    }

/** `audio_config` block. The three `*_rate` fields are generation tasks only. */
export interface BytePlusAudioOutputConfig {
  /** `mp3`, `wav`, `pcm`: default 44100. `ogg_opus` is always 48000. */
  sample_rate?: 8000 | 16000 | 24000 | 32000 | 44100 | 48000
  /** Speaking rate, `-50`..`100`. `-50` = 0.5×, `0` = 1×, `100` = 2×. */
  speech_rate?: number
  /** Loudness, `-50`..`100`. `0` leaves the level as it is. */
  loudness_rate?: number
  /** Pitch, `-12`..`12`. `0` leaves the pitch as it is. */
  pitch_rate?: number
}

/** `dubbing_config` block. Only with a `dubbing_video` content part. */
export interface BytePlusAudioDubbingConfig {
  /** Target language, e.g. `en`, `ja`, `pt-BR`. 30 languages. */
  target_language: string
  /** Target-language SRT subtitles. The model then skips translation. */
  custom_subtitle?: { format: 'srt'; url: string }
  /** Lowers the background under the dubbed voices. Default `off`. */
  dialogue_enhancement?: 'off' | 'low' | 'medium' | 'high'
  /** Up to 20 terms or hot words. Not together with `custom_subtitle`. */
  glossaries?: Array<{ source: string; target?: string }>
}

/** An extra artifact to return with the audio. Each one is task-dependent. */
export type BytePlusAudioInclude =
  | 'video_url'
  | 'subtitles.srt'
  | 'subtitles.jsonl'
  | 'subtitles_source.srt'
  | 'subtitles_source.jsonl'

/**
 * Provider-specific options for BytePlus audio generation. Each one is a
 * field of the request body, except `content`, which the adapter appends to
 * the prompt's text part.
 */
export interface BytePlusAudioProviderOptions {
  /**
   * Reference media, the clip to separate, or the video to dub. See
   * {@link BytePlusAudioContentPart}. The prompt goes first as the text part.
   * Pass an empty prompt for dubbing, which takes no text.
   */
  content?: Array<BytePlusAudioContentPart>
  /** Output audio format. Defaults to `wav`. */
  output_format?: BytePlusAudioOutputFormat
  audio_config?: BytePlusAudioOutputConfig
  dubbing_config?: BytePlusAudioDubbingConfig
  /** Extra artifacts. Read them from {@link BytePlusAudioResult.content}. */
  include?: Array<BytePlusAudioInclude>
  /** Add an audio rhythm identifier to the end of the audio. Default `false`. */
  watermark?: boolean
}

/** Request body for `POST /contents/generations`. */
export interface BytePlusAudioGenerationRequest extends Omit<
  BytePlusAudioProviderOptions,
  'content'
> {
  model: string
  content: Array<{ type: 'text'; text: string } | BytePlusAudioContentPart>
}

/** One generated track. `type` and `description` are track separation only. */
export interface BytePlusGeneratedAudioTrack {
  /** Download URL. Valid for 24 hours and 100 downloads. */
  url?: string
  type?: 'speaker' | 'sfx' | 'bgm' | 'composite'
  description?: string
}

/** A subtitle file. The URL is valid for 24 hours. */
export interface BytePlusAudioSubtitleFile {
  format?: 'srt' | 'jsonl'
  url?: string
}

/** The `content` block of the response: every artifact of the request. */
export interface BytePlusAudioGenerationContent {
  /** One track, or up to 6 for track separation. */
  audios?: Array<BytePlusGeneratedAudioTrack>
  subtitles?: Array<BytePlusAudioSubtitleFile>
  /** Subtitles of the source speech. Dubbing only. */
  subtitles_source?: Array<BytePlusAudioSubtitleFile>
  /** The input video with the generated audio, when `include` asked for it. */
  video_url?: string
}

/** Response body for `POST /contents/generations`. */
export interface BytePlusAudioGenerationResponse {
  id?: string
  model?: string
  created?: number
  content?: BytePlusAudioGenerationContent
  output_format?: BytePlusAudioOutputFormat
  audio_config?: BytePlusAudioOutputConfig
  dubbing_config?: { target_language?: string }
  /** Milliseconds. `duration_ms` is the billed length. */
  usage?: { duration_ms?: number; final_duration_ms?: number }
  /** An error reported inside a response. Absent on success. */
  error?: { code?: string; message?: string }
}
