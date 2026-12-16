import {
  EventType,
  PROTOCOL_VERSION,
  getChunkRunId as getNormalizedChunkRunId,
  restoreInboundChunk,
  tanstackMetadata,
  uiMessagesToWire,
  withTanstackMetadata,
} from '@tanstack/ai/client'
import { ByokMissingError, isByokMissingBody } from '@tanstack/ai/byok'
import {
  createResponseStreamTextDecoder,
  getResponseStreamReader,
} from './response-stream'
import { parseSseDataLine } from './sse-utils'
import type {
  AnyClientTool,
  ModelMessage,
  RunAgentInput,
  RunAgentResumeItem,
  RunErrorEvent,
  SchemaInput,
  StreamChunk,
  UIMessage,
} from '@tanstack/ai/client'
import type { ChatFetcher, ChatPendingInterrupt } from './types'
import { normalizeMessagesDates } from './message-date-normalizer'

/**
 * Associates connect-wrapped chunks with the run they were produced under.
 * Content events (TEXT_MESSAGE_CONTENT, TOOL_CALL_*, …) carry no `runId` of
 * their own, so the connect wrapper stamps the caller's run id here. Lets
 * run-scoped consumers (e.g. clear-during-stream suppression) attribute those
 * otherwise-runless chunks to their originating request.
 */
const chunkRunIds = new WeakMap<StreamChunk, string>()

/**
 * Resolve a chunk's run id, preferring the value on the chunk itself
 * (RUN_STARTED / RUN_FINISHED / RUN_ERROR carry one) and falling back to the
 * run the connect wrapper stamped it with.
 */
export function getChunkRunId(chunk: StreamChunk): string | undefined {
  // Prefer the client's request run id (stamped in `chunkRunIds`) over a
  // provider-assigned `chunk.runId`. Interrupt continuation correlation needs
  // the client's run identity to win when a provider stamps its own id; for
  // resumable reconnect/join the two ids match, so precedence is moot there.
  const requestRunId = chunkRunIds.get(chunk)
  return requestRunId ?? getNormalizedChunkRunId(chunk)
}

/**
 * Thrown when an SSE/HTTP stream ends with a non-empty unterminated buffer.
 * Indicates the connection was cut mid-line (server crash, dropped TCP, proxy
 * timeout) so the partial content cannot be safely parsed.
 */
export class StreamTruncatedError extends Error {
  constructor() {
    super(
      'Stream ended with unterminated trailing data — connection was likely cut short.',
    )
    this.name = 'StreamTruncatedError'
  }
}

class StreamReadError extends Error {
  constructor(cause: unknown) {
    super('Stream response body read failed', { cause })
    this.name = 'StreamReadError'
  }
}

/**
 * Thrown when a durable (id-tagged) run's stream ends with no terminal event
 * and a reconnect makes no forward progress — the run cannot complete, so the
 * consumer must not be left silently hanging on a stream that just stops.
 */
export class DurableStreamIncompleteError extends Error {
  constructor() {
    super(
      'Durable run ended without a terminal event and could not resume — the run did not complete.',
    )
    this.name = 'DurableStreamIncompleteError'
  }
}

/**
 * Thrown when a durable run exceeds its reconnect ceiling. Bounds the
 * otherwise-unbounded reconnect loop so a flapping producer (or a proxy that
 * rolls the socket after every event) surfaces a failure instead of
 * reconnecting without end.
 */
export class StreamReconnectLimitError extends Error {
  constructor(attempts: number, budgetMs?: number) {
    super(
      budgetMs === undefined
        ? `Durable run exceeded its reconnect ceiling of ${attempts} attempts — giving up.`
        : `Durable run did not reconnect within its budget of ${budgetMs} ms (${attempts} attempts) — giving up.`,
    )
    this.name = 'StreamReconnectLimitError'
  }
}

/** HTTP statuses that a proxy or server sends while it restarts or sheds load. */
const TEMPORARY_HTTP_STATUSES = new Set([408, 429, 502, 503, 504])

/**
 * A non-2xx response. A reconnect retries it when the status is temporary
 * (408, 429, 502, 503, 504), and waits for its `Retry-After` when present.
 */
export class StreamHttpError extends Error {
  readonly retryAfterMs: number | undefined
  constructor(
    message: string,
    readonly status: number,
    retryAfter: string | null,
  ) {
    super(message)
    this.name = 'StreamHttpError'
    this.retryAfterMs = parseRetryAfterMs(retryAfter)
  }
}

/** `Retry-After` in seconds or as an HTTP date, in ms. */
function parseRetryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : undefined
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

function isTemporaryHttpError(error: unknown): error is StreamHttpError {
  return (
    error instanceof StreamHttpError &&
    TEMPORARY_HTTP_STATUSES.has(error.status)
  )
}

/**
 * Reconnect bounding for resumable streams. An exponential backoff with jitter
 * prevents a hot loop against the origin, and the ceiling (or the time budget)
 * bounds a pathologically failing run — but only counts CONSECUTIVE reconnects
 * that made no forward progress.
 *
 * A reconnect retries a dropped connection and a response with a temporary
 * status: 408, 429, 502, 503 or 504. Any other non-2xx status fails at once.
 */
export interface ReconnectOptions {
  /**
   * Ceiling on the number of CONSECUTIVE reconnects that deliver no new events,
   * before failing with {@link StreamReconnectLimitError}. The counter resets to
   * zero whenever a reconnect makes forward progress, so a healthy long run —
   * even one behind a proxy that rolls the socket after every event — never
   * approaches it; the ceiling only fires when the run is genuinely stuck
   * (reconnecting repeatedly without receiving anything new). Default 5, or no
   * ceiling when `budgetMs` is set.
   */
  maxAttempts?: number
  /**
   * Delay before the first reconnect, in ms. Each consecutive reconnect that
   * delivers nothing doubles it, up to `maxDelayMs`. Jitter takes each delay
   * from half of this value up to the full value. Default 250.
   */
  initialDelayMs?: number
  /**
   * Longest delay between reconnects, in ms. Also caps a `Retry-After` wait.
   * Default 5000.
   */
  maxDelayMs?: number
  /**
   * Total time, in ms, to keep reconnecting without new events, counted from
   * the first failed reconnect. When the next wait would go past it, the run
   * fails with {@link StreamReconnectLimitError}. Default: no budget.
   */
  budgetMs?: number
  /** @deprecated Use `initialDelayMs`. */
  delayMs?: number
}

interface ResolvedReconnectOptions {
  maxAttempts: number
  initialDelayMs: number
  maxDelayMs: number
  budgetMs: number | undefined
}

function resolveReconnectOptions(
  options: ReconnectOptions | undefined,
): ResolvedReconnectOptions {
  const budgetMs = options?.budgetMs
  const maxAttempts =
    options?.maxAttempts ?? (budgetMs === undefined ? 5 : Infinity)
  const initialDelayMs = options?.initialDelayMs ?? options?.delayMs ?? 250
  const maxDelayMs = options?.maxDelayMs ?? Math.max(5000, initialDelayMs)
  // Reject non-finite / negative bounds up front: a NaN or Infinity maxAttempts
  // would make the ceiling ineffective (unbounded reconnects), and a non-finite
  // delay would remove throttling. Fail loudly on misconfiguration.
  if (options?.maxAttempts !== undefined) {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 0) {
      throw new Error(
        `Invalid reconnect.maxAttempts: ${maxAttempts}. Must be a non-negative integer.`,
      )
    }
  }
  for (const [name, value] of [
    ['initialDelayMs', initialDelayMs],
    ['maxDelayMs', maxDelayMs],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(
        `Invalid reconnect.${name}: ${value}. Must be a non-negative finite number.`,
      )
    }
  }
  if (budgetMs !== undefined && (!Number.isFinite(budgetMs) || budgetMs <= 0)) {
    throw new Error(
      `Invalid reconnect.budgetMs: ${budgetMs}. Must be a positive finite number.`,
    )
  }
  return { maxAttempts, initialDelayMs, maxDelayMs, budgetMs }
}

/**
 * Reconnect bookkeeping shared by every resumable-stream driver: de-dupes
 * offsets, tracks the last acknowledged offset, honors the SSE empty-id reset
 * convention, and bounds consecutive no-progress reconnects behind a
 * throttling delay. Extracted out of {@link resumableStream} so a WebSocket
 * reconnect driver can reuse the exact same semantics.
 */
export interface ReconnectTracker {
  /** The most recently accepted (non-duplicate, non-empty) offset, if any. */
  readonly lastEventId: string | undefined
  /**
   * Record an incoming offset. Returns `'reset'` for an empty id (SSE's
   * resume-cursor reset — clears the de-dupe set and `lastEventId`),
   * `'duplicate'` for an already-seen id, and `'new'` otherwise (including
   * `undefined`, which is untracked — no offset to remember).
   */
  note: (id: string | undefined) => 'new' | 'duplicate' | 'reset'
  /**
   * Throttle before a reconnect attempt. Resets the no-progress counter when
   * `madeProgress` is true; otherwise increments it and throws
   * {@link StreamReconnectLimitError} once it exceeds the configured ceiling
   * or the next wait would go past the budget. `retryAfterMs` (from a
   * `Retry-After` header) replaces the backoff delay, capped at `maxDelayMs`.
   */
  waitBeforeReconnect: (
    madeProgress: boolean,
    signal?: AbortSignal,
    retryAfterMs?: number,
  ) => Promise<void>
}

/** Create a {@link ReconnectTracker} bound to the given reconnect bounds. */
const MAX_RECONNECT_SEEN_OFFSETS = 2048

export function createReconnectTracker(
  options?: ReconnectOptions,
): ReconnectTracker {
  const reconnect = resolveReconnectOptions(options)
  // Bound recent seen offsets with FIFO eviction so long-lived streams
  // never retain unbounded offset strings while covering replay overlap.
  const seen = new Set<string>()
  let lastEventId: string | undefined
  let reconnectAttempts = 0
  // When the current run of no-progress reconnects started, for `budgetMs`.
  let failingSince: number | undefined
  return {
    get lastEventId() {
      return lastEventId
    },
    note(id) {
      if (id === undefined) return 'new'
      if (id === '') {
        // SSE spec: an empty `id:` resets the resume cursor. Drop the last
        // offset and clear the de-dupe set; the chunk itself still delivers.
        lastEventId = undefined
        seen.clear()
        return 'reset'
      }
      if (seen.has(id)) return 'duplicate'
      if (seen.size >= MAX_RECONNECT_SEEN_OFFSETS) {
        const oldest = seen.values().next().value
        if (oldest !== undefined) seen.delete(oldest)
      }
      seen.add(id)
      lastEventId = id
      return 'new'
    },
    // Bound only CONSECUTIVE no-progress reconnects. A reconnect that made
    // forward progress resets the counter, so a healthy long run (even one
    // whose socket rolls after every event) never approaches the ceiling; it
    // fires only when the run is genuinely stuck — reconnecting repeatedly
    // with nothing new.
    async waitBeforeReconnect(madeProgress, signal, retryAfterMs) {
      if (madeProgress) {
        reconnectAttempts = 0
        failingSince = undefined
      } else {
        reconnectAttempts += 1
        failingSince ??= Date.now()
        if (reconnectAttempts > reconnect.maxAttempts) {
          throw new StreamReconnectLimitError(reconnect.maxAttempts)
        }
      }
      // Exponential backoff with jitter: a delay from half of the backoff up
      // to the full backoff, so a jittered delay is never longer.
      // A 0 start stays 0: after 1024 tries `0 * 2 ** 1024` is NaN, and a NaN
      // delay never reaches the budget.
      const backoff =
        reconnect.initialDelayMs === 0
          ? 0
          : Math.min(
              reconnect.maxDelayMs,
              reconnect.initialDelayMs *
                2 ** Math.max(0, reconnectAttempts - 1),
            )
      const delayMs =
        retryAfterMs === undefined
          ? backoff * (0.5 + Math.random() / 2)
          : Math.min(retryAfterMs, reconnect.maxDelayMs)
      if (
        reconnect.budgetMs !== undefined &&
        failingSince !== undefined &&
        Date.now() - failingSince + delayMs > reconnect.budgetMs
      ) {
        throw new StreamReconnectLimitError(
          reconnectAttempts - 1,
          reconnect.budgetMs,
        )
      }
      await abortableDelay(delayMs, signal)
    },
  }
}

/**
 * A signal that aborts when either one does. The client's signal (stop()) and
 * the user's own `options.signal` must both stop the request.
 */
function eitherSignal(
  a: AbortSignal | undefined,
  b: AbortSignal | undefined,
): AbortSignal | undefined {
  if (!a || !b) return a ?? b
  const { signal } = anySignal(a, b)
  requestSignals.set(a, signal)
  return signal
}

/**
 * The client's signal -> the signal its request follows. `send()` reads it,
 * so an abort of `options.signal` is a stop, not an end or an error.
 */
const requestSignals = new WeakMap<AbortSignal, AbortSignal>()

export function anySignal(
  a: AbortSignal,
  b: AbortSignal,
): { signal: AbortSignal; dispose?: () => void } {
  if (a.aborted || b.aborted) return { signal: a.aborted ? a : b }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([a, b]) }
  }
  // A shared signal can outlive many tool calls. Release both listeners
  // even when a tool finishes without either signal aborting.
  const controller = new AbortController()
  function dispose() {
    a.removeEventListener('abort', onAbort)
    b.removeEventListener('abort', onAbort)
  }
  function onAbort() {
    dispose()
    controller.abort(a.aborted ? a.reason : b.reason)
  }
  a.addEventListener('abort', onAbort)
  b.addEventListener('abort', onAbort)
  return { signal: controller.signal, dispose }
}

/** Resolve after `ms`, or immediately once `signal` aborts. Never rejects. */
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Merge custom headers into request headers
 */
function mergeHeaders(
  customHeaders?: Record<string, string> | Headers,
): Record<string, string> {
  if (!customHeaders) {
    return {}
  }
  if (customHeaders instanceof Headers) {
    const result: Record<string, string> = {}
    customHeaders.forEach((value, key) => {
      result[key] = value
    })
    return result
  }
  return customHeaders
}

