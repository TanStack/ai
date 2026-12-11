import type { StreamChunk } from '../types'
import { tanstackMetadata } from './merge-metadata'

/**
 * Thrown when a skills request exceeds a provider limit. Lives in core (rather
 * than `@tanstack/ai-skills`) so the native tool factories in `ai-anthropic`
 * and `openai-base` can throw it without depending on the skills package;
 * `@tanstack/ai-skills` re-exports it for the portable path.
 *
 * `path` distinguishes the native provider cap (e.g. Anthropic's 8-skill
 * limit) from a portable-path limit, so a portable user isn't sent chasing a
 * cap that only applies to hosted skills.
 */
export interface SkillLimitErrorInit {
  provider: 'anthropic' | 'openai' | 'gemini' | 'other'
  path: 'native' | 'portable'
  limit: string
  allowed: number
  actual: number
  offending: Array<string>
}

export class SkillLimitError extends Error {
  readonly provider: 'anthropic' | 'openai' | 'gemini' | 'other'
  readonly path: 'native' | 'portable'
  readonly limit: string
  readonly allowed: number
  readonly actual: number
  readonly offending: Array<string>

  constructor(init: SkillLimitErrorInit) {
    super(
      `${init.provider} ${init.path} skills limit exceeded (${init.limit}): ` +
        `${init.actual} > ${init.allowed}`,
    )
    this.name = 'SkillLimitError'
    this.provider = init.provider
    this.path = init.path
    this.limit = init.limit
    this.allowed = init.allowed
    this.actual = init.actual
    this.offending = init.offending
  }
}

/**
 * Best-effort extraction of a human-readable message from an unknown thrown
 * value, returning `undefined` when none can be found.
 *
 * Used by `otelMiddleware` so error reporting stays identical across chat and
 * media spans.
 */
export function errorMessage(err: unknown): string | undefined {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message
    if (typeof m === 'string') return m
  }
  return undefined
}

/**
 * Best-effort extraction of an error's type name (used for the `error.type`
 * metric attribute), falling back to `'Error'` when no name is available.
 */
export function errorTypeName(err: unknown): string {
  if (err instanceof Error) return err.name || 'Error'
  if (err && typeof err === 'object' && 'name' in err) {
    const n = (err as { name?: unknown }).name
    if (typeof n === 'string') return n
  }
  return 'Error'
}

/**
 * Fields a rejected `chat()` copies from a `RUN_ERROR`. `chat()` moves the
 * extras onto `metadata.tanstack` before the caller sees the chunk, so read
 * both places.
 */
interface RunErrorDetails {
  message?: string
  code?: string
  rawEvent?: unknown
  retryAfterMs?: number
  errorType?: string
  requestId?: string
  rawText?: string
  status?: number
  cause?: unknown
}

function defined<T>(value: T | undefined): value is T {
  return value !== undefined
}

function firstDefined<T>(
  top: T | undefined,
  fromMeta: T | undefined,
): T | undefined {
  return defined(top) ? top : fromMeta
}

/**
 * Build the Error a caller catches. Own enumerable fields so
 * `JSON.stringify` keeps them, matching `code` and `rawEvent`.
 */
export function errorFromRunDetails(details: RunErrorDetails): Error {
  const error = new Error(
    details.message || 'An error occurred',
    details.cause !== undefined ? { cause: details.cause } : undefined,
  )
  const fields: Record<string, unknown> = {}
  if (defined(details.code)) fields.code = details.code
  if (defined(details.rawEvent)) fields.rawEvent = details.rawEvent
  if (defined(details.retryAfterMs)) fields.retryAfterMs = details.retryAfterMs
  if (defined(details.errorType)) fields.errorType = details.errorType
  if (defined(details.requestId)) fields.requestId = details.requestId
  if (defined(details.rawText)) fields.rawText = details.rawText
  if (typeof details.status === 'number' && Number.isFinite(details.status)) {
    fields.status = details.status
  }
  return Object.assign(error, fields)
}

/**
 * Convert an AG-UI RUN_ERROR event to the Error shape exposed to consumers.
 * Keeps the provider code, the raw event, and the retry details (`retryAfterMs`,
 * `errorType`, `requestId`, `status`) from the chunk or from `metadata.tanstack`.
 */
export function runErrorEventToError(
  chunk: Extract<StreamChunk, { type: 'RUN_ERROR' }>,
): Error {
  const meta = tanstackMetadata(chunk)
  return errorFromRunDetails({
    message: chunk.message,
    code: chunk.code,
    rawEvent: chunk.rawEvent,
    retryAfterMs: firstDefined(chunk.retryAfterMs, meta?.retryAfterMs),
    errorType: firstDefined(chunk.errorType, meta?.errorType),
    requestId: firstDefined(chunk.requestId, meta?.requestId),
    rawText: firstDefined(chunk.rawText, meta?.rawText),
    status: firstDefined(chunk.status, meta?.status),
  })
}
