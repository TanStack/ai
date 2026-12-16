import { ByokMissingError, isByokMissingBody } from '@tanstack/ai/byok'
import {
  createResponseStreamTextDecoder,
  getResponseStreamReader,
} from './response-stream'
import { parseSseDataLine } from './sse-utils'
import type { StreamChunk } from '@tanstack/ai/client'

/**
 * Read lines from a stream (newline-delimited)
 */
async function* readStreamLines(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  abortSignal?: AbortSignal,
): AsyncGenerator<string> {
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
        const line = buffer.slice(lineStart, newlineIdx)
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

    if (buffer.trim()) {
      yield buffer
    }
  } finally {
    abortSignal?.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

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

  for await (const line of readStreamLines(reader, abortSignal)) {
    const data = parseSseDataLine(line)

    try {
      const parsed: StreamChunk = JSON.parse(data)
      yield parsed
    } catch (parseError) {
      console.warn('Failed to parse SSE chunk:', data)
    }
  }
}