/**
 * Request header carrying the client-chosen run id to a delivery-durability
 * sink. The durable log is then keyed by the SAME id the client already holds,
 * so a later join/resume can address the run without first reading back a
 * server-generated id. Sent as a header — NOT a query param — so the POST URL
 * stays byte-identical to a plain, non-durable request; a server that isn't
 * durable simply ignores the header. (The GET join path keeps `?runId` in the
 * query, since a GET has no body/handler contract to disturb.)
 */
const RUN_ID_HEADER = 'X-Run-Id'

function runIdHeader(runId: string): Record<string, string> {
  return { [RUN_ID_HEADER]: runId }
}

function withSearchParams(url: string, values: Record<string, string>): string {
  const hashIndex = url.indexOf('#')
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex)
  const withoutHash = hashIndex === -1 ? url : url.slice(0, hashIndex)
  const queryIndex = withoutHash.indexOf('?')
  const base =
    queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex)
  const search = new URLSearchParams(
    queryIndex === -1 ? '' : withoutHash.slice(queryIndex + 1),
  )
  for (const [key, value] of Object.entries(values)) search.set(key, value)
  const query = search.toString()
  return `${base}${query.length === 0 ? '' : `?${query}`}${hash}`
}

/**
 * Read lines from a stream (newline-delimited)
 */
async function* readStreamLines(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  abortSignal?: AbortSignal,
): AsyncGenerator<string> {
  try {
    const decoder = createResponseStreamTextDecoder()
    let buffer = ''

    while (!abortSignal?.aborted) {
      let result: ReadableStreamReadResult<Uint8Array>
      try {
        result = await reader.read()
      } catch (error) {
        if (abortSignal?.aborted) return
        throw new StreamReadError(error)
      }
      const { done, value } = result
      if (done) break

      const decoded = decoder.decode(value, { stream: true })
      if (!decoded) continue
      let searchFrom = buffer.length
      buffer += decoded
      let lineStart = 0
      let newlineIdx: number

      while ((newlineIdx = buffer.indexOf('\n', searchFrom)) !== -1) {
        const rawEnd =
          newlineIdx > lineStart && buffer.charCodeAt(newlineIdx - 1) === 13
            ? newlineIdx - 1
            : newlineIdx
        const line = buffer.slice(lineStart, rawEnd)
        lineStart = newlineIdx + 1
        searchFrom = lineStart
        if (line.trim()) {
          yield line
        }
      }
      if (lineStart > 0) {
        buffer = buffer.slice(lineStart)
      }
    }

    // Flush the decoder: a connection cut mid-multibyte-character leaves bytes
    // held inside the streaming TextDecoder. Draining them here (as U+FFFD)
    // makes the trailing-buffer check below see the incomplete tail and report
    // truncation instead of silently swallowing it.
    buffer += decoder.decode()

    // A non-empty trailing buffer means the connection was cut mid-line.
    // Surface this as an error so the chat client transitions to 'error'
    // state instead of silently presenting a partial stream as success.
    // Skip when the consumer aborted — a user-initiated stop() interrupting
    // mid-line is expected, not a truncation bug.
    if (buffer.trim() && !abortSignal?.aborted) {
      throw new StreamTruncatedError()
    }
  } finally {
    try {
      // Custom cancellation hooks must not delay errors or iterator return.
      void reader.cancel().catch(() => {})
    } catch {
      // Preserve the original error if cancellation throws synchronously.
    }
    reader.releaseLock()
  }
}

/** A parsed stream chunk paired with its adapter-owned delivery offset (if any). */
interface StreamEvent {
  chunk: StreamChunk
  id?: string
}

/**
 * Type guard for a durable NDJSON envelope `{ id, chunk }`. NDJSON has no
 * native event-id field, so durability rides the offset inside the payload.
 * A bare `StreamChunk` always has a top-level `type`, and the envelope never
 * does, so the two forms are unambiguous — a non-durable line stays bare.
 */
function isNdjsonEnvelope(
  value: unknown,
): value is { id: string; chunk: StreamChunk } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'chunk' in value &&
    'id' in value &&
    typeof (value as { id: unknown }).id === 'string' &&
    !('type' in value)
  )
}

/**
 * One JSON reply from a `toJsonResponse` / `resumeJsonResponse` route.
 * `done: false` means the run is still going; ask again from `offset`.
 */
interface JsonRunBody {
  chunks: Array<StreamChunk>
  offset?: string
  done: boolean
}

function isChunkLike(value: unknown): value is StreamChunk {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string'
  )
}

/** Type guard for a {@link JsonRunBody}. */
function isJsonRunBody(value: unknown): value is JsonRunBody {
  if (typeof value !== 'object' || value === null) return false
  const hasChunks =
    'chunks' in value &&
    Array.isArray(value.chunks) &&
    value.chunks.every(isChunkLike)
  const hasDone = 'done' in value && typeof value.done === 'boolean'
  const hasValidOffset =
    !('offset' in value) ||
    value.offset === undefined ||
    typeof value.offset === 'string'
  return hasChunks && hasDone && hasValidOffset
}

/**
 * Parse SSE-format lines into stream events, pairing each chunk with the `id:`
 * offset of the event it arrived on. Shared by the fetch- and XHR-backed SSE
 * adapters so both track delivery offsets identically.
 *
 * Accepts either `data: {...}` lines or bare JSON lines. Skips comments
 * starting with `:` (proxies and CDNs inject these as keepalives) and the
 * `event:` / `retry:` SSE control fields.
 *
 * A JSON parse failure throws — the consumer surfaces it as an error.
 */
async function* linesToSSEEvents(
  lines: AsyncIterable<string>,
): AsyncGenerator<StreamEvent> {
  let pendingId: string | undefined
  for await (const line of lines) {
    if (line === 'id' || line.startsWith('id:')) {
      // SSE spec: strip a single leading space after the colon, preserve the
      // rest verbatim so an opaque adapter offset round-trips exactly (do NOT
      // trim, which would mangle a legitimate offset). An empty value is kept as
      // '' and resets the resume cursor downstream (see resumableStream).
      const rawId = line === 'id' ? '' : line.slice(3)
      pendingId = rawId.startsWith(' ') ? rawId.slice(1) : rawId
      continue
    }
    // Assumes the durability wire emits one `id:` immediately followed by one
    // `data:` per event (both shipped sinks do). `pendingId` attaches to the
    // next data line and is cleared after it; blank-line event boundaries are
    // stripped upstream, so a hand-rolled server that emits an id-only event or
    // a persistent `id:` across events is not supported here.
    if (
      line.startsWith(':') ||
      line.startsWith('event:') ||
      line.startsWith('retry:')
    ) {
      continue
    }
    const data = parseSseDataLine(line)
    const chunk = restoreInboundChunk(JSON.parse(data) as StreamChunk)
    const id = pendingId
    pendingId = undefined
    yield { chunk, ...(id !== undefined ? { id } : {}) }
  }
}

/**
 * Parse NDJSON-format lines into stream events. Durable streams emit each line
 * as an `{ id, chunk }` envelope carrying the delivery offset; non-durable
 * streams emit bare chunks. Both are auto-detected (see {@link isNdjsonEnvelope}),
 * so an untagged stream behaves exactly as a plain single fetch used to.
 */
async function* linesToNdjsonEvents(
  lines: AsyncIterable<string>,
): AsyncGenerator<StreamEvent> {
  for await (const line of lines) {
    const parsed = JSON.parse(line) as unknown
    if (isNdjsonEnvelope(parsed)) {
      yield { chunk: restoreInboundChunk(parsed.chunk), id: parsed.id }
    } else {
      yield { chunk: restoreInboundChunk(parsed as StreamChunk) }
    }
  }
}

async function assertResponseOk(response: Response): Promise<void> {
  if (response.ok) return
  if (response.status === 401) {
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => null)
    if (isByokMissingBody(body)) {
      throw new ByokMissingError(body.error.provider)
    }
  }
  throw new StreamHttpError(
    `HTTP error! status: ${response.status} ${response.statusText}`,
    response.status,
    response.headers.get('retry-after'),
  )
}

function errorFromXhrStatus(xhr: XMLHttpRequest): Error {
  if (xhr.status === 401) {
    let parsed: unknown = null
    try {
      parsed = JSON.parse(xhr.responseText)
    } catch {
      parsed = null
    }
    if (isByokMissingBody(parsed)) {
      return new ByokMissingError(parsed.error.provider)
    }
  }
  return new StreamHttpError(
    `XHR error! status: ${xhr.status} ${xhr.statusText}`,
    xhr.status,
    xhr.getResponseHeader('retry-after'),
  )
}

function chatHydrationSearchParams(
  threadId: string,
  options?: ChatHydrateOptions,
): Record<string, string> {
  const values: Record<string, string> = { threadId }
  if (options?.limit !== undefined) {
    values.limit = String(options.limit)
  }
  if (options?.before !== undefined) {
    values.before = options.before
  }
  return values
}

function readChatHydrationPage(
  value: unknown,
): { truncated: false } | { truncated: true; cursor: string } {
  if (value === null || typeof value !== 'object') {
    return { truncated: false }
  }
  if (!('truncated' in value) || value.truncated !== true) {
    return { truncated: false }
  }
  if (
    !('cursor' in value) ||
    typeof value.cursor !== 'string' ||
    value.cursor === ''
  ) {
    return { truncated: false }
  }
  return { truncated: true, cursor: value.cursor }
}

/**
 * GET the hydration endpoint for a thread and parse its JSON `{ messages,
 * activeRun }` body. This is the transport-agnostic reconnect probe: keyed on
 * the STABLE thread id, it returns the stored transcript and — if a run is still
 * generating — a cursor the caller tails via `joinRun`. Shared by every fetch/
 * XHR adapter so the client never has to know which transport is in use.
 *
 * Pass `limit` / `before` to page. Old servers that omit `page` are treated as
 * a full list (`truncated: false`).
 */
async function fetchThreadHydration(
  fetchClient: typeof globalThis.fetch,
  url: string,
  headers: Record<string, string>,
  credentials: RequestCredentials,
  threadId: string,
  options?: ChatHydrateOptions,
): Promise<ChatHydrationResult> {
  const response = await fetchClient(
    withSearchParams(url, chatHydrationSearchParams(threadId, options)),
    {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers },
      credentials,
    },
  )
  await assertResponseOk(response)
  const data = (await response.json()) as {
    messages?: Array<UIMessage>
    activeRun?: { runId?: unknown } | null
    interrupts?: {
      runId?: unknown
      pending?: unknown
    } | null
    page?: unknown
  }
  const activeRun =
    data.activeRun && typeof data.activeRun.runId === 'string'
      ? { runId: data.activeRun.runId }
      : null
  const interrupts =
    data.interrupts &&
    typeof data.interrupts.runId === 'string' &&
    Array.isArray(data.interrupts.pending) &&
    data.interrupts.pending.length > 0
      ? {
          runId: data.interrupts.runId,
          pending: data.interrupts.pending as Array<ChatPendingInterrupt>,
        }
      : null
  return {
    messages: Array.isArray(data.messages)
      ? normalizeMessagesDates(data.messages)
      : [],
    activeRun,
    interrupts,
    page: readChatHydrationPage(data.page),
  }
}

/**
 * GET the hydration endpoint for a generation thread and parse its JSON
 * `{ resumeSnapshot, activeRun }` body. Mirrors {@link fetchThreadHydration} for
 * the generation clients: keyed on the stable thread id, it returns the last
 * generation's resume snapshot (re-validated client-side before adoption) and —
 * if a run is still generating — a cursor. Shared by every fetch/XHR adapter.
 */
async function fetchGenerationHydration(
  fetchClient: typeof globalThis.fetch,
  url: string,
  headers: Record<string, string>,
  credentials: RequestCredentials,
  threadId: string,
): Promise<GenerationHydrationResult> {
  const response = await fetchClient(withSearchParams(url, { threadId }), {
    method: 'GET',
    headers: { Accept: 'application/json', ...headers },
    credentials,
  })
  await assertResponseOk(response)
  const raw: unknown = await response.json()
  // A 200 carrying `null` is a legitimate hydration miss — the server has no
  // record for this thread — and reading `.activeRun` off `null` would throw.
  if (raw === null) {
    return { resumeSnapshot: null, activeRun: null }
  }
  // Any OTHER non-object body is a broken endpoint, not an empty thread.
  // Reporting it as a miss would present a misconfigured route as a fresh
  // thread; the client surfaces this through its own error channel instead.
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      `Generation hydration expected a JSON object from ${url}, received ${Array.isArray(raw) ? 'an array' : typeof raw}.`,
    )
  }
  const data = raw as {
    resumeSnapshot?: GenerationHydrationResult['resumeSnapshot']
    activeRun?: { runId?: unknown } | null
  }
  const activeRun =
    data.activeRun && typeof data.activeRun.runId === 'string'
      ? { runId: data.activeRun.runId }
      : null
  return {
    resumeSnapshot: data.resumeSnapshot ?? null,
    activeRun,
  }
}

/** Yield SSE stream events (chunk + offset) from a fetch Response body. */
async function* responseToSSEEvents(
  response: Response,
  abortSignal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  await assertResponseOk(response)
  const reader = getResponseStreamReader(response)
  try {
    const decoder = createResponseStreamTextDecoder()
    let buffer = ''
    let pendingId: string | undefined

    while (!abortSignal?.aborted) {
      let result: ReadableStreamReadResult<Uint8Array>
      try {
        result = await reader.read()
      } catch (error) {
        if (abortSignal?.aborted) return
        throw new StreamReadError(error)
      }
      const { done, value } = result
      if (done) break

      const decoded = decoder.decode(value, { stream: true })
      if (!decoded) continue
      let searchFrom = buffer.length
      buffer += decoded
      let lineStart = 0
      let newlineIdx: number

      while ((newlineIdx = buffer.indexOf('\n', searchFrom)) !== -1) {
        const rawEnd =
          newlineIdx > lineStart && buffer.charCodeAt(newlineIdx - 1) === 13
            ? newlineIdx - 1
            : newlineIdx
        const line = buffer.slice(lineStart, rawEnd)
        lineStart = newlineIdx + 1
        searchFrom = lineStart
        if (!line.trim()) continue

        if (line === 'id' || line.startsWith('id:')) {
          const rawId = line === 'id' ? '' : line.slice(3)
          pendingId = rawId.startsWith(' ') ? rawId.slice(1) : rawId
          continue
        }
        if (
          line.startsWith(':') ||
          line.startsWith('event:') ||
          line.startsWith('retry:')
        ) {
          continue
        }
        const data = parseSseDataLine(line)
        const chunk = restoreInboundChunk(JSON.parse(data) as StreamChunk)
        const id = pendingId
        pendingId = undefined
        yield id !== undefined ? { chunk, id } : { chunk }
      }
      if (lineStart > 0) {
        buffer = buffer.slice(lineStart)
      }
    }

    buffer += decoder.decode()
    if (buffer.trim() && !abortSignal?.aborted) {
      throw new StreamTruncatedError()
    }
  } finally {
    try {
      void reader.cancel().catch(() => {})
    } catch {
      // Preserve the original error if cancellation throws synchronously.
    }
    reader.releaseLock()
  }
}

