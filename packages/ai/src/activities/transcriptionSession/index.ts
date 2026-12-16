/**
 * Live transcription session activity.
 *
 * Opens a provider connection that takes raw audio chunks as they arrive (a
 * phone call, an SFU track, a browser WebSocket) and yields text events while
 * the speaker talks. Runs on the server: Node, Bun, Workers, Durable Objects.
 */

import { base64ToUint8Array } from '@tanstack/ai-utils'
import { createAudioConverter, pickAudioFormat } from './audio'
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
 * An open live transcription session. Iterate it for events, or subscribe
 * with `on()`. The session ends after `close()` flushes the last text, or
 * when the provider disconnects.
 */
export interface TranscriptionSession extends AsyncIterable<LiveTranscriptionEvent> {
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
   * removes the handler. While only handlers listen, events are not kept for
   * a later `for await`.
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
 *
 * @example The same session as an async iterator
 * ```ts
 * for await (const event of session) {
 *   if (event.type === 'final') console.log(event.text)
 * }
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
  const target = pickAudioFormat(audio, adapter.audioInputs)
  const convert = createAudioConverter(audio, target)

  const queue: Array<LiveTranscriptionEvent> = []
  // Stored as `never` so each typed handler fits; `fire` passes the matching event.
  const handlers = new Map<string, Set<(event: never) => void>>()
  const fire = (type: string, event?: LiveTranscriptionEvent) => {
    for (const handler of handlers.get(type) ?? []) handler(event as never)
  }
  let listeners = 0
  // One `wake` slot: a second reader would wait forever.
  let reading = false
  let done = false
  let wake: (() => void) | undefined
  const notify = () => {
    wake?.()
    wake = undefined
  }

  const connection = await adapter.connect({
    model: adapter.model,
    audio: target,
    language,
    modelOptions,
    abortSignal,
    closeGraceMs: closeGraceMs ?? 1000,
    closeHandshakeMs: closeHandshakeMs ?? 1000,
    emit: (event) => {
      if (done) return
      fire(event.type, event)
      // With only `on()` handlers and no reader, a queue would grow for the whole call.
      if (reading || listeners === 0) queue.push(event)
      notify()
    },
    end: () => {
      if (done) return
      done = true
      notify()
      fire('end')
    },
  })

  async function* events(): AsyncGenerator<LiveTranscriptionEvent> {
    try {
      while (true) {
        const next = queue.shift()
        if (next) yield next
        else if (done) return
        else await new Promise<void>((r) => (wake = r))
      }
    } finally {
      // The consumer stopped early (break or throw): close the connection.
      if (!done) await connection.close()
    }
  }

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
    [Symbol.asyncIterator]: () => {
      if (reading) {
        throw new Error(
          'A transcription session has one reader. Iterate it in one place only.',
        )
      }
      reading = true
      return events()
    },
    on: (type, handler) => {
      let set = handlers.get(type)
      if (!set) handlers.set(type, (set = new Set()))
      if (!set.has(handler)) listeners++
      set.add(handler)
      return () => {
        if (set.delete(handler)) listeners--
      }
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
