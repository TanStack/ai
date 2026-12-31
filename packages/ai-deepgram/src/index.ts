import { openLiveSocket } from '@tanstack/ai/adapter-internals'
import { getApiKeyFromEnv } from '@tanstack/ai-utils'
import type { WebSocketConstructor } from '@tanstack/ai/adapter-internals'
import type { LiveTranscriptionAdapter } from '@tanstack/ai'

/** Nova models stream on `/v1/listen`. */
export const DEEPGRAM_NOVA_MODELS = [
  'nova-3',
  'nova-3-general',
  'nova-3-medical',
  'nova-2',
  'nova-2-phonecall',
] as const

/** Flux models stream on `/v2/listen` and have built-in turn detection. */
export const DEEPGRAM_FLUX_MODELS = [
  'flux-general-en',
  'flux-general-multi',
] as const

export const DEEPGRAM_LIVE_TRANSCRIPTION_MODELS = [
  ...DEEPGRAM_NOVA_MODELS,
  ...DEEPGRAM_FLUX_MODELS,
] as const

export type DeepgramLiveTranscriptionModel =
  (typeof DEEPGRAM_LIVE_TRANSCRIPTION_MODELS)[number]

export interface DeepgramLiveTranscriptionProviderOptions {
  /** Terms the model should recognize (Nova-3 and Flux). */
  keyterms?: Array<string>
  /** Nova: milliseconds of silence that end an utterance: `false`, or a non-negative integer. */
  endpointing?: number | false
  /** Nova: ms (1000 to 5000) with no new words before a `turn-end`. */
  utteranceEndMs?: number
  /** Nova: format numbers, dates, and so on. */
  smartFormat?: boolean
  /** Flux: end-of-turn confidence threshold, 0.5 to 1. Defaults to 0.7. */
  eotThreshold?: number
  /** Flux: ms of silence (500 to 60000) that end the turn. Defaults to 5000. */
  eotTimeoutMs?: number
  /** Other query parameters, passed as is. */
  params?: Record<string, string | number | boolean>
}

export interface DeepgramLiveTranscriptionConfig {
  /** Defaults to `DEEPGRAM_API_KEY`. */
  apiKey?: string
  /** Defaults to `wss://api.deepgram.com`. */
  baseURL?: string
  /** Defaults to the global `WebSocket`. */
  WebSocket?: WebSocketConstructor
  /**
   * Open the socket yourself, for example through the Workers AI binding.
   * Gets the query parameters the adapter would send, and returns an open
   * socket. `apiKey`, `baseURL` and `WebSocket` are then not used.
   */
  openSocket?: (query: URLSearchParams) => Promise<WebSocket>
}

interface DeepgramMessage {
  type?: string
  // Nova `Results`
  is_final?: boolean
  speech_final?: boolean
  channel?: { alternatives?: Array<{ transcript?: string }> }
  // Flux `TurnInfo`
  event?: string
  transcript?: string
  // `Error`
  description?: string
  message?: string
}

const FLUX_RATES = [8000, 16000, 24000, 44100, 48000]

// Deepgram documents a range for each numeric option below. A value
// outside it, `NaN` included, used to be stringified into the query
// (`eot_threshold=NaN`) and only failed, if at all, after connecting.
function checkOption(
  name: string,
  value: number | undefined,
  range: string,
  valid: (value: number) => boolean,
) {
  if (value !== undefined && !valid(value)) {
    throw new Error(`Deepgram ${name} must be ${range}; got ${value}.`)
  }
}

/**
 * Deepgram live speech-to-text adapter for `transcriptionSession()`.
 * Nova models take linear16, μ-law, and A-law at any rate. Flux models take
 * them at 8, 16, 24, 44.1, and 48 kHz, and detect turns.
 *
 * @example
 * ```ts
 * const session = await transcriptionSession({
 *   adapter: deepgramLiveTranscription('nova-3'),
 *   audio: { encoding: 'mulaw', sampleRate: 8000 },
 * })
 * ```
 */
export function deepgramLiveTranscription<
  TModel extends DeepgramLiveTranscriptionModel,