/** Yield NDJSON stream events (chunk + offset) from a fetch Response body. */
async function* responseToNdjsonEvents(
  response: Response,
  abortSignal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  await assertResponseOk(response)
  const reader = getResponseStreamReader(response)
  yield* linesToNdjsonEvents(readStreamLines(reader, abortSignal))
}

async function* responseToSSEChunks(
  response: Response,
  abortSignal?: AbortSignal,
): AsyncGenerator<StreamChunk> {
  for await (const { chunk } of responseToSSEEvents(response, abortSignal)) {
    yield chunk
  }
}

/**
 * A re-issuable event source. Given extra headers (a `Last-Event-ID` on a
 * reconnect) and an abort signal, it opens the transport and yields stream
 * events. {@link resumableStream} calls it once per attempt, so each call MUST
 * open a fresh underlying request (a new fetch or a new XHR).
 */
type StreamEventSource = (
  extraHeaders: Record<string, string>,
  abortSignal?: AbortSignal,
) => AsyncIterable<StreamEvent> | Promise<AsyncIterable<StreamEvent>>

/**
 * Build a fetch-backed {@link StreamEventSource}. `parseResponse` decodes the
 * body into events (SSE or NDJSON) — the reconnect engine is identical for both.
 */
function fetchEventSource(
  fetchClient: typeof globalThis.fetch,
  url: string,
  requestInit: RequestInit,
  parseResponse: (
    response: Response,
    abortSignal?: AbortSignal,
  ) => AsyncIterable<StreamEvent>,
): StreamEventSource {
  return async (extraHeaders, abortSignal) => {
    let response: Response
    try {
      response = await fetchClient(url, {
        ...requestInit,
        headers: {
          ...(requestInit.headers as Record<string, string> | undefined),
          ...extraHeaders,
        },
        ...(abortSignal ? { signal: abortSignal } : {}),
      })
    } catch (error) {
      // A fetch REJECTION (device offline, DNS blip, connection refused) is a
      // recoverable transport failure, not a fatal one — surface it as
      // StreamReadError so resumableStream retries from the last offset, mirroring
      // the XHR path (whose onerror wraps the same way). On a genuine abort this
      // wraps the AbortError too, but that's harmless: resumableStream checks
      // `abortSignal.aborted` first and returns, so the wrapped error's type is
      // never inspected. Without an offset (initial connect / non-durable), it
      // still surfaces as a hard failure.
      throw new StreamReadError(error)
    }
    return parseResponse(response, abortSignal)
  }
}

/**
 * Drive a {@link StreamEventSource} with native-style resumability. Each event's
 * adapter-owned delivery offset (its `id`) is remembered; if the connection
 * drops or ends before a terminal event, the source is re-opened with a
 * `Last-Event-ID` header so the server replays strictly after the last offset.
 * Already-seen offsets are de-duped, so an overlapping replay is safe.
 *
 * When the server does NOT tag events (no durability), no offset is ever seen,
 * so no reconnect happens — behaviour is identical to a plain single request.
 * This engine is transport-agnostic: fetch/XHR × SSE/NDJSON all share it, the
 * only difference being the {@link StreamEventSource} they pass in.
 */
/**
 * True when a chunk ends the durable stream. An intermediate `tool_calls`
 * `RUN_FINISHED` without an interrupt or loop stop continues in a later model
 * turn, so a clean transport drop after it must still reconnect.
 */
function isTerminalStreamChunk(chunk: StreamChunk): boolean {
  if (chunk.type === 'RUN_ERROR') return true
  if (chunk.type !== 'RUN_FINISHED') return false
  if (chunk.outcome?.type === 'interrupt') return true
  const tanstack = tanstackMetadata(chunk)
  if (tanstack?.loopStopped === true) return true
  const extra = chunk as StreamChunk & { finishReason?: unknown }
  const finishReason =
    extra.finishReason !== undefined
      ? extra.finishReason
      : tanstack?.finishReason
  return finishReason !== 'tool_calls'
}

async function* resumableStream(
  openEventSource: StreamEventSource,
  abortSignal?: AbortSignal,
  reconnectOptions?: ReconnectOptions,
): AsyncGenerator<StreamChunk> {
  const tracker = createReconnectTracker(reconnectOptions)

  for (;;) {
    if (abortSignal?.aborted) return
    const extraHeaders: Record<string, string> =
      tracker.lastEventId !== undefined
        ? { 'Last-Event-ID': tracker.lastEventId }
        : {}

    let sawTerminal = false
    let progressed = false
    try {
      for await (const { chunk, id } of await openEventSource(
        extraHeaders,
        abortSignal,
      )) {
        if (tracker.note(id) === 'duplicate') continue
        progressed = true
        if (isTerminalStreamChunk(chunk)) {
          sawTerminal = true
        }
        yield chunk
        // Do NOT stop on a terminal mid-source: an agent loop emits one
        // RUN_STARTED/RUN_FINISHED pair PER turn, so a tool-calling run carries
        // several RUN_FINISHED events before the run is truly done. Returning on
        // the first one would drop every subsequent turn (the tool result and
        // the final answer). Instead, drain the event source to its natural end
        // — the server closes the response only when the run is actually
        // complete — and use `sawTerminal` below to decide done-vs-reconnect.
      }
    } catch (error) {
      if (abortSignal?.aborted) return
      // A transport drop is resumable once we hold an offset — retry from it,
      // even if THIS attempt made no new progress. A caught-up run whose parked
      // long-poll socket drops (or a proxy that drops just after replaying the
      // de-duped overlap) is transient, not fatal; the consecutive-no-progress
      // ceiling in waitBeforeReconnect already bounds a genuinely stuck flapper,
      // so a per-attempt progress requirement here would only convert
      // recoverable drops into hard failures on flaky (mobile/edge) networks.
      // Without an offset (a non-durable stream), surface the failure. A
      // temporary status (a proxy while the server restarts) is a drop too.
      if (
        (error instanceof StreamTruncatedError ||
          error instanceof StreamReadError ||
          isTemporaryHttpError(error)) &&
        tracker.lastEventId !== undefined
      ) {
        await tracker.waitBeforeReconnect(
          progressed,
          abortSignal,
          isTemporaryHttpError(error) ? error.retryAfterMs : undefined,
        )
        continue
      }
      throw error
    }

    if (abortSignal?.aborted) return

    // The source ended after delivering a terminal event: the run is genuinely
    // finished (for an agentic run this is the LAST turn's terminal, since we no
    // longer stop on intermediate ones). Stop — reconnecting a durable run here
    // would re-open past the final offset and see an empty window.
    if (sawTerminal) return

    if (tracker.lastEventId !== undefined) {
      // A durable (id-tagged) run.
      if (progressed) {
        // Clean end WITHOUT a terminal event but we advanced — the producer is
        // still going (or the socket rolled over). Reconnect from the last
        // offset (backing off to avoid a hot loop against the origin). Progress
        // resets the no-progress ceiling.
        await tracker.waitBeforeReconnect(true, abortSignal)
        continue
      }
      // Ended without a terminal event AND made no forward progress on this
      // pass: the run cannot complete. Surface an error rather than returning
      // silently, which would leave the consumer with neither a terminal event
      // nor a failure.
      //
      // Invariant this relies on: a durable transport must never surface an
      // empty long-poll window as a CLEAN end while the producer is still
      // alive. Both shipped backends honor it — memoryStream parks until data
      // or completion, and durableStream keeps one continuous response across
      // windows — so this fires only on a genuinely complete-but-unterminated
      // log. A custom StreamDurability transport that ends a response empty
      // mid-run would trip this; keep the response open until data or terminal.
      throw new DurableStreamIncompleteError()
    }

    // A non-durable (untagged) stream that ended cleanly. Legitimate — the
    // upper layer synthesizes a terminal event. Stop.
    return
  }
}

/**
 * Per-send context provided by the chat client to the connection adapter.
 * The adapter combines this with serialized messages to build a full
 * AG-UI `RunAgentInput` payload.
 */
export interface RunAgentInputContext {
  threadId: string
  runId: string
  parentRunId?: string
  /** AG-UI interrupt resume entries returned to the server on a follow-up run. */
  resume?: Array<RunAgentResumeItem>
  /** Client-declared tools to advertise in the request payload. */
  clientTools?: Array<{
    name: string
    description: string
    parameters: unknown
  }>
  /** Arbitrary user-controlled passthrough data. */
  forwardedProps?: Record<string, unknown>
  /** Extra request headers for this run (e.g. BYOK keys). POST only. */
  headers?: Record<string, string>
  /** The chat config of this run. See {@link ChatRunConfig}. */
  config?: ChatRunConfig
}

/**
 * The chat config that the client gives the connection, so an adapter needs
 * no copy of it. `connect` gets it as `runContext.config`, and `joinRun` gets
 * it as its third argument. Fields are only added, never removed.
 */
export interface ChatRunConfig {
  /** The chat `threadId`. */
  threadId: string
  /** The client tools, as passed to `useChat({ tools })`. */
  tools: ReadonlyArray<AnyClientTool>
  /** The schema passed to `useChat({ outputSchema })`. */
  outputSchema?: SchemaInput
}

export interface ConnectConnectionAdapter {
  /**
   * Connect and return an async iterable of StreamChunks.
   */
  connect: (
    messages: Array<UIMessage> | Array<ModelMessage>,
    data: Record<string, any> | undefined,
    abortSignal: AbortSignal | undefined,
    runContext: RunAgentInputContext,
  ) => AsyncIterable<StreamChunk>
  /**
   * Optional. Ask the server to cancel a run. `ChatClient.stop()` calls it
   * (best effort, not awaited) for the run that it stops. Other aborts, such
   * as an unmount, do not call it, so a durable run keeps going for them.
   * `fetchServerSentEvents` and `fetchHttpStream` provide it when you set
   * `cancelUrl`.
   */
  cancelRun?: (run: { runId: string; threadId: string }) => Promise<void>
  /**
   * Fetch server-driven hydration for a generation `threadId`: the last
   * generation's resume snapshot, plus a cursor to a run still generating if
   * one exists. The generation client calls this itself on mount when
   * `persistence: true` (no loader/prop) and repaints the snapshot — it never
   * auto-starts a run. Read-only JSON GET (`?threadId`), so it is
   * transport-agnostic. Optional and feature-detected exactly like the chat
   * `hydrate` handler.
   */
  hydrateGeneration?: (threadId: string) => Promise<GenerationHydrationResult>
  /**
   * Re-attach to a run that is still generating and replay it from the start
   * (read-only `?offset=-1&runId` against the delivery-durability log). The
   * generation client tails this on mount when hydration reports a run still in
   * flight, so a dropped connection or a full reload finishes the generation in
   * place — the same durability replay the chat client uses. Optional and
   * feature-detected; present on `fetchServerSentEvents` / `fetchHttpStream`.
   */
  joinRun?: (
    runId: string,
    abortSignal?: AbortSignal,
    config?: ChatRunConfig,
  ) => AsyncIterable<StreamChunk>
  /**
   * Fetch server-driven hydration for a chat `threadId`: the stored transcript
   * plus a cursor to an in-flight run and any pending interrupts. The chat
   * client calls this itself on mount when `persistence: true` (no loader/prop)
   * and repaints it — it never auto-sends. Read-only JSON GET (`?threadId`), so
   * it is transport-agnostic. Optional and feature-detected; present on
   * `fetchServerSentEvents` / `fetchHttpStream`, and on `stream()` /
   * `rpcStream()` when supplied via {@link StreamConnectionHandlers}.
   */
  hydrate?: (
    threadId: string,
    options?: ChatHydrateOptions,
  ) => Promise<ChatHydrationResult>
}

/**
 * Server-resolved hydration for a generation thread. `resumeSnapshot` is the
 * last generation's lightweight snapshot (validated client-side before it is
 * adopted); `activeRun` is a cursor to a run still generating for the thread
 * (or `null`).
 *
 * Field-for-field compatible with `@tanstack/ai-persistence`'s
 * `ReconstructedGeneration` (the body `reconstructGeneration` returns) — the
 * client never imports that package, so this is a structural contract, not a
 * shared type. Two deliberate widenings on this side: `schemaVersion` is
 * optional (the server always writes `1`, but a hand-written fixture need not),
 * and `status` also admits `'idle'`, which the server's mapper never emits.
 * Only a client-local snapshot reaches it, when `stop()` retires a cancelled
 * run.
 */
export interface GenerationHydrationResult {
  resumeSnapshot: {
    schemaVersion?: 1
    resumeState: { threadId: string; runId: string } | null
    status: 'idle' | 'running' | 'complete' | 'error'
    result?: unknown
    error?: { message: string; code?: string }
    activity?: string
  } | null
  activeRun: { runId: string } | null
}

/**
 * Optional paging for a chat hydrate GET.
 * Omit both fields to load the full thread.
 */
export interface ChatHydrateOptions {
  limit?: number
  before?: string
}

/**
 * Server-resolved hydration for a thread. `messages` is the stored transcript;
 * `activeRun` is a cursor to a run still generating for the thread (or `null`).
 * Keyed on the STABLE thread id — the client never handles a run id, so a turn
 * that spans several runs (interrupt/tool continuations) reconnects correctly.
 *
 * `page` is additive. Old servers omit it; treat that as a full list
 * (`truncated: false`).
 */
