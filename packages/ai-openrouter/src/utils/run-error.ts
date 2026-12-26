import { CONTEXT_OVERFLOW_CODE } from '@tanstack/ai'
import {
  toRunErrorDetails,
  toRunErrorPayload,
} from '@tanstack/ai/adapter-internals'
import { OpenRouterError } from '@openrouter/sdk/models/errors/openroutererror.js'

/**
 * `toRunErrorPayload`, with `code` set to `CONTEXT_OVERFLOW_CODE` for a
 * context overflow. OpenRouter has no error code for it. It answers 400 with
 * this text for every upstream provider, so the text is the only signal.
 */
export function toOpenRouterRunErrorPayload(
  error: unknown,
  fallbackMessage: string,
): { message: string; code: string | undefined; status?: number } {
  const payload = toRunErrorPayload(error, fallbackMessage)
  if (!(error instanceof OpenRouterError)) return payload
  const { status } = toRunErrorDetails({ status: error.statusCode })
  // A response validation error is also an OpenRouterError, even on HTTP 200.
  if (status === undefined || status < 400) return payload
  const code =
    status === 400 && payload.message.includes('maximum context length')
      ? CONTEXT_OVERFLOW_CODE
      : (payload.code ?? String(status))
  return { message: payload.message, code, status }
}

/**
 * OpenRouter's SDK raises a proprietary `RequestAbortedError` on a caller
 * abort. It and a DOM `AbortError` map to `code: 'aborted'`.
 */
export function isOpenRouterAbort(error: unknown): boolean {
  const name =
    error && typeof error === 'object'
      ? (error as { name?: unknown }).name
      : undefined
  return name === 'AbortError' || name === 'RequestAbortedError'
}
