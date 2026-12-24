import { arrayBufferToBase64 } from '@tanstack/ai-utils'
import type { LiveTranscriptionConnectOptions } from './adapter'

/** A WebSocket constructor. Pass one to run on a runtime with no global `WebSocket`. */
export type WebSocketConstructor = new (
  url: string,
  protocols?: string | Array<string>,
) => WebSocket

export interface LiveSocketOptions {
  /** The provider URL. Not needed when you pass `socket`. */
  url?: string
  protocols?: string | Array<string>
  /** Defaults to `globalThis.WebSocket`. */
  WebSocket?: WebSocketConstructor
  /**
   * A socket that is already open, such as one from the Workers AI binding.
   * Used instead of opening `url`.
   */
  socket?: WebSocket
  /** The adapter's connect options: `emit`, `end`, `abortSignal`, `closeHandshakeMs`. */
  connect: Pick<
    LiveTranscriptionConnectOptions,
    'emit' | 'end' | 'abortSignal' | 'closeHandshakeMs'
  >
  /** Runs once the socket is open. Send setup messages here. */
  onOpen?: (socket: LiveSocket) => void
  /**
   * Resolve only once a message matches, for providers that must confirm
   * setup before they take audio. Without it, resolve when the socket opens.
   */
  readyWhen?: (message: unknown) => boolean
  /** Each JSON frame, text or binary. Frames that are not JSON are skipped. */
  onMessage: (message: unknown, socket: LiveSocket) => void
  /** Reject `connect` when the socket is not ready after this long. Defaults to 15000. */
  connectTimeoutMs?: number
}

export interface LiveSocket {
  sendJson: (value: unknown) => void
  sendBinary: (bytes: Uint8Array) => void
  /** True after `finish()` was called. */
  readonly closing: boolean
  /**
   * Send an optional last message, then wait for the socket to close. The
   * provider closes it, or the adapter calls `close()` when the last text
   * arrives. After `timeoutMs` the socket is closed anyway.
   */
  finish: (lastMessage?: unknown, timeoutMs?: number) => Promise<void>
  /** Close the socket now. */
  close: () => void
  /**
   * Close the socket after `ms`, unless `keepOpen()` or another
   * `closeAfter()` comes first. For providers that send no last-text signal.
   */
  closeAfter: (ms: number) => void
  /** Cancel a pending `closeAfter()`, for example when more text arrives. */
  keepOpen: () => void
  /**
   * Report a provider error. Before the socket is ready it rejects `connect`
   * and closes the socket. After that it emits an `error` event.
   */
  fail: (error: Error) => void
}

/** Base64-encode a byte view (Node Buffers can be views into a larger pool). */
export function bytesToBase64(bytes: Uint8Array): string {
  return arrayBufferToBase64(
    bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer,
  )
}

const decoder = new TextDecoder()

/**
 * Open a provider WebSocket for a live transcription adapter. It reports
 * unexpected closes as `error` events, calls `end()` once on close, and closes
 * on abort. Resolves when the socket is open.
 */