export interface ChatHydrationResult {
  messages: Array<UIMessage>
  activeRun: { runId: string } | null
  /**
   * Pending human-in-the-loop interrupts for the thread and the run they paused,
   * so a reload (or another device) re-prompts the approval from the server. The
   * client restores them exactly as a persisted resume snapshot would.
   */
  interrupts: {
    runId: string
    pending: Array<ChatPendingInterrupt>
  } | null
  /**
   * Every wait of the thread, also one with no interrupt, for example a
   * question that a tool asks. A harness server sends the `pendingWaits` of
   * its snapshot. Old servers omit it.
   */
  pendingWaits?: Array<unknown>
  /**
   * Whether this window is a slice of a longer thread.
   * `cursor` is set when `truncated` is true and is sent back as `before`.
   */
  page?: { truncated: false } | { truncated: true; cursor: string }
}

/**
 * A {@link ConnectConnectionAdapter} that also supports joining an existing run
 * (a second tab, or re-attaching after a full reload) via `joinRun`, replaying
 * the ordered stream from the start off the server's delivery-durability sink.
 */
export interface ResumableConnectConnectionAdapter extends ConnectConnectionAdapter {
  /**
   * Join an in-flight or finished run by id, replaying from the start
   * (`?offset=-1`). Read-only — sends no messages.
   */
  joinRun: (
    runId: string,
    abortSignal?: AbortSignal,
    config?: ChatRunConfig,
  ) => AsyncIterable<StreamChunk>
  /**
   * Fetch server-authoritative hydration for `threadId`: the stored transcript,
   * and a cursor to an in-flight run if one exists. The client calls this itself
   * on mount (no loader/prop), then tails `activeRun` via `joinRun`. Read-only
   * JSON GET (`?threadId`), so it is transport-agnostic regardless of how the
   * delivery stream is served.
   */
  hydrate?: (
    threadId: string,
    options?: ChatHydrateOptions,
  ) => Promise<ChatHydrationResult>
}

export interface SubscribeConnectionAdapter {
  /**
   * Subscribe to stream chunks.
   */
  subscribe: (abortSignal?: AbortSignal) => AsyncIterable<StreamChunk>
  /**
   * Send a request; chunks arrive through subscribe().
   */
  send: (
    messages: Array<UIMessage> | Array<ModelMessage>,
    data: Record<string, any> | undefined,
    abortSignal: AbortSignal | undefined,
    runContext: RunAgentInputContext,
  ) => Promise<void>
  /** See {@link ConnectConnectionAdapter.cancelRun}. */
  cancelRun?: (run: { runId: string; threadId: string }) => Promise<void>
  /**
   * Re-attach to an existing run by id, replaying its stream from the start off
   * the server's delivery-durability sink. Present only when the underlying
   * connection is resumable (a `ResumableConnectConnectionAdapter`). Used to
   * rejoin an in-flight run after a full page reload.
   */
  joinRun?: (
    runId: string,
    abortSignal?: AbortSignal,
    config?: ChatRunConfig,
  ) => AsyncIterable<StreamChunk>
  /**
   * Server-authoritative hydration for a thread (transcript + in-flight-run
   * cursor). Present only when the underlying connection supports it. The client
   * calls it on mount to re-hydrate without any app-side loader or prop.
   */
  hydrate?: (
    threadId: string,
    options?: ChatHydrateOptions,
  ) => Promise<ChatHydrationResult>
}

/**
 * Connection adapter union.
 * Provide either `connect`, or `subscribe` + `send`.
 */
export type ConnectionAdapter =
  | ConnectConnectionAdapter
  | SubscribeConnectionAdapter

/**
 * Normalize a ConnectionAdapter to subscribe/send operations.
 *
 * If a connection provides native subscribe/send, that mode is used.
 * Otherwise, connect() is wrapped using an async queue.
 */
export function normalizeConnectionAdapter(
  connection: ConnectionAdapter | undefined,
): SubscribeConnectionAdapter {
  if (!connection) {
    throw new Error('Connection adapter is required')
  }

  const hasConnect = 'connect' in connection
  const hasSubscribe = 'subscribe' in connection
  const hasSend = 'send' in connection

  if (hasConnect && (hasSubscribe || hasSend)) {
    throw new Error(
      'Connection adapter must provide either connect or both subscribe and send, not both modes',
    )
  }

  if (hasSubscribe && hasSend) {
    const joinRun = (connection as SubscribeConnectionAdapter).joinRun?.bind(
      connection,
    )
    const hydrate = (connection as SubscribeConnectionAdapter).hydrate?.bind(
      connection,
    )
    const cancelRun = connection.cancelRun?.bind(connection)
    return {
      subscribe: connection.subscribe.bind(connection),
      send: connection.send.bind(connection),
      ...(joinRun ? { joinRun } : {}),
      ...(hydrate ? { hydrate } : {}),
      ...(cancelRun ? { cancelRun } : {}),
    }
  }

  if (!hasConnect) {
    throw new Error(
      'Connection adapter must provide either connect or both subscribe and send',
    )
  }

  // connect() wrapper
  let activeBuffer: Array<StreamChunk> = []
  let activeBufferHead = 0
  let activeWaiters: Array<(chunk: StreamChunk | null) => void> = []
  let activeWaitersHead = 0
  let activeSubscriber: typeof activeWaiters | undefined
  const idleWaiters: Array<() => boolean> = []

  const flushIdleWaiters = () => {
    if (idleWaiters.length === 0) return
    const toCheck = idleWaiters.splice(0)
    for (const check of toCheck) {
      if (!check()) {
        idleWaiters.push(check)
      }
    }
  }

  function push(chunk: StreamChunk, runId?: string): void {
    if (runId) {
      chunkRunIds.set(chunk, runId)
    }
    if (activeWaitersHead < activeWaiters.length) {
      const waiter = activeWaiters[activeWaitersHead++]
      if (activeWaitersHead >= activeWaiters.length) {
        activeWaiters.length = 0
        activeWaitersHead = 0
      }
      waiter?.(chunk)
    } else {
      activeBuffer.push(chunk)
    }
  }

  async function waitUntilSubscriberIdle(
    abortSignal?: AbortSignal,
  ): Promise<void> {
    // Idle means the subscriber is waiting for the next chunk, so the
    // previous chunk has left processIncomingChunk. Empty waiters with an
    // empty buffer is in-flight delivery, not idle.
    const isIdle = () =>
      activeSubscriber !== activeWaiters ||
      (activeBufferHead >= activeBuffer.length &&
        (activeWaitersHead < activeWaiters.length ||
          Boolean(abortSignal?.aborted)))
    if (isIdle()) return
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        const idx = idleWaiters.indexOf(checkAndResolve)
        if (idx !== -1) idleWaiters.splice(idx, 1)
        resolve()
      }
      const checkAndResolve = () => {
        if (isIdle()) {
          abortSignal?.removeEventListener('abort', onAbort)
          resolve()
          return true
        }
        return false
      }
      idleWaiters.push(checkAndResolve)
      abortSignal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  return {
    subscribe(abortSignal?: AbortSignal): AsyncIterable<StreamChunk> {
      // Transfer ownership to the latest subscriber so only one active
      // subscribe() call receives chunks from the shared connect-wrapper queue.
      const myBuffer: Array<StreamChunk> = activeBuffer.splice(activeBufferHead)
      activeBufferHead = 0
      const myWaiters: Array<(chunk: StreamChunk | null) => void> = []
      let myBufferHead = 0
      activeBuffer = myBuffer
      activeWaiters = myWaiters
      activeWaitersHead = 0
      flushIdleWaiters()

      return (async function* () {
        activeSubscriber = myWaiters
        const onAbort = () => {
          while (myWaiters.length > 0) {
            const waiter = myWaiters.pop()
            waiter?.(null)
          }
          flushIdleWaiters()
        }
        abortSignal?.addEventListener('abort', onAbort, { once: true })
        try {
          while (!abortSignal?.aborted) {
            let chunk: StreamChunk | null
            if (myBufferHead < myBuffer.length) {
              chunk = myBuffer[myBufferHead++] ?? null
              if (myBuffer === activeBuffer) {
                activeBufferHead = myBufferHead
              }
              if (myBufferHead >= myBuffer.length) {
                myBuffer.length = 0
                myBufferHead = 0
                if (myBuffer === activeBuffer) {
                  activeBufferHead = 0
                }
              }
            } else {
              chunk = await new Promise<StreamChunk | null>((resolve) => {
                myWaiters.push(resolve)
                if (myWaiters === activeWaiters) {
                  flushIdleWaiters()
                }
              })
            }
            if (chunk !== null) yield chunk
          }
        } finally {
          abortSignal?.removeEventListener('abort', onAbort)
          if (activeSubscriber === myWaiters) {
            activeSubscriber = undefined
            flushIdleWaiters()
          }
        }
      })()
    },
    async send(messages, data, abortSignal, runContext) {
      let hasTerminalEvent = false
      let upstreamThreadId: string | undefined
      let upstreamRunId: string | undefined
      const aborted = () =>
        abortSignal?.aborted === true ||
        (abortSignal !== undefined &&
          requestSignals.get(abortSignal)?.aborted === true)
      try {
        const stream = connection.connect(
          messages,
          data,
          abortSignal,
          runContext,
        )
        for await (const chunk of stream) {
          if ('threadId' in chunk && typeof chunk.threadId === 'string') {
            upstreamThreadId = chunk.threadId
          }
          if ('runId' in chunk && typeof chunk.runId === 'string') {
            upstreamRunId = chunk.runId
          }
          if (chunk.type === 'RUN_FINISHED' || chunk.type === 'RUN_ERROR') {
            hasTerminalEvent = true
          }
          push(chunk, runContext.runId)
        }

        // If the connect stream ended cleanly without a terminal event,
        // synthesize RUN_FINISHED so request-scoped consumers can complete.
        // The event payload may carry an upstream/provider runId when one was
        // observed, but stamp the caller's request runId so getChunkRunId()
        // correlates to activeRunIds / currentRunId (same as real stream chunks).
        // Only the user's `options.signal` aborted: end like the client's own
        // stop(), which rejects with an AbortError.
        if (aborted() && !abortSignal?.aborted) {
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
        }
        if (!aborted() && !hasTerminalEvent) {
          push(
            withTanstackMetadata(
              {
                type: EventType.RUN_FINISHED,
                threadId: upstreamThreadId ?? runContext.threadId,
                runId: upstreamRunId ?? runContext.runId,
                timestamp: Date.now(),
              },
              { finishReason: 'stop', model: 'connect-wrapper' },
            ) as StreamChunk,
            runContext.runId,
          )
        }
      } catch (err) {
        if (!aborted() && !hasTerminalEvent) {
          const message =
            err instanceof Error ? err.message : 'Unknown error in connect()'
          const synthetic: RunErrorEvent = {
            type: EventType.RUN_ERROR,
            threadId: upstreamThreadId ?? runContext.threadId,
            runId: upstreamRunId ?? runContext.runId,
            timestamp: Date.now(),
            message,
          }
          push(synthetic, runContext.runId)
        }
        throw err
      }
      await waitUntilSubscriberIdle(abortSignal)
    },
    ...(connection.cancelRun
      ? { cancelRun: connection.cancelRun.bind(connection) }
      : {}),
    // Expose joinRun only when the underlying connection is resumable. Require
    // a real function — `'joinRun' in connection` is true for
    // `{ joinRun: undefined }`, which would wrap a non-callable and throw on
    // rehydration rejoin.
    ...(typeof (connection as ResumableConnectConnectionAdapter).joinRun ===
    'function'
      ? {
          joinRun: (
            runId: string,
            abortSignal?: AbortSignal,
            config?: ChatRunConfig,
          ) =>
            (connection as ResumableConnectConnectionAdapter).joinRun(
              runId,
              abortSignal,
              config,
            ),
        }
      : {}),
    ...(() => {
      // Capture under the typeof guard so `hydrate` narrows to the function type
      // (no non-null assertion). Present only when the connection supports it.
      const hydrate = (connection as ResumableConnectConnectionAdapter).hydrate
      return typeof hydrate === 'function'
        ? {
            hydrate: (threadId: string, options?: ChatHydrateOptions) =>
              hydrate(threadId, options),
          }
        : {}
    })(),
  }
}

/**
 * Options for fetch-based connection adapters
 */
export interface FetchConnectionOptions {
  headers?: Record<string, string> | Headers
  credentials?: RequestCredentials
  signal?: AbortSignal
  body?: Record<string, any>
  fetchClient?: typeof globalThis.fetch
  /** Bounding for resumable-SSE reconnection (throttle delay + attempt ceiling). */
  reconnect?: ReconnectOptions
  /**
   * Opt in to server cancel. `ChatClient.stop()` then sends
   * `POST cancelUrl` with the JSON body `{ runId, threadId }` and the same
   * `headers` and `credentials`. Your route aborts the run.
   */
  cancelUrl?: string | (() => string)
}

/** How long the cancel POST from `stop()` can take before it is aborted. */
const CANCEL_RUN_TIMEOUT_MS = 10_000

/**
 * `cancelRun` for the fetch adapters. Present only when `cancelUrl` can be
 * set: a static options object with `cancelUrl`, or an options function
 * (resolved on `stop()`; it does nothing when it returns no `cancelUrl`).
 */
function fetchCancelRun(
  options:
    | FetchConnectionOptions
    | (() => FetchConnectionOptions | Promise<FetchConnectionOptions>),
): Pick<ConnectConnectionAdapter, 'cancelRun'> {
  if (typeof options !== 'function' && options.cancelUrl === undefined) {
    return {}
  }
  return {
    async cancelRun({ runId, threadId }) {
      const resolved = typeof options === 'function' ? await options() : options
      const { cancelUrl } = resolved
      if (cancelUrl === undefined) return
      const response = await (resolved.fetchClient ?? fetch)(
        typeof cancelUrl === 'function' ? cancelUrl() : cancelUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...mergeHeaders(resolved.headers),
          },
          body: JSON.stringify({ runId, threadId }),
          credentials: resolved.credentials || 'same-origin',
          // `stop()` does not wait for this request. The deadline stops a
          // `cancelUrl` that never answers from holding a connection.
          signal: AbortSignal.timeout(CANCEL_RUN_TIMEOUT_MS),
        },
      )
      if (!response.ok) {
        throw new Error(`Run cancel failed with status ${response.status}`)
      }
    },
  }
}