>(
  model: TModel,
  config: DeepgramLiveTranscriptionConfig = {},
): LiveTranscriptionAdapter<TModel, DeepgramLiveTranscriptionProviderOptions> {
  const flux = model.startsWith('flux')
  const rates = flux ? FLUX_RATES : undefined
  return {
    kind: 'liveTranscription',
    name: 'deepgram',
    model,
    // Nova transcribes each channel. Flux takes mono.
    audioInputs: [
      { encoding: 'linear16', sampleRates: rates, multichannel: !flux },
      { encoding: 'mulaw', sampleRates: rates, multichannel: !flux },
      { encoding: 'alaw', sampleRates: rates, multichannel: !flux },
    ],
    '~types': {} as never,
    connect: async (options) => {
      const opts = options.modelOptions ?? {}
      const { encoding, sampleRate, channels = 1 } = options.audio
      const query = new URLSearchParams({
        model: options.model,
        encoding,
        sample_rate: String(sampleRate),
      })
      if (flux) {
        if (options.language) {
          throw new Error(
            'Deepgram Flux does not take a language: the model sets it (flux-general-en or flux-general-multi). Remove `language`.',
          )
        }
        checkOption(
          'eotThreshold',
          opts.eotThreshold,
          'between 0.5 and 1',
          (value) => value >= 0.5 && value <= 1,
        )
        checkOption(
          'eotTimeoutMs',
          opts.eotTimeoutMs,
          'an integer between 500 and 60000',
          (value) =>
            Number.isInteger(value) && value >= 500 && value <= 60000,
        )
        if (opts.eotThreshold !== undefined)
          query.set('eot_threshold', String(opts.eotThreshold))
        if (opts.eotTimeoutMs !== undefined)
          query.set('eot_timeout_ms', String(opts.eotTimeoutMs))
      } else {
        if (opts.endpointing !== false) {
          checkOption(
            'endpointing',
            opts.endpointing,
            'false or a non-negative integer',
            (value) => Number.isInteger(value) && value >= 0,
          )
        }
        checkOption(
          'utteranceEndMs',
          opts.utteranceEndMs,
          'an integer between 1000 and 5000',
          (value) =>
            Number.isInteger(value) && value >= 1000 && value <= 5000,
        )
        query.set('interim_results', 'true')
        query.set('channels', String(channels))
        if (options.language) query.set('language', options.language)
        if (opts.endpointing !== undefined)
          query.set('endpointing', String(opts.endpointing))
        if (opts.utteranceEndMs !== undefined)
          query.set('utterance_end_ms', String(opts.utteranceEndMs))
        if (opts.smartFormat) query.set('smart_format', 'true')
      }
      for (const term of opts.keyterms ?? []) query.append('keyterm', term)
      for (const [k, v] of Object.entries(opts.params ?? {})) {
        if (typeof v === 'number' && !Number.isFinite(v)) {
          throw new Error(
            `Deepgram params.${k} must be a finite number; got ${v}.`,
          )
        }
        query.set(k, String(v))
      }

      // Nova sends both `speech_final` and `UtteranceEnd`; emit one turn-end.
      let speaking = false
      // Nova closes the socket after about 10 s with no audio, for example
      // while the app mutes the caller. A KeepAlive every 5 s holds it open.
      let audioSent = false
      let keepAlive: ReturnType<typeof setInterval> | undefined
      let ended = false
      const live = await openLiveSocket({
        ...(config.openSocket
          ? { socket: await config.openSocket(query) }
          : {
              url: `${config.baseURL ?? 'wss://api.deepgram.com'}/${flux ? 'v2' : 'v1'}/listen?${query}`,
              protocols: [
                'token',
                config.apiKey ?? getApiKeyFromEnv('DEEPGRAM_API_KEY'),
              ],
              WebSocket: config.WebSocket,
            }),
        connect: {
          ...options,
          end: () => {
            ended = true
            clearInterval(keepAlive)
            options.end()
          },
        },
        onMessage: (message, socket) => {
          const m = message as DeepgramMessage
          if (m.type === 'Results') {
            const text = m.channel?.alternatives?.[0]?.transcript?.trim()
            if (text) {
              speaking = true
              options.emit({ type: m.is_final ? 'final' : 'interim', text })
            }
            if (m.speech_final && speaking) {
              speaking = false
              options.emit({ type: 'turn-end' })
            }
          } else if (m.type === 'UtteranceEnd') {
            if (speaking) options.emit({ type: 'turn-end' })
            speaking = false
          } else if (m.type === 'TurnInfo') {
            const text = m.transcript?.trim()
            if (m.event === 'EndOfTurn') {
              if (text) options.emit({ type: 'final', text })
              options.emit({ type: 'turn-end' })
            } else if (text) {
              options.emit({ type: 'interim', text })
            }
          } else if (m.type === 'Error') {
            socket.fail(
              new Error(
                m.description ?? m.message ?? 'Deepgram streaming error',
              ),
            )
          }
        },
      })

      if (!flux && !ended) {
        keepAlive = setInterval(() => {
          if (!audioSent) live.sendJson({ type: 'KeepAlive' })
          audioSent = false
        }, 5000)
      }

      return {
        send: (audio) => {
          audioSent = true
          live.sendBinary(audio)
        },
        // Deepgram flushes, sends its last results, then closes the socket.
        close: () => live.finish({ type: 'CloseStream' }),
      }
    },
  }
}
