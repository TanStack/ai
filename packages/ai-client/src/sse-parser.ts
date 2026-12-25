import { ByokMissingError, isByokMissingBody } from '@tanstack/ai/byok'
import {
  createResponseStreamTextDecoder,
  getResponseStreamReader,
} from './response-stream'
import { parseSseDataLine } from './sse-utils'
import type { StreamChunk } from '@tanstack/ai/client'

/**
 * Parse a Response body as Server-Sent Events, yielding StreamChunks.
 *
 * Used by GenerationClient to parse SSE Responses returned from fetchers
 * (e.g., TanStack Start server functions using `toServerSentEventsResponse()`).
 */
export async function* parseSSEResponse(
  response: Response,
  abortSignal?: AbortSignal,
): AsyncGenerator<StreamChunk> {
  if (!response.ok) {
    if (response.status === 401) {
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => null)
      if (isByokMissingBody(body)) {
        throw new ByokMissingError(body.error.provider)
      }
    }
    throw new Error(
      `HTTP error! status: ${response.status} ${response.statusText}`,
    )
  }

  const reader = getResponseStreamReader(response)
  const cancel = () => {
    try {
      // Custom cancellation hooks must not delay errors or iterator return.
      void reader.cancel().catch(() => {})
    } catch {
      // Preserve the original error if cancellation throws synchronously.
    }
  }
  abortSignal?.addEventListener('abort', cancel, { once: true })
  try {
    const decoder = createResponseStreamTextDecoder()
    let buffer = ''

    while (!abortSignal?.aborted) {
      const { done, value } = await reader.read()
      if (done) break

      const decoded = decoder.decode(value, { stream: true })
      if (!decoded) continue
      let searchFrom = buffer.length
      buffer += decoded
      let lineStart = 0
      let newlineIdx: number

      while ((newlineIdx = buffer.indexOf('\n', searchFrom)) !== -1) {
        const lineEnd =
          newlineIdx > lineStart && buffer.charCodeAt(newlineIdx - 1) === 13
            ? newlineIdx - 1
            : newlineIdx
        if (lineEnd > lineStart) {
          const line = buffer.slice(lineStart, lineEnd)
          if (line.trim()) {
            const data = parseSseDataLine(line)
            try {
              const parsed: StreamChunk = JSON.parse(data)
              yield parsed
            } catch {
              console.warn('Failed to parse SSE chunk:', data)
            }
          }
        }
        lineStart = newlineIdx + 1
        searchFrom = lineStart
      }
      if (lineStart > 0) {
        buffer = buffer.slice(lineStart)
      }
    }

    if (buffer.trim()) {
      const data = parseSseDataLine(buffer)
      try {
        const parsed: StreamChunk = JSON.parse(data)
        yield parsed
      } catch {
        console.warn('Failed to parse SSE chunk:', data)
      }
    }
  } finally {
    abortSignal?.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}