/**
 * Options for XHR-based connection adapters.
 */
export interface XhrConnectionOptions {
  headers?: Record<string, string> | Headers
  withCredentials?: boolean
  signal?: AbortSignal
  body?: Record<string, any>
  xhrFactory?: () => XMLHttpRequest
  /** Bounding for resumable reconnection (throttle delay + attempt ceiling). */
  reconnect?: ReconnectOptions
}

type ResolvedConnectionOptions = Pick<
  FetchConnectionOptions,
  'body' | 'headers'
>

/**
 * The server owns the app metadata of a tool result. A tool result that the
 * client sends back keeps only the reserved `tanstack` key.
 * ponytail: local, because the React Native client graph may import only
 * @tanstack/ai/client, which does not export the metadata helpers.
 */
function withReservedMetadataOnly<
  T extends { metadata?: Record<string, unknown> },
>(row: T) {
  const { metadata, ...rest } = row
  const tanstack = metadata?.tanstack
  return tanstack === undefined ? rest : { ...rest, metadata: { tanstack } }
}

/**
 * Removes the app metadata of tool results from the UIMessages that a
 * `ChatFetcher` or a `stream()` factory gets. Same rule as the wire rows of a connection adapter.
 */
function hasOnlyTanstackMetadata(
  metadata: Record<string, unknown> | undefined,
): boolean {
  if (metadata === undefined) return true
  const keys = Object.keys(metadata)
  return keys.length === 0 || (keys.length === 1 && keys[0] === 'tanstack')
}

function withoutAppResultMetadata(
  messages: Array<UIMessage>,
): Array<UIMessage> {
  let nextMessages: Array<UIMessage> | null = null
  for (let mi = 0; mi < messages.length; mi++) {
    const message = messages[mi]
    if (!message) continue
    const parts = message.parts
    let nextParts: Array<UIMessage['parts'][number]> | null = null
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi]
      if (!part) continue
      let nextPart = part
      if (part.type === 'tool-result') {
        if (!hasOnlyTanstackMetadata(part.metadata)) {
          nextPart = withReservedMetadataOnly(part)
        }
      } else if (part.type === 'subagent') {
        const cleanedChild = withoutAppResultMetadata(part.subagent.messages)
        if (cleanedChild !== part.subagent.messages) {
          nextPart = {
            ...part,
            subagent: {
              ...part.subagent,
              messages: cleanedChild,
            },
          }
        }
      } else if (part.type === 'tool-call' && 'resultMetadata' in part) {
        const { resultMetadata: _ignored, ...rest } = part
        nextPart = rest
      }
      if (nextPart !== part) {
        if (!nextParts) nextParts = parts.slice()
        nextParts[pi] = nextPart
      }
    }
    if (nextParts) {
      if (!nextMessages) nextMessages = messages.slice()
      nextMessages[mi] = { ...message, parts: nextParts }
    }
  }
  return nextMessages ?? messages
}

/** ChatClient sends UIMessages. A caller can still pass ModelMessages. */
function isUIMessageList(
  messages: Array<UIMessage> | Array<ModelMessage>,
): messages is Array<UIMessage> {
  return messages.every((message) => 'parts' in message)
}

/** The messages that a `stream()` or `rpcStream()` callback gets, without app result metadata. */
function withoutAppMessageMetadata(
  messages: Array<UIMessage> | Array<ModelMessage>,
) {
  if (isUIMessageList(messages)) {
    return withoutAppResultMetadata(messages)
  }
  let nextRows: Array<ModelMessage> | null = null
  for (let i = 0; i < messages.length; i++) {
    const row = messages[i]
    if (row && row.role === 'tool' && !hasOnlyTanstackMetadata(row.metadata)) {
      if (!nextRows) nextRows = messages.slice()
      nextRows[i] = withReservedMetadataOnly(row)
    }
  }
  return nextRows ?? messages
}

function buildRunAgentInputBody(
  messages: Array<UIMessage> | Array<ModelMessage>,
  data: Record<string, any> | undefined,
  runContext: RunAgentInputContext | undefined,
  options: ResolvedConnectionOptions,
): RunAgentInput {
  // Precedence (later spreads win): static adapter `body` is the base,
  // overridden by `runContext.forwardedProps`, overridden by per-message `data`.
  if (!runContext) {
    throw new Error(
      'Connection adapter: connect() and send() need a run context with a threadId. ChatClient and the generation clients pass one. Pass it when you call the adapter yourself.',
    )
  }
  // Server snapshots also use uiMessagesToWire and keep all the metadata,
  // so the strip is done here. Activity rows go out as given: ChatClient
  // sends only decided `sandbox.approval` rows, which carry the user's
  // decision to the server.
  const wireMessages = uiMessagesToWire(messages, {
    includeActivity: true,
  })
  for (let i = 0; i < wireMessages.length; i++) {
    const row = wireMessages[i]
    if (row && row.role === 'tool' && !hasOnlyTanstackMetadata(row.metadata)) {
      wireMessages[i] = withReservedMetadataOnly(row)
    }
  }
  const forwardedProps = {
    ...options.body,
    ...runContext.forwardedProps,
    ...data,
  }

  return {
    threadId: runContext.threadId,
    runId: runContext.runId,
    protocolVersion: PROTOCOL_VERSION,
    ...(runContext.parentRunId !== undefined && {
      parentRunId: runContext.parentRunId,
    }),
    ...(runContext.resume !== undefined && { resume: runContext.resume }),
    state: {},
    messages: wireMessages,
    tools: runContext.clientTools ?? [],
    context: [],
    forwardedProps,
  }
}

/**
 * Create a Server-Sent Events connection adapter
 *
 * @param url - The API endpoint URL (or a function that returns the URL)
 * @param options - Fetch options (headers, credentials, body, etc.) or a function that returns options (can be async)
 * @returns A connection adapter for SSE streams
 *
 * @example
 * ```typescript
 * // Static URL
 * const connection = fetchServerSentEvents('/api/chat');
 *
 * // Dynamic URL
 * const connection = fetchServerSentEvents(() => `/api/chat?user=${userId}`);
 *
 * // With options
 * const connection = fetchServerSentEvents('/api/chat', {
 *   headers: { 'Authorization': 'Bearer token' }
 * });
 *
 * // With dynamic options
 * const connection = fetchServerSentEvents('/api/chat', () => ({
 *   headers: { 'Authorization': `Bearer ${getToken()}` }
 * }));
 *
 * // With additional body data
 * const connection = fetchServerSentEvents('/api/chat', async () => ({
 *   body: {
 *     provider: 'openai',
 *     model: 'gpt-5.5',
 *   }
 * }));
 * ```
 */
export function fetchServerSentEvents(
  url: string | (() => string),
  options:
    | FetchConnectionOptions
    | (() => FetchConnectionOptions | Promise<FetchConnectionOptions>) = {},
): ResumableConnectConnectionAdapter {
  return {
    ...fetchCancelRun(options),
    async *connect(messages, data, abortSignal, runContext) {
      // Resolve URL and options if they are functions
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options

      const requestHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        ...mergeHeaders(resolvedOptions.headers),
        ...mergeHeaders(runContext.headers),
        ...runIdHeader(runContext.runId),
      }

      // Build AG-UI RunAgentInput payload.
      //
      // Precedence (later spreads win): static adapter `body` is the base,
      // overridden by `runContext.forwardedProps` (the
      // forwardedProps option), overridden by per-message `data` passed
      // to `connection.send`. Runtime values win over static config —
      // this matches the documented "forwardedProps wins" semantic.
      const requestBody = buildRunAgentInputBody(
        messages,
        data,
        runContext,
        resolvedOptions,
      )

      const fetchClient = resolvedOptions.fetchClient ?? fetch
      // `RequestInit.signal` is typed `AbortSignal | null` (no `undefined`
      // under `exactOptionalPropertyTypes`), so spread it conditionally
      // rather than passing `undefined` explicitly.
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)
      // POST URL is byte-identical to a plain request; the run id (when set)
      // rides in the X-Run-Id header so durability can key the log by it
      // without changing the request URL existing clients rely on.
      const requestUrl = resolvedUrl

      // Resumable SSE: if the server tags events with `id:` offsets (delivery
      // durability), a dropped/rolled-over connection auto-reconnects with a
      // `Last-Event-ID` header and de-dupes the replayed prefix. With no tags,
      // this is a single plain fetch.
      yield* resumableStream(
        fetchEventSource(
          fetchClient,
          requestUrl,
          {
            method: 'POST',
            headers: requestHeaders,
            body: JSON.stringify(requestBody),
            credentials: resolvedOptions.credentials || 'same-origin',
          },
          responseToSSEEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async *joinRun(runId, abortSignal) {
      // Read an in-flight or finished run from the start. `?offset=-1` tells the
      // server's delivery-durability sink to replay from the beginning; `runId`
      // identifies which run. This is a read-only GET — no messages are sent.
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options

      const joinUrl = withSearchParams(resolvedUrl, {
        offset: '-1',
        runId,
      })

      const requestHeaders: Record<string, string> = {
        ...mergeHeaders(resolvedOptions.headers),
      }
      const fetchClient = resolvedOptions.fetchClient ?? fetch
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)

      yield* resumableStream(
        fetchEventSource(
          fetchClient,
          joinUrl,
          {
            method: 'GET',
            headers: requestHeaders,
            credentials: resolvedOptions.credentials || 'same-origin',
          },
          responseToSSEEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async hydrate(threadId, hydrateOptions) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      return fetchThreadHydration(
        resolvedOptions.fetchClient ?? fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.credentials || 'same-origin',
        threadId,
        hydrateOptions,
      )
    },
    async hydrateGeneration(threadId) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      return fetchGenerationHydration(
        resolvedOptions.fetchClient ?? fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.credentials || 'same-origin',
        threadId,
      )
    },
  }
}

/**
 * Create an HTTP streaming connection adapter (for raw streaming without SSE format)
 *
 * @param url - The API endpoint URL (or a function that returns the URL)
 * @param options - Fetch options (headers, credentials, body, etc.) or a function that returns options (can be async)
 * @returns A connection adapter for HTTP streams
 *
 * @example
 * ```typescript
 * // Static URL
 * const connection = fetchHttpStream('/api/chat');
 *
 * // Dynamic URL
 * const connection = fetchHttpStream(() => `/api/chat?user=${userId}`);
 *
 * // With options
 * const connection = fetchHttpStream('/api/chat', {
 *   headers: { 'Authorization': 'Bearer token' }
 * });
 *
 * // With dynamic options
 * const connection = fetchHttpStream('/api/chat', () => ({
 *   headers: { 'Authorization': `Bearer ${getToken()}` }
 * }));
 *
 * // With additional body data
 * const connection = fetchHttpStream('/api/chat', async () => ({
 *   body: {
 *     provider: 'openai',
 *     model: 'gpt-5.5',
 *   }
 * }));
 * ```
 */
export function fetchHttpStream(
  url: string | (() => string),
  options:
    | FetchConnectionOptions
    | (() => FetchConnectionOptions | Promise<FetchConnectionOptions>) = {},
): ResumableConnectConnectionAdapter {
  return {
    ...fetchCancelRun(options),
    async *connect(messages, data, abortSignal, runContext) {
      // Resolve URL and options if they are functions
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options

      const requestHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        ...mergeHeaders(resolvedOptions.headers),
        ...mergeHeaders(runContext.headers),
        ...runIdHeader(runContext.runId),
      }

      // Build AG-UI RunAgentInput payload.
      //
      // Precedence (later spreads win): static adapter `body` is the base,
      // overridden by `runContext.forwardedProps` (the
      // forwardedProps option), overridden by per-message `data` passed
      // to `connection.send`. Runtime values win over static config —
      // this matches the documented "forwardedProps wins" semantic.
      const requestBody = buildRunAgentInputBody(
        messages,
        data,
        runContext,
        resolvedOptions,
      )

      const fetchClient = resolvedOptions.fetchClient ?? fetch
      // `RequestInit.signal` is typed `AbortSignal | null` (no `undefined`
      // under `exactOptionalPropertyTypes`), so spread it conditionally
      // rather than passing `undefined` explicitly.
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)
      // POST URL is byte-identical to a plain request; the run id (when set)
      // rides in the X-Run-Id header so durability can key the log by it
      // without changing the request URL existing clients rely on.
      const requestUrl = resolvedUrl

      // Resumable NDJSON: if the server envelopes each line with an
      // `{ id, chunk }` offset (delivery durability), a dropped/rolled-over
      // connection auto-reconnects with a `Last-Event-ID` header and de-dupes
      // the replayed prefix. With bare lines (no durability), this is a single
      // plain fetch — identical to before.
      yield* resumableStream(
        fetchEventSource(
          fetchClient,
          requestUrl,
          {
            method: 'POST',
            headers: requestHeaders,
            body: JSON.stringify(requestBody),
            credentials: resolvedOptions.credentials || 'same-origin',
          },
          responseToNdjsonEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async *joinRun(runId, abortSignal) {
      // Read an in-flight or finished run from the start. `?offset=-1` tells the
      // server's delivery-durability sink to replay from the beginning; `runId`
      // identifies which run. This is a read-only GET — no messages are sent.
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options

      const joinUrl = withSearchParams(resolvedUrl, { offset: '-1', runId })
      const requestHeaders: Record<string, string> = {
        ...mergeHeaders(resolvedOptions.headers),
      }
      const fetchClient = resolvedOptions.fetchClient ?? fetch
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)

      yield* resumableStream(
        fetchEventSource(
          fetchClient,
          joinUrl,
          {
            method: 'GET',
            headers: requestHeaders,
            credentials: resolvedOptions.credentials || 'same-origin',
          },
          responseToNdjsonEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async hydrate(threadId, hydrateOptions) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      return fetchThreadHydration(
        resolvedOptions.fetchClient ?? fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.credentials || 'same-origin',
        threadId,
        hydrateOptions,
      )
    },
    async hydrateGeneration(threadId) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      return fetchGenerationHydration(
        resolvedOptions.fetchClient ?? fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.credentials || 'same-origin',
        threadId,
      )
    },
  }
}

/**
 * Options for {@link fetchJson}.
 */
export interface FetchJsonOptions extends FetchConnectionOptions {
  /** Delay between follow-up requests while the server says done: false. Default 250. */
  pollIntervalMs?: number
}

/**
 * Send one request and read its {@link JsonRunBody}. A fetch rejection or a
 * body read failure is a transport drop (`StreamReadError`); a non-2xx status,
 * a non-JSON body, or a bad shape is a hard failure.
 */
async function requestJsonRunBody(
  fetchClient: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
) {
  let response: Response
  try {
    response = await fetchClient(url, init)
  } catch (error) {
    throw new StreamReadError(error)
  }
  await assertResponseOk(response)
  let text: string
  try {
    text = await response.text()
  } catch (error) {
    throw new StreamReadError(error)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    const contentType = response.headers.get('content-type') ?? 'none'
    throw new Error(
      `fetchJson expected a JSON body from ${url}, but the response is not JSON (content-type: ${contentType}).`,
    )
  }
  if (!isJsonRunBody(parsed)) {
    throw new Error(
      `fetchJson expected a { chunks, done, offset? } body from ${url}.`,
    )
  }
  return parsed
}

interface JsonRunPollOptions {
  fetchClient: typeof globalThis.fetch
  url: string
  runId: string
  /** Headers and credentials for the follow-up GETs. */
  getInit: RequestInit
  signal: AbortSignal | undefined
  pollIntervalMs: number
  reconnect: ReconnectOptions | undefined
}

/**
 * GET the run from `offset`. A GET is read-only, so a transport drop is
 * retried with the same bounds as a resumable stream reconnect.
 */
async function getJsonRunBody(options: JsonRunPollOptions, offset: string) {
  const url = withSearchParams(options.url, { runId: options.runId, offset })
  const tracker = createReconnectTracker(options.reconnect)
  for (;;) {
    try {
      return await requestJsonRunBody(options.fetchClient, url, options.getInit)
    } catch (error) {
      const isTransportDrop =
        (error instanceof StreamReadError || isTemporaryHttpError(error)) &&
        !options.signal?.aborted
      if (!isTransportDrop) throw error
      await tracker.waitBeforeReconnect(
        false,
        options.signal,
        isTemporaryHttpError(error) ? error.retryAfterMs : undefined,
      )
      if (options.signal?.aborted) throw error
    }
  }
}

/**
 * Yield the chunks of each JSON reply in order. While the server says
 * `done: false`, wait `pollIntervalMs` and GET the rest from `offset`. Each
 * reply only holds chunks after the requested offset, so nothing repeats. An
 * abort ends the loop quietly with no further request.
 */
async function* pollJsonRun(
  options: JsonRunPollOptions,
  firstReply: () => Promise<JsonRunBody>,
) {
  const { signal } = options
  let nextReply = firstReply
  for (;;) {
    let body: JsonRunBody
    try {
      body = await nextReply()
    } catch (error) {
      if (signal?.aborted) return
      throw error
    }
    for (const chunk of body.chunks) yield restoreInboundChunk(chunk)
    if (body.done) return
    const offset = body.offset
    if (offset === undefined) {
      throw new Error(
        `fetchJson got done: false without an offset from ${options.url}, so it cannot ask for the rest of the run.`,
      )
    }
    await abortableDelay(options.pollIntervalMs, signal)
    if (signal?.aborted) return
    nextReply = () => getJsonRunBody(options, offset)
  }
}

/**
 * Create a connection adapter for a server that replies with one JSON body
 * per request (`toJsonResponse` / `resumeJsonResponse`) instead of a stream.
 *
 * The run arrives as `{ chunks, offset?, done }`. While `done` is false, the
 * adapter waits `pollIntervalMs` and asks for the rest with
 * `GET url?runId=<id>&offset=<offset>`. A failed follow-up GET is retried with
 * the `reconnect` bounds. A failed first POST is not retried.
 *
 * @param url - The API endpoint URL (or a function that returns the URL)
 * @param options - Fetch options (headers, credentials, body, pollIntervalMs, etc.) or a function that returns options (can be async)
 * @returns A connection adapter for JSON replies
 *
 * @example
 * ```typescript
 * // Static URL
 * const connection = fetchJson('/api/chat');
 *
 * // With options
 * const connection = fetchJson('/api/chat', {
 *   headers: { 'Authorization': `Bearer ${getToken()}` },
 *   pollIntervalMs: 500,
 * });
 * ```
 */
export function fetchJson(
  url: string | (() => string),
  options:
    | FetchJsonOptions
    | (() => FetchJsonOptions | Promise<FetchJsonOptions>) = {},
): ResumableConnectConnectionAdapter {
  function toPollOptions(
    resolvedUrl: string,
    resolvedOptions: FetchJsonOptions,
    runId: string,
    abortSignal: AbortSignal | undefined,
  ) {
    const signal = eitherSignal(abortSignal, resolvedOptions.signal)
    return {
      fetchClient: resolvedOptions.fetchClient ?? fetch,
      url: resolvedUrl,
      runId,
      getInit: {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...mergeHeaders(resolvedOptions.headers),
        },
        credentials: resolvedOptions.credentials || 'same-origin',
        ...(signal ? { signal } : {}),
      },
      signal,
      pollIntervalMs: resolvedOptions.pollIntervalMs ?? 250,
      reconnect: resolvedOptions.reconnect,
    }
  }

  return {
    async *connect(messages, data, abortSignal, runContext) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      // Same RunAgentInput body as fetchHttpStream. Follow-up GETs use the
      // body's run id, so they address the run this POST started.
      const requestBody = buildRunAgentInputBody(
        messages,
        data,
        runContext,
        resolvedOptions,
      )
      const pollOptions = toPollOptions(
        resolvedUrl,
        resolvedOptions,
        requestBody.runId,
        abortSignal,
      )
      const postInit: RequestInit = {
        ...pollOptions.getInit,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...mergeHeaders(resolvedOptions.headers),
          ...mergeHeaders(runContext.headers),
          ...runIdHeader(runContext.runId),
        },
        body: JSON.stringify(requestBody),
      }
      // The first POST is never retried: there is no offset yet, and a retry
      // could start the run twice.
      yield* pollJsonRun(pollOptions, () =>
        requestJsonRunBody(pollOptions.fetchClient, resolvedUrl, postInit),
      )
    },
    async *joinRun(runId, abortSignal) {
      // Read the run from the start: `offset=-1` replays the durable log.
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      const pollOptions = toPollOptions(
        resolvedUrl,
        resolvedOptions,
        runId,
        abortSignal,
      )
      yield* pollJsonRun(pollOptions, () => getJsonRunBody(pollOptions, '-1'))
    },
    async hydrate(threadId, hydrateOptions) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      return fetchThreadHydration(
        resolvedOptions.fetchClient ?? fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.credentials || 'same-origin',
        threadId,
        hydrateOptions,
      )
    },
    async hydrateGeneration(threadId) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      return fetchGenerationHydration(
        resolvedOptions.fetchClient ?? fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.credentials || 'same-origin',
        threadId,
      )
    },
  }
}

