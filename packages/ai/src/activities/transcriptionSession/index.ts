/**
 * Live transcription session activity.
 *
 * Opens a provider connection that takes raw audio chunks as they arrive (a
 * phone call, an SFU track, a browser WebSocket) and yields text events while
 * the speaker talks. Runs on the server: Node, Bun, Workers, Durable Objects.
 */

import { base64ToUint8Array } from '@tanstack/ai-utils'
import { resolveDebugOption } from '../../logger/resolve'
import { createAudioConverter, pickAudioFormat } from './audio'
import type { DebugOption } from '../../logger/types'
import type {
  LiveAudioFormat,
  LiveTranscriptionAdapter,
  LiveTranscriptionEvent,
} from './adapter'

/** The adapter kind this activity handles */
export const kind = 'liveTranscription' as const

/** Extract provider options from a LiveTranscriptionAdapter via ~types. */
export type LiveTranscriptionProviderOptions<TAdapter> = TAdapter extends {
  '~types': { providerOptions: infer P extends object }
}
  ? P
  : object

export interface TranscriptionSessionOptions<
  TAdapter extends LiveTranscriptionAdapter<
    string,
    LiveTranscriptionProviderOptions<TAdapter>
  >,
> {
  /** The live transcription adapter to use (must be created with a model). */
  adapter: TAdapter & { kind: typeof kind }
  /** The format of the audio chunks you pass to `send()`. */
  audio: LiveAudioFormat
  /** The language of the audio in ISO-639-1 format (for example `en`). */
  language?: string
  /** Provider-specific options. */
  modelOptions?: LiveTranscriptionProviderOptions<TAdapter>
  /** Closes the session when it aborts. */
  abortSignal?: AbortSignal
  /**
   * How long `close()` waits for more text after a `final`, in ms. Used by
   * providers that do not mark their last final (Gemini, and ElevenLabs with
   * VAD). Default 1000.
   */
  closeGraceMs?: number
  /**
   * How long the socket waits for the provider to answer the close, in ms.
   * Then the session ends anyway. Default 1000.
   */
  closeHandshakeMs?: number
  /**
   * Enable debug logging. Pass `true` for all categories, or an object to
   * pick categories. Errors are logged by default.
   */
  debug?: DebugOption
}

/**
 * The handler for each event name of `session.on()`. `end` fires once, when
 * the session ends.
 */
export type TranscriptionSessionHandlers = {
  [T in LiveTranscriptionEvent['type']]: (
    event: Extract<LiveTranscriptionEvent, { type: T }>,
  ) => void
} & { end: () => void }

/**
 * An open live transcription session. Subscribe to its events with `on()`.
 * The session ends after `close()` flushes the last text, or when the
 * provider disconnects.
 */
export interface TranscriptionSession {
  /**
   * Send a chunk of audio in the session's `audio` format. A string is read as
   * base64, which is what Twilio, Telnyx and Vonage send. After `close()`
   * starts, audio is dropped.
   */
  send: (audio: string | Uint8Array | ArrayBuffer) => void
  /** Flush the last text and close the session. */
  close: () => Promise<void>
  /**
   * Call `handler` for each event of this type. Returns a function that
   * removes the handler. Add handlers before you send audio: events that no
   * handler takes are dropped. An `end` handler added after the session
   * ended runs at once.
   */
  on: <T extends keyof TranscriptionSessionHandlers>(
    type: T,
    handler: TranscriptionSessionHandlers[T],
  ) => () => void
}

/**
 * Open a live speech-to-text session.
 *
 * @example A Twilio Media Streams call
 * ```ts
 * import { transcriptionSession } from '@tanstack/ai'
 * import { deepgramLiveTranscription } from '@tanstack/ai-deepgram'
 *
 * const session = await transcriptionSession({
 *   adapter: deepgramLiveTranscription('nova-3'),
 *   audio: { encoding: 'mulaw', sampleRate: 8000 },
 * })
 * twilio.on('media', (m) => session.send(m.payload))
 * session.on('final', (event) => console.log(event.text))
 * ```
 */
export async function transcriptionSession<
  TAdapter extends LiveTranscriptionAdapter<
    string,
    LiveTranscriptionProviderOptions<TAdapter>
  >,
>(
  options: TranscriptionSessionOptions<TAdapter>,
): Promise<TranscriptionSession> {
  const {
    adapter,
    audio,
    language,
    modelOptions,
    abortSignal,
    closeGraceMs,
    closeHandshakeMs,
  } = options
  const logger = resolveDebugOption(options.debug)
  const target = pickAudioFormat(audio, adapter.audioInputs)
  const convert = createAudioConverter(audio, target)

  // Stored as `never` so each typed handler fits; `fire` passes the matching event.
  const handlers = new Map<string, Set<(event: never) => void>>()
  const fire = (type: string, event?: LiveTranscriptionEvent) => {
    for (const handler of handlers.get(type) ?? []) handler(event as never)
  }
  let done = false

  logger.request(`activity=transcriptionSession provider=${adapter.name}`, {
    provider: adapter.name,
    model: adapter.model,
  })
  const connection = await adapter
    .connect({
      model: adapter.model,
      audio: target,
      language,
      modelOptions,
      abortSignal,
      closeGraceMs: closeGraceMs ?? 1000,
      closeHandshakeMs: closeHandshakeMs ?? 1000,
      emit: (event) => {
        if (done) return
        if (event.type === 'error')
          logger.errors('transcriptionSession error', {
            error: event.error,
            provider: adapter.name,
          })
        fire(event.type, event)
      },
      end: () => {
        if (done) return
        done = true
        fire('end')
      },
    })
    .catch((error: unknown) => {
      // The caller's abort reason can be any Error, so check the signal.
      if (abortSignal?.aborted) throw error
      logger.errors('transcriptionSession connect failed', {
        error,
        provider: adapter.name,
      })
      throw error
    })

  // After close() starts, audio would go out after the provider's last
  // commit or end message, so it is dropped.
  let closing = false
  return {
    send: (chunk) => {
      if (done || closing) return
      const bytes =
        typeof chunk === 'string'
          ? base64ToUint8Array(chunk)
          : chunk instanceof Uint8Array
            ? chunk
            : new Uint8Array(chunk)
      const out = convert(bytes)
      if (out.length) connection.send(out)
    },
    close: () => {
      closing = true
      return connection.close()
    },
    on: (type, handler) => {
      // `end` fires once. A late `end` handler would never run, so run it now.
      if (type === 'end' && done) {
        queueMicrotask(() => (handler as () => void)())
        return () => {}
      }
      let set = handlers.get(type)
      if (!set) handlers.set(type, (set = new Set()))
      set.add(handler)
      return () => set.delete(handler)
    },
  }
}

export type {
  LiveAudioEncoding,
  LiveAudioFormat,
  LiveAudioInput,
  LiveTranscriptionAdapter,
  LiveTranscriptionConnectOptions,
  LiveTranscriptionConnection,
  LiveTranscriptionEvent,
  AnyLiveTranscriptionAdapter,
} from './adapter'
export { createAudioConverter, pickAudioFormat } from './audio'
