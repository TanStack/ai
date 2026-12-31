import { EventType } from '../types'
import type { StreamChunk } from '../types'
import type { AdapterYieldChunk } from './adapter-yield-chunk'
import { isTanstackUsage, rebuildTokenUsage } from './ag-ui-usage'
import { tanstackMetadata } from './merge-metadata'
import {
  getCachedToolEndInput,
  hasCachedToolEndInput,
} from './normalize-stream-chunk'
import { parseToolArguments } from './tool-call-arguments'

/**
 * Rebuild TanStack `TokenUsage` (`promptTokens`) from spec `usage[]` plus
 * leftover fields in `metadata.tanstack.usage`. Restore the in-process field
 * that the wire does not keep (`TOOL_CALL_END.input`). Mutates
 * in place so WeakMap run-id stamps stay attached.
 */
export function restorePublicUsage(chunk: StreamChunk): StreamChunk {
  if (
    (chunk.type === EventType.RUN_FINISHED ||
      chunk.type === EventType.RUN_ERROR) &&
    (Array.isArray(chunk.usage) || isTanstackUsage(chunk.usage))
  ) {
    const rebuilt = rebuildTokenUsage(
      chunk.usage,
      tanstackMetadata(chunk)?.usage,
    )
    if (rebuilt !== undefined) {
      chunk.usage = rebuilt
    }
  }

  if (chunk.type === EventType.TOOL_CALL_END && chunk.input === undefined) {
    const tanstack = tanstackMetadata(chunk)
    const input = hasCachedToolEndInput(chunk)
      ? getCachedToolEndInput(chunk)
      : (tanstack?.input ??
        (typeof tanstack?.args === 'string'
          ? parseToolArguments(tanstack.args)
          : undefined))
    if (input !== undefined) {
      chunk.input = input
    }
  }

  return chunk
}

const restoredInboundChunks = new WeakSet<object>()

/**
 * Rebuild the pre-wire chunk shape after SSE/HTTP/WS ingest.
 * Copies `metadata.tanstack` extras back to top-level fields and rebuilds
 * TanStack `TokenUsage` from spec `usage[]` when present.
 */
export function restoreInboundChunk(chunk: StreamChunk): AdapterYieldChunk {
  if (restoredInboundChunks.has(chunk)) {
    return chunk as AdapterYieldChunk
  }
  restorePublicUsage(chunk)
  const tanstack = tanstackMetadata(chunk)
  const next = chunk as AdapterYieldChunk & Record<string, unknown>

  if (tanstack == null) {
    restoredInboundChunks.add(next)
    return next
  }

  for (const [key, value] of Object.entries(tanstack)) {
    if (key === 'usage' || key === 'interruptErrors') continue
    if (next[key] === undefined && value !== undefined) {
      next[key] = value
    }
  }

  if (tanstack.interruptErrors !== undefined) {
    next['tanstack:interruptErrors'] = tanstack.interruptErrors
  }

  restoredInboundChunks.add(next)
  return next
}