type XhrConnectionOptionsResolver =
  | XhrConnectionOptions
  | (() => XhrConnectionOptions | Promise<XhrConnectionOptions>)

function createDefaultXMLHttpRequest(): XMLHttpRequest {
  if (typeof globalThis.XMLHttpRequest !== 'function') {
    throw new Error('XMLHttpRequest is not available in this runtime')
  }

  return new globalThis.XMLHttpRequest()
}

function cleanupXhr(
  xhr: XMLHttpRequest,
  abortSignal: AbortSignal | undefined,
  onAbort: (() => void) | undefined,
): void {
  xhr.onprogress = null
  xhr.onload = null
  xhr.onerror = null
  xhr.onabort = null
  xhr.onloadend = null

  if (abortSignal && onAbort) {
    abortSignal.removeEventListener('abort', onAbort)
  }
}

function readXhrLines(
  xhr: XMLHttpRequest,
  abortSignal?: AbortSignal,
): AsyncGenerator<string> {
  let offset = 0
  let buffer = ''
  const lines: Array<string> = []
  let linesHead = 0
  const waiters: Array<() => void> = []
  let waitersHead = 0
  let done = false
  let aborted = false
  let error: unknown
  let onAbort: (() => void) | undefined

  const wake = () => {
    if (waitersHead < waiters.length) {
      const waiter = waiters[waitersHead++]
      if (waitersHead >= waiters.length) {
        waiters.length = 0
        waitersHead = 0
      }
      waiter?.()
    }
  }

  const enqueueDelta = () => {
    if (xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 300)) {
      error = errorFromXhrStatus(xhr)
      done = true
      return
    }

    const responseText = xhr.responseText
    if (responseText.length <= offset) {
      return
    }

    const slice = responseText.slice(offset)
    offset = responseText.length
    let searchFrom = buffer.length
    buffer += slice
    let lineStart = 0
    let newlineIdx: number

    while ((newlineIdx = buffer.indexOf('\n', searchFrom)) !== -1) {
      const rawEnd =
        newlineIdx > lineStart && buffer.charCodeAt(newlineIdx - 1) === 13
          ? newlineIdx - 1
          : newlineIdx
      const line = buffer.slice(lineStart, rawEnd)
      lineStart = newlineIdx + 1
      searchFrom = lineStart
      if (line.trim()) {
        lines.push(line)
      }
    }
    if (lineStart > 0) {
      buffer = buffer.slice(lineStart)
    }
  }

  const finish = () => {
    enqueueDelta()
    // Tolerate a transient status === 0 (matches enqueueDelta): a real non-2xx
    // is an error, but status 0 here is not — treat the trailing buffer as a
    // truncation check instead of fabricating a bogus "status: 0" error.
    if (xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 300)) {
      error = errorFromXhrStatus(xhr)
    } else if (buffer.trim() && !aborted) {
      error = new StreamTruncatedError()
    }
    done = true
    wake()
  }

  xhr.onprogress = () => {
    enqueueDelta()
    wake()
  }
  xhr.onload = finish
  xhr.onerror = () => {
    // Surface as StreamReadError so a durable (id-tagged) run whose socket
    // drops mid-stream is eligible for auto-reconnect, matching the fetch path.
    // A non-durable run has no offset, so resumableStream rethrows it as-is.
    error = new StreamReadError(new Error('XHR request failed'))
    done = true
    wake()
  }
  xhr.onabort = () => {
    aborted = true
    done = true
    wake()
  }
  xhr.onloadend = () => {
    if (!done) {
      finish()
    }
  }

  if (abortSignal) {
    onAbort = () => {
      aborted = true
      xhr.abort()
    }
    if (abortSignal.aborted) {
      onAbort()
    } else {
      abortSignal.addEventListener('abort', onAbort, { once: true })
    }
  }

  return (async function* () {
    try {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      while (true) {
        if (linesHead < lines.length) {
          const line = lines[linesHead++]
          if (linesHead >= lines.length) {
            lines.length = 0
            linesHead = 0
          }
          if (line !== undefined) {
            yield line
          }
          continue
        }

        if (error) {
          throw error
        }

        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (done || abortSignal?.aborted) {
          return
        }

        await new Promise<void>((resolve) => {
          waiters.push(resolve)
        })
      }
    } finally {
      cleanupXhr(xhr, abortSignal, onAbort)
    }
  })()
}

interface ConfiguredXhrRequest {
  xhr: XMLHttpRequest
  body: string | null
}

function createConfiguredXhrRequest(
  url: string,
  options: XhrConnectionOptions,
  messages: Array<UIMessage> | Array<ModelMessage>,
  data: Record<string, any> | undefined,
  runContext: RunAgentInputContext | undefined,
  method: string = 'POST',
  extraHeaders: Record<string, string> = {},
): ConfiguredXhrRequest {
  const xhr = options.xhrFactory?.() ?? createDefaultXMLHttpRequest()
  xhr.open(method, url)
  if (options.withCredentials !== undefined) {
    xhr.withCredentials = options.withCredentials
  }

  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...mergeHeaders(options.headers),
    ...mergeHeaders(runContext?.headers),
    // Client-chosen run id for durability (POST only; the GET join carries it
    // in the query instead).
    ...(runContext ? runIdHeader(runContext.runId) : {}),
    // Reconnect offset (`Last-Event-ID`) wins over static headers.
    ...extraHeaders,
  }

  for (const [name, value] of Object.entries(requestHeaders)) {
    xhr.setRequestHeader(name, value)
  }

  // A read-only join is a bodyless GET; a run POSTs the RunAgentInput payload.
  const body =
    method === 'GET'
      ? null
      : JSON.stringify(
          buildRunAgentInputBody(messages, data, runContext, options),
        )

  return { xhr, body }
}

/**
 * Build an XHR-backed {@link StreamEventSource}. `parseLines` decodes the raw
 * newline-delimited body into events (SSE or NDJSON); the reconnect engine is
 * shared with the fetch adapters. A fresh XHR is opened per attempt, so a
 * `Last-Event-ID` reconnect header (via `extraHeaders`) is applied at open time.
 */
function xhrEventSource(
  url: string,
  options: XhrConnectionOptions,
  method: string,
  messages: Array<UIMessage> | Array<ModelMessage>,
  data: Record<string, any> | undefined,
  runContext: RunAgentInputContext | undefined,
  parseLines: (lines: AsyncIterable<string>) => AsyncIterable<StreamEvent>,
): StreamEventSource {
  return async function* (extraHeaders, abortSignal) {
    const request = createConfiguredXhrRequest(
      url,
      options,
      messages,
      data,
      runContext,
      method,
      extraHeaders,
    )
    const lines = readXhrLines(request.xhr, abortSignal)
    if (abortSignal?.aborted) {
      await lines.next()
      return
    }
    request.xhr.send(request.body)
    try {
      yield* parseLines(lines)
    } finally {
      // Tear the socket down on an early exit (terminal reached or reconnect
      // break) so late bytes stop downloading. When the abort signal fired,
      // `readXhrLines` already aborted — skip here to avoid a double abort().
      if (!abortSignal?.aborted) request.xhr.abort()
    }
  }
}