export function openLiveSocket(
  options: LiveSocketOptions,
): Promise<LiveSocket> {
  const { emit, end, abortSignal } = options.connect
  const Ctor = options.WebSocket ?? globalThis.WebSocket
  if (!options.socket && (typeof Ctor !== 'function' || !options.url)) {
    return Promise.reject(
      new Error('No WebSocket available. Pass a WebSocket constructor.'),
    )
  }
  const abortReason = () =>
    abortSignal?.reason instanceof Error
      ? abortSignal.reason
      : new Error('The session was aborted before it connected.')
  if (abortSignal?.aborted) {
    options.socket?.close(1000)
    return Promise.reject(abortReason())
  }
  const ws = options.socket ?? new Ctor(options.url ?? '', options.protocols)
  ws.binaryType = 'arraybuffer'
  let closing = false
  let ready = false
  let resolveClosed!: () => void
  const closed = new Promise<void>((r) => (resolveClosed = r))
  let rejectConnect: (error: Error) => void = () => {}
  // Ends the session once, from the close event or from the fallback below.
  let settled = false
  let forced: ReturnType<typeof setTimeout> | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  const settle = () => {
    if (settled) return
    settled = true
    clearTimeout(forced)
    clearTimeout(grace)
    abortSignal?.removeEventListener('abort', onAbort)
    resolveClosed()
    end()
  }

  const live: LiveSocket = {
    sendJson: (value) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(value))
    },
    sendBinary: (bytes) => {
      // Audio bytes are never backed by a SharedArrayBuffer.
      if (ws.readyState === 1) ws.send(bytes as Uint8Array<ArrayBuffer>)
    },
    get closing() {
      return closing
    },
    finish: async (lastMessage, timeoutMs = 5000) => {
      if (closing) return closed
      closing = true
      if (lastMessage !== undefined) live.sendJson(lastMessage)
      const timer = setTimeout(() => live.close(), timeoutMs)
      await closed
      clearTimeout(timer)
    },
    close: () => {
      closing = true
      if (settled) return
      if (ws.readyState < 2) ws.close(1000)
      // A peer that never answers the close frame never fires `close`. End
      // the session anyway, so `close()` and the event loop do not hang.
      forced ??= setTimeout(() => {
        if ('terminate' in ws && typeof ws.terminate === 'function')
          ws.terminate()
        if (!ready)
          rejectConnect(new Error('The connection closed before it was ready.'))
        settle()
      }, options.connect.closeHandshakeMs)
    },
    closeAfter: (ms) => {
      clearTimeout(grace)
      grace = setTimeout(() => live.close(), ms)
    },
    keepOpen: () => clearTimeout(grace),
    fail: (error) => {
      if (ready) {
        emit({ type: 'error', error })
        return
      }
      rejectConnect(error)
      live.close()
    },
  }

  const onAbort = () => {
    // Reject with the abort reason first, so a hang-up is not reported as a failed connect.
    if (!ready) rejectConnect(abortReason())
    live.close()
  }
  abortSignal?.addEventListener('abort', onAbort, { once: true })

  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        live.fail(
          new Error(
            `Timed out after ${options.connectTimeoutMs ?? 15000} ms waiting for the provider to be ready.`,
          ),
        ),
      options.connectTimeoutMs ?? 15000,
    )
    rejectConnect = reject
    const markReady = () => {
      clearTimeout(timer)
      ready = true
      resolve(live)
    }
    const onOpen = () => {
      options.onOpen?.(live)
      if (!options.readyWhen) markReady()
    }
    if (options.socket) queueMicrotask(onOpen)
    else ws.addEventListener('open', onOpen)
    ws.addEventListener('message', (event: MessageEvent) => {
      // Some providers (Gemini Live) send JSON in binary frames.
      const text =
        typeof event.data === 'string'
          ? event.data
          : event.data instanceof ArrayBuffer
            ? decoder.decode(event.data)
            : undefined
      if (text === undefined) return
      let message: unknown
      try {
        message = JSON.parse(text)
      } catch {
        return
      }
      if (!ready && options.readyWhen?.(message)) markReady()
      options.onMessage(message, live)
    })
    ws.addEventListener('close', (event: CloseEvent) => {
      if (settled) return
      const clean = event.code === 1000 || event.code === 1005
      if (!ready) {
        clearTimeout(timer)
        reject(
          new Error(
            `Could not connect to ${options.url ? new URL(options.url).host : 'the provider'} (code ${event.code}${event.reason ? `: ${event.reason}` : ''}).`,
          ),
        )
      } else if (!clean && !closing) {
        emit({
          type: 'error',
          error: new Error(
            `Connection closed with code ${event.code}${event.reason ? `: ${event.reason}` : ''}.`,
          ),
        })
      }
      settle()
    })
  })
}
