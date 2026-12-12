/** Known models for autocomplete. Other OpenRouter STT model ids are accepted. */
export const OPENROUTER_TRANSCRIPTION_MODELS = [
  'openai/whisper-1',
  'openai/gpt-4o-transcribe',
  'openai/gpt-4o-mini-transcribe',
] as const

export type KnownOpenRouterTranscriptionModel =
  (typeof OPENROUTER_TRANSCRIPTION_MODELS)[number]
export type OpenRouterTranscriptionModel =
  | KnownOpenRouterTranscriptionModel
  | (string & {})

export type OpenRouterTranscriptionAudioFormat =
  | 'wav'
  | 'mp3'
  | 'flac'
  | 'm4a'
  | 'ogg'
  | 'webm'
  | 'aac'

export interface OpenRouterTranscriptionProviderOptions {
  /** Required for raw base64 and ArrayBuffer inputs without format metadata. */
  audioFormat?: OpenRouterTranscriptionAudioFormat
  temperature?: number
  timestamp_granularities?: Array<'word' | 'segment'>
  diarize?: boolean
  keyterms?: Array<string>
  provider?: {
    order?: Array<string>
    only?: Array<string>
    ignore?: Array<string>
    zdr?: boolean
    data_collection?: 'allow' | 'deny'
    options?: Record<string, Record<string, unknown>>
  }
  user?: string
  session_id?: string
  trace?: Record<string, unknown>
}