/**
 * Create an XMLHttpRequest-backed Server-Sent Events connection adapter.
 *
 * Resumable: against a durable (`id:`-tagged) server response, a dropped socket
 * auto-reconnects with `Last-Event-ID` and de-dupes the replayed prefix, and
 * `joinRun` attaches to an existing run from the start. A non-durable response
 * is a single plain request, exactly as before.
 */
export function xhrServerSentEvents(
  url: string | (() => string),
  options: XhrConnectionOptionsResolver = {},
): ResumableConnectConnectionAdapter {
  return {
    async *connect(messages, data, abortSignal, runContext) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)
      // POST URL is byte-identical to a plain request; the run id (when set)
      // rides in the X-Run-Id header so durability can key the log by it
      // without changing the request URL existing clients rely on.
      const requestUrl = resolvedUrl
      yield* resumableStream(
        xhrEventSource(
          requestUrl,
          resolvedOptions,
          'POST',
          messages,
          data,
          runContext,
          linesToSSEEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async *joinRun(runId, abortSignal) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)
      const joinUrl = withSearchParams(resolvedUrl, { offset: '-1', runId })
      yield* resumableStream(
        xhrEventSource(
          joinUrl,
          resolvedOptions,
          'GET',
          [],
          undefined,
          undefined,
          linesToSSEEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async hydrate(threadId, hydrateOptions) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      // Hydration is a non-streaming JSON GET, so fetch is fine even for the
      // XHR-backed streaming adapter.
      return fetchThreadHydration(
        fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.withCredentials ? 'include' : 'same-origin',
        threadId,
        hydrateOptions,
      )
    },
    async hydrateGeneration(threadId) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      // Hydration is a non-streaming JSON GET, so fetch is fine even for the
      // XHR-backed streaming adapter.
      return fetchGenerationHydration(
        fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.withCredentials ? 'include' : 'same-origin',
        threadId,
      )
    },
  }
}

/**
 * Create an XMLHttpRequest-backed newline-delimited JSON stream adapter.
 *
 * Resumable: against a durable (envelope-tagged) server response, a dropped
 * socket auto-reconnects with `Last-Event-ID` and de-dupes the replayed prefix,
 * and `joinRun` attaches to an existing run from the start. A non-durable
 * (bare-line) response is a single plain request, exactly as before.
 */
export function xhrHttpStream(
  url: string | (() => string),
  options: XhrConnectionOptionsResolver = {},
): ResumableConnectConnectionAdapter {
  return {
    async *connect(messages, data, abortSignal, runContext) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)
      // POST URL is byte-identical to a plain request; the run id (when set)
      // rides in the X-Run-Id header so durability can key the log by it
      // without changing the request URL existing clients rely on.
      const requestUrl = resolvedUrl
      yield* resumableStream(
        xhrEventSource(
          requestUrl,
          resolvedOptions,
          'POST',
          messages,
          data,
          runContext,
          linesToNdjsonEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async *joinRun(runId, abortSignal) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      const signal = eitherSignal(abortSignal, resolvedOptions.signal)
      const joinUrl = withSearchParams(resolvedUrl, { offset: '-1', runId })
      yield* resumableStream(
        xhrEventSource(
          joinUrl,
          resolvedOptions,
          'GET',
          [],
          undefined,
          undefined,
          linesToNdjsonEvents,
        ),
        signal,
        resolvedOptions.reconnect,
      )
    },
    async hydrate(threadId, hydrateOptions) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      // Hydration is a non-streaming JSON GET, so fetch is fine even for the
      // XHR-backed streaming adapter.
      return fetchThreadHydration(
        fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.withCredentials ? 'include' : 'same-origin',
        threadId,
        hydrateOptions,
      )
    },
    async hydrateGeneration(threadId) {
      const resolvedUrl = typeof url === 'function' ? url() : url
      const resolvedOptions =
        typeof options === 'function' ? await options() : options
      // Hydration is a non-streaming JSON GET, so fetch is fine even for the
      // XHR-backed streaming adapter.
      return fetchGenerationHydration(
        fetch,
        resolvedUrl,
        mergeHeaders(resolvedOptions.headers),
        resolvedOptions.withCredentials ? 'include' : 'same-origin',
        threadId,
      )
    },
  }
}

export interface WebSocketConnectionOptions {
  protocols?: string | Array<string>
  body?: Record<string, unknown>
  reconnect?: ReconnectOptions
  /** Override the WebSocket implementation (tests / non-browser runtimes). */
  WebSocketImpl?: typeof WebSocket
}

function runIdQuery(url: string, runId: string): string {
  return withSearchParams(url, { runId })
}

function isPingFrame(parsed: unknown): boolean {
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    (parsed as { type?: unknown }).type === 'ping'
  )
}

/** A subscribe() consumer's registration: receives chunks or a fatal error. */
interface WebSocketChunkSink {
  push: (chunk: StreamChunk) => void
  fail: (error: unknown) => void
}

/**
 * A push→pull bridge from socket callbacks to an async iterable: chunks queue
 * until the consumer pulls, a recorded failure rejects the iterator, and
 * `end()` (or the abort signal) finishes it cleanly. Shared by `webSocket()`'s
 * `subscribe()` and `joinRun()`.
 */
function createChunkPipe(
  abortSignal: AbortSignal | undefined,
  onFinally: () => void,
): {
  push: (chunk: StreamChunk) => void
  fail: (error: unknown) => void
  end: () => void
  iterable: AsyncIterable<StreamChunk>
} {
  const queue: Array<StreamChunk> = []
  let queueHead = 0
  const waiters: Array<(c: StreamChunk | null) => void> = []
  let waitersHead = 0
  let failure: unknown
  let ended = false
  const shiftWaiter = () => {
    if (waitersHead >= waiters.length) return undefined
    const w = waiters[waitersHead++]
    if (waitersHead >= waiters.length) {
      waiters.length = 0
      waitersHead = 0
    }
    return w
  }
  const wake = () => shiftWaiter()?.(null)
  const push = (chunk: StreamChunk) => {
    const w = shiftWaiter()
    if (w) w(chunk)
    else queue.push(chunk)
  }
  const fail = (error: unknown) => {
    failure = error
    wake()
  }
  const end = () => {
    ended = true
    wake()
  }
  const onAbort = () => wake()
  abortSignal?.addEventListener('abort', onAbort)
  const iterable = (async function* () {
    try {
      while (!abortSignal?.aborted) {
        // Drain buffered chunks before ever awaiting a new promise — a
        // fatal drop that lands while chunks are still queued (fail()
        // finds no pending waiter, since the consumer hasn't caught up
        // to its buffer yet) must not be lost.
        if (queueHead < queue.length) {
          const buffered = queue[queueHead++]
          if (queueHead >= queue.length) {
            queue.length = 0
            queueHead = 0
          }
          if (buffered !== undefined) {
            yield buffered
          }
          continue
        }
        // Buffer exhausted: surface a failure recorded while we were
        // draining, rather than awaiting a promise that will never
        // resolve (the connection is dead — no future push/fail).
        if (failure !== undefined) throw failure
        if (ended) return
        const chunk = await new Promise<StreamChunk | null>((r) =>
          waiters.push(r),
        )
        // The wait resolved because fail() woke us — surface the error
        // instead of treating the null sentinel as a clean end. TS narrows
        // `failure` to `undefined` from the check above and doesn't know
        // the `fail()` closure can reassign it while we were awaiting —
        // this check is very much still reachable.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (failure !== undefined) throw failure
        if (chunk === null) return
        yield chunk
      }
    } finally {
      abortSignal?.removeEventListener('abort', onAbort)
      onFinally()
    }
  })()
  return { push, fail, end, iterable }
}

/**
 * The send()-driven run currently owning auto-reconnect for a `webSocket()`
 * connection: reconnect is scoped to the run `send()` is driving, so a drop
 * with no established run is surfaced to subscribers rather than auto-resumed.
 */
interface WebSocketRunSession {
  runId: string | undefined
  readonly tracker: ReconnectTracker
  sawTerminal: boolean
  /** Made forward progress (a new, non-duplicate chunk) since the last (re)connect. */
  progressed: boolean
  signal: AbortSignal | undefined
}

/**
 * Full-duplex, conversation-scoped WebSocket connection adapter. Pairs with the
 * server `toWebSocketResponse` / `toWebSocketStream`. `send()` writes a
 * RunAgentInput frame; `subscribe()` yields inbound chunks.
 *
 * Resumable: `send()` establishes a run session backed by a
 * {@link createReconnectTracker}. If the socket closes before a terminal
 * (`RUN_FINISHED`/`RUN_ERROR`) chunk is seen and the run is durable
 * (offset-tagged `{ id, chunk }` envelopes), the socket is reopened at
 * `?runId=&offset=<lastEventId>`, de-duping the replayed boundary. A drop with
 * no offset ever observed (non-durable) surfaces {@link StreamReadError}
 * instead of reconnecting — there is nothing to resume from.
 */
export function webSocket(
  url: string | (() => string),
  options: WebSocketConnectionOptions = {},
): SubscribeConnectionAdapter & {
  joinRun: (
    runId: string,
    abortSignal?: AbortSignal,
  ) => AsyncIterable<StreamChunk>
} {
  const Impl = options.WebSocketImpl ?? WebSocket
  let socket: WebSocket | undefined
  // Whether the current socket is the conversation socket ('run') or a
  // read-only replay connection opened by a reconnect ('resume'). Only the
  // conversation socket accepts run frames server-side.
  let socketMode: 'run' | 'resume' | undefined
  // Memoized per-socket open promise. `openOnce` sets `onopen`/`onerror`
  // exactly ONCE, at socket-creation time, and stores the resulting promise
  // here. Without this, `waitOpen` assigning `onopen`/`onerror` on every call
  // would clobber a still-pending prior caller's handlers: `openOnce` reuses
  // the same in-flight socket for concurrent callers (`readyState <= 1`), so a
  // second `send()` issued before the handshake completes would overwrite the
  // first call's handlers and leave its promise permanently unresolved.
  let openPromise: Promise<void> | undefined
  const listeners = new Set<WebSocketChunkSink>()
  let currentSession: WebSocketRunSession | undefined

  function failAll(error: unknown): void {
    for (const l of listeners) l.fail(error)
  }

  function openOnce(target: string, mode: 'run' | 'resume'): WebSocket {
    // Only the conversation socket is reused — it multiplexes many turns. A
    // 'resume' handshake carries ?offset and must reach the server as its own
    // connection (reusing any open socket would discard that query, so no
    // replay would ever be requested), and a run frame must never be written
    // to a read-only resume socket (the server registers no message listener
    // there, so the frame would be silently ignored).
    if (
      socket &&
      socket.readyState <= 1 &&
      mode === 'run' &&
      socketMode === 'run'
    ) {
      return socket
    }
    const prior = socket
    const ws = options.protocols
      ? new Impl(target, options.protocols)
      : new Impl(target)
    socket = ws
    socketMode = mode
    openPromise = new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve()
      ws.onerror = (e) => reject(new StreamReadError(e))
    })
    // Attach a no-op handler so a socket nobody awaits can't raise an
    // unhandled rejection if it errors. Awaiters of openPromise still see the rejection.
    openPromise.catch(() => {})
    ws.onmessage = (event: MessageEvent) => {
      // A retired socket (a newer connection took over below) must not keep
      // feeding the shared listeners.
      if (ws !== socket) return
      let parsed: unknown
      try {
        parsed = JSON.parse(String(event.data))
      } catch (error) {
        failAll(new StreamReadError(error))
        return
      }
      if (isPingFrame(parsed)) return
      const envelopeId = isNdjsonEnvelope(parsed) ? parsed.id : undefined
      const chunk = restoreInboundChunk(
        isNdjsonEnvelope(parsed) ? parsed.chunk : (parsed as StreamChunk),
      )

      // Thread durable chunks through the active run session's tracker (if
      // any) so a later reconnect knows the last offset and can skip a
      // replayed boundary. A socket with no active session dispatches chunks
      // as-is.
      const session = currentSession
      if (session) {
        if (session.tracker.note(envelopeId) === 'duplicate') return
        session.progressed = true
        if (session.runId === undefined) {
          session.runId = getChunkRunId(chunk)
        }
        if (isTerminalStreamChunk(chunk)) {
          session.sawTerminal = true
        }
      }
      for (const l of listeners) l.push(chunk)
    }
    ws.onclose = () => {
      // Retired deliberately in favor of a newer connection — not a drop.
      if (ws !== socket) return
      const session = currentSession
      if (!session) {
        // No run session (never established, or cleared by a prior failure).
        // Surface the drop so subscribers do not stay parked on a dead socket.
        failAll(new StreamReadError(new Error('WebSocket connection closed')))
        return
      }
      if (session.signal?.aborted || session.sawTerminal) return
      const lastEventId = session.tracker.lastEventId
      if (lastEventId === undefined) {
        // Non-durable run (no offset ever observed) — nothing to resume
        // from. Surface a hard failure rather than silently reconnecting
        // forever against a server that never tags its events.
        currentSession = undefined
        failAll(new StreamReadError(new Error('WebSocket connection closed')))
        return
      }
      void reconnect(session, lastEventId)
    }
    // Retire a superseded socket (e.g. a lingering resume socket when send()
    // opens the next conversation socket) so two sockets never feed the
    // shared listeners at once. Its handlers see it is no longer current and
    // ignore the close.
    if (prior && prior.readyState <= 1) prior.close()
    return ws
  }

  async function reconnect(
    session: WebSocketRunSession,
    offset: string,
  ): Promise<void> {
    try {
      // Bounded by the shared tracker's consecutive-no-progress ceiling —
      // mirrors resumableStream so a flapping server can't reconnect forever.
      await session.tracker.waitBeforeReconnect(
        session.progressed,
        session.signal,
      )
    } catch (error) {
      if (currentSession === session) currentSession = undefined
      failAll(error)
      return
    }
    if (session.signal?.aborted) return
    // A send() issued during the backoff supersedes this resume: a newer run
    // (or a resubmit of this one) already owns a fresh conversation socket,
    // and its turn re-delivers from the durability log — the tracker de-dupes
    // any overlap. Opening the resume socket anyway would retire that live
    // conversation socket.
    if (currentSession !== session) return
    if (socket && socket.readyState <= 1) return
    session.progressed = false
    const base = typeof url === 'function' ? url() : url
    const target = withSearchParams(base, {
      ...(session.runId !== undefined ? { runId: session.runId } : {}),
      offset,
    })
    openOnce(target, 'resume')
  }

  function waitOpen(ws: WebSocket): Promise<void> {
    if (ws.readyState === 1) return Promise.resolve()
    // Concurrent callers awaiting the SAME in-flight socket share the SAME
    // memoized promise (set once in `openOnce`), so none of them clobber
    // another's onopen/onerror handler.
    return openPromise ?? Promise.resolve()
  }

  return {
    subscribe(abortSignal?: AbortSignal): AsyncIterable<StreamChunk> {
      const pipe = createChunkPipe(abortSignal, () => listeners.delete(sink))
      const sink: WebSocketChunkSink = { push: pipe.push, fail: pipe.fail }
      listeners.add(sink)
      return pipe.iterable
    },
    async send(messages, data, abortSignal, runContext) {
      const target = typeof url === 'function' ? url() : url
      const ws = openOnce(runIdQuery(target, runContext.runId), 'run')
      await waitOpen(ws)
      // Establish (or continue) the run session this socket is driving, so
      // an unterminated drop can auto-resume it. A distinct runId starts a
      // fresh tracker (a new run's offsets are unrelated to the last one's);
      // the same runId reuses the tracker so a repeat send() on an
      // already-tracked run doesn't lose its de-dupe/offset state.
      if (!currentSession || currentSession.runId !== runContext.runId) {
        currentSession = {
          runId: runContext.runId,
          tracker: createReconnectTracker(options.reconnect),
          sawTerminal: false,
          progressed: false,
          signal: abortSignal,
        }
      } else {
        // Same-runId resubmit (e.g. a client-tool continuation): keep the
        // tracker, but this is a NEW turn — with the previous turn's
        // `sawTerminal` left set, a drop during the resubmitted turn would
        // neither reconnect nor surface an error.
        currentSession.signal = abortSignal
        currentSession.sawTerminal = false
        currentSession.progressed = false
      }
      const session = currentSession
      // stop() must reach the server: the conversation socket outlives the
      // turn, so without an abort frame the model keeps generating (and
      // billing) server-side. The frame aborts only this run's turn.
      abortSignal?.addEventListener(
        'abort',
        () => {
          const abortRunId = session.runId
          const live = socket
          if (
            abortRunId === undefined ||
            session.sawTerminal ||
            socketMode !== 'run' ||
            live === undefined ||
            live.readyState !== 1
          ) {
            return
          }
          try {
            live.send(JSON.stringify({ type: 'abort', runId: abortRunId }))
          } catch {
            // Socket is CLOSING/CLOSED — the server aborts the turn on close.
          }
        },
        { once: true },
      )
      const body = buildRunAgentInputBody(messages, data, runContext, {
        body: options.body,
      })
      ws.send(JSON.stringify(body))
    },
    joinRun(runId, abortSignal): AsyncIterable<StreamChunk> {
      const target = withSearchParams(typeof url === 'function' ? url() : url, {
        offset: '-1',
        runId,
      })
      // A replay handshake must reach the server as its own connection:
      // reusing the conversation socket would discard the ?offset query (no
      // replay ever requested), and the conversation socket must not be
      // replaced by a read-only replay socket. So joinRun owns a dedicated
      // socket and never touches the shared socket or run session.
      const ws = options.protocols
        ? new Impl(target, options.protocols)
        : new Impl(target)
      const pipe = createChunkPipe(abortSignal, () => {
        if (ws.readyState <= 1) ws.close()
      })
      ws.onmessage = (event: MessageEvent) => {
        let parsed: unknown
        try {
          parsed = JSON.parse(String(event.data))
        } catch (error) {
          pipe.fail(new StreamReadError(error))
          return
        }
        if (isPingFrame(parsed)) return
        pipe.push(
          restoreInboundChunk(
            isNdjsonEnvelope(parsed) ? parsed.chunk : (parsed as StreamChunk),
          ),
        )
      }
      ws.onclose = (event?: CloseEvent) => {
        // 1000 = the server finished replaying the log and closed cleanly.
        // Anything else is a drop or a policy refusal (e.g. 1008 "no resume
        // offset") and must surface — a joinRun socket never auto-reconnects.
        if (event?.code === 1000) {
          pipe.end()
          return
        }
        const detail = event
          ? `${event.code}${event.reason ? `: ${event.reason}` : ''}`
          : 'unknown'
        pipe.fail(
          new StreamReadError(
            new Error(`WebSocket connection closed (${detail})`),
          ),
        )
      }
      return pipe.iterable
    },
  }
}

/**
 * Optional persistence handlers for the lightweight adapters (`stream()`,
 * `rpcStream()`). These are one-shot, request-scoped calls with no built-in
 * GET endpoint or second channel, so hydration and run-rejoin only exist if
 * the app supplies them — typically thin wrappers over TanStack Start server
 * functions backed by `@tanstack/ai-persistence` (`getGenerationHydration`)
 * and a delivery-durability log (`memoryStream` / `replayRunStream`).
 *
 * Each handler is spread onto the returned adapter only when defined, so
 * feature detection (`connection.hydrateGeneration` etc.) keeps working.
 */
export interface StreamConnectionHandlers {
  /**
   * Server-driven chat hydration for `persistence: true`: the stored
   * transcript for `threadId` plus a cursor to an in-flight run.
   */
  hydrate?: (
    threadId: string,
    options?: ChatHydrateOptions,
  ) => Promise<ChatHydrationResult>
  /**
   * Server-driven generation hydration for `persistence: true`: the last
   * generation's resume snapshot for `threadId` plus a cursor to a run still
   * generating. See {@link ConnectConnectionAdapter.hydrateGeneration}.
   */
  hydrateGeneration?: (threadId: string) => Promise<GenerationHydrationResult>
  /**
   * Re-attach to a run still generating and replay it from the start. See
   * {@link ConnectConnectionAdapter.joinRun}.
   */
  joinRun?: (
    runId: string,
    abortSignal?: AbortSignal,
  ) => AsyncIterable<StreamChunk>
}

/**
 * Create a direct stream connection adapter (for server functions or direct streams)
 *
 * @param streamFactory - A function that returns an async iterable of
 *   StreamChunks. It gets `(messages, data, abortSignal, input)`, where `input`
 *   is the AG-UI `RunAgentInput` for the run (the body the HTTP adapters send).
 *   Read it on the server with `chatParamsFromRequestBody`.
 * @param handlers - Optional persistence handlers (`hydrate`,
 * `hydrateGeneration`, `joinRun`) that let server-driven persistence work
 * without an HTTP endpoint — each is usually a one-line server-function call
 * @returns A connection adapter for direct streams
 *
 * @example
 * ```typescript
 * // With TanStack Start server function
 * const connection = stream((_messages, _data, signal, input) =>
 *   serverFunction({ data: input, signal }),
 * );
 *
 * const client = new ChatClient({ connection, threadId });
 *
 * // With generation persistence over server functions
 * const connection = stream(
 *   // Read `input` on the server with generationParamsFromBody('image', input).
 *   (_messages, _data, _signal, input) => generateImageFn({ data: input }),
 *   {
 *     hydrateGeneration: (threadId) => getImageHydrationFn({ data: threadId }),
 *     joinRun: (runId) => joinImageRunFn({ data: runId }),
 *   },
 * );
 * ```
 */
export function stream(
  streamFactory: (
    messages: Array<UIMessage> | Array<ModelMessage>,
    data: Record<string, any> | undefined,
    abortSignal: AbortSignal | undefined,
    input: RunAgentInput,
  ) => AsyncIterable<StreamChunk>,
  handlers?: StreamConnectionHandlers,
): ConnectConnectionAdapter {
  return {
    async *connect(messages, data, abortSignal, runContext) {
      if (!runContext) {
        throw new Error(
          'Connection adapter: connect() and send() need a run context with a threadId. ChatClient and the generation clients pass one. Pass it when you call the adapter yourself.',
        )
      }
      // Pass UIMessages with parts. Server-side chat() converts them to
      // ModelMessages. The server owns result metadata, so it is not sent.
      const cleanMessages = withoutAppMessageMetadata(messages)
      const input =
        streamFactory.length >= 4 || streamFactory.length === 0
          ? buildRunAgentInputBody(cleanMessages, data, runContext, {})
          : (undefined as never)
      const source = streamFactory(cleanMessages, data, abortSignal, input)
      yield* abortSignal ? abortableIterable(source, abortSignal) : source
    },
    ...(handlers?.hydrate ? { hydrate: handlers.hydrate } : {}),
    ...(handlers?.hydrateGeneration
      ? { hydrateGeneration: handlers.hydrateGeneration }
      : {}),
    ...(handlers?.joinRun ? { joinRun: handlers.joinRun } : {}),
  }
}

/**
 * Wrap a `ChatFetcher` as a `ConnectConnectionAdapter` so the chat client can
 * consume it through the same `subscribe`/`send` plumbing used for SSE /
 * HTTP-stream / RPC connections. May return either a `Response` (parsed as
 * SSE) or an `AsyncIterable<StreamChunk>` (yielded directly).
 *
 * @internal
 */
export function fetcherToConnectionAdapter(
  fetcher: ChatFetcher,
): ConnectConnectionAdapter {
  return {
    async *connect(messages, data, abortSignal, runContext) {
      if (!abortSignal) {
        throw new Error(
          'fetcherToConnectionAdapter requires an AbortSignal — the chat client always supplies one.',
        )
      }
      if (!runContext) {
        throw new Error(
          'fetcherToConnectionAdapter requires a RunAgentInputContext — the chat client always supplies one.',
        )
      }
      const uiMessages = messages as Array<UIMessage>
      const result = await fetcher(
        {
          messages: withoutAppResultMetadata(uiMessages),
          data,
          threadId: runContext.threadId,
          runId: runContext.runId,
          ...(runContext.parentRunId !== undefined
            ? { parentRunId: runContext.parentRunId }
            : {}),
          ...(runContext.resume !== undefined
            ? { resume: runContext.resume }
            : {}),
        },
        { signal: abortSignal, headers: runContext.headers },
      )
      if (result instanceof Response) {
        yield* responseToSSEChunks(result, abortSignal)
      } else {
        yield* abortableIterable(result, abortSignal)
      }
    },
  }
}

/**
 * Wrap an AsyncIterable so iteration aborts when `signal` fires. Without
 * this, a fetcher that returns a generator ignoring its signal would leave
 * the for-await loop hanging until the iterable naturally ends.
 */
async function* abortableIterable<T>(
  iterable: AsyncIterable<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  if (signal.aborted) return
  const iterator = iterable[Symbol.asyncIterator]()
  let onAbortResolve: ((res: { done: true; value: undefined }) => void) | null =
    null
  const onAbort = () => {
    const resolve = onAbortResolve
    onAbortResolve = null
    resolve?.({ done: true, value: undefined })
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    while (!signal.aborted) {
      const nextPromise = iterator.next()
      const result = await new Promise<IteratorResult<T>>((resolve, reject) => {
        if (signal.aborted) {
          onAbortResolve = null
          resolve({ done: true, value: undefined })
          return
        }
        onAbortResolve = resolve
        nextPromise.then(
          (res) => {
            onAbortResolve = null
            resolve(res)
          },
          (err: unknown) => {
            onAbortResolve = null
            reject(err)
          },
        )
      })
      if (result.done) return
      yield result.value
    }
  } finally {
    onAbortResolve = null
    signal.removeEventListener('abort', onAbort)
    const closing = iterator.return?.()
    // A source stuck in an await runs return() only after that await ends,
    // so do not wait for it once the signal has aborted.
    if (signal.aborted) void Promise.resolve(closing).catch(() => {})
    else await closing
  }
}

/**
 * Create an RPC stream connection adapter (for RPC-based streaming like Cap'n Web RPC)
 *
 * @param rpcCall - A function that returns an async iterable of StreamChunks.
 *   It gets the same `(messages, data, abortSignal, input)` arguments as
 *   `stream()`.
 * @param handlers - Optional persistence handlers (`hydrate`,
 * `hydrateGeneration`, `joinRun`) that let server-driven persistence work
 * without an HTTP endpoint — each is usually a one-line RPC call
 * @returns A connection adapter for RPC streams
 *
 * @example
 * ```typescript
 * // With Cap'n Web RPC
 * const connection = rpcStream((_messages, _data, _signal, input) =>
 *   api.streamMurfResponse(input)
 * );
 *
 * const client = new ChatClient({ connection, threadId });
 *
 * // With generation persistence over RPC
 * const connection = rpcStream(
 *   (_messages, _data, _signal, input) => api.streamMurfResponse(input),
 *   {
 *     hydrateGeneration: (threadId) => api.getGenerationHydration(threadId),
 *     joinRun: (runId) => api.replayRun(runId),
 *   },
 * );
 * ```
 */
export function rpcStream(
  rpcCall: (
    messages: Array<UIMessage> | Array<ModelMessage>,
    data: Record<string, any> | undefined,
    abortSignal: AbortSignal | undefined,
    input: RunAgentInput,
  ) => AsyncIterable<StreamChunk>,
  handlers?: StreamConnectionHandlers,
): ConnectConnectionAdapter {
  return {
    async *connect(messages, data, abortSignal, runContext) {
      if (!runContext) {
        throw new Error(
          'Connection adapter: connect() and send() need a run context with a threadId. ChatClient and the generation clients pass one. Pass it when you call the adapter yourself.',
        )
      }
      // Same messages as stream(): the server owns result metadata.
      const cleanMessages = withoutAppMessageMetadata(messages)
      const input =
        rpcCall.length >= 4 || rpcCall.length === 0
          ? buildRunAgentInputBody(cleanMessages, data, runContext, {})
          : (undefined as never)
      const source = rpcCall(cleanMessages, data, abortSignal, input)
      yield* abortSignal ? abortableIterable(source, abortSignal) : source
    },
    ...(handlers?.hydrate ? { hydrate: handlers.hydrate } : {}),
    ...(handlers?.hydrateGeneration
      ? { hydrateGeneration: handlers.hydrateGeneration }
      : {}),
    ...(handlers?.joinRun ? { joinRun: handlers.joinRun } : {}),
  }
}
