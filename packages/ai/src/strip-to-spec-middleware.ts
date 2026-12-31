import type { StreamChunk } from './types'
import { EventType } from './types'
import type { AdapterYieldChunk } from './utilities/adapter-yield-chunk'
import { isTanstackUsage, toSpecTokenUsage } from './utilities/ag-ui-usage'
import {
  tanstackMetadata,
  withTanstackMetadata,
} from './utilities/merge-metadata'
import { stripDurabilityBatchHint } from './utilities/durability-batch'
import {
  isNormalizedStreamChunk,
  normalizeStreamChunk,
} from './utilities/normalize-stream-chunk'
import { isSpecTopLevelKey } from './utilities/spec-event-keys'

/**
 * Delete unknown top-level keys from a stream chunk.
 * Keep only AG-UI spec keys for this event type.
 * Convert TanStack TokenUsage objects to the spec `usage[]` array.
 */
export function stripToSpec(
  chunk: StreamChunk | AdapterYieldChunk,
): StreamChunk {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(chunk)) {
    if (isSpecTopLevelKey(chunk.type, key) && value !== undefined) {
      out[key] = value
    }
  }

  if (
    (chunk.type === EventType.RUN_FINISHED ||
      chunk.type === EventType.RUN_ERROR) &&
    isTanstackUsage(out.usage)
  ) {
    const model = tanstackMetadata(chunk)?.model
    const { usage, leftover } = toSpecTokenUsage(out.usage, {
      model: typeof model === 'string' ? model : undefined,
    })
    out.usage = usage
    if (leftover !== undefined) {
      return withTanstackMetadata(out as StreamChunk, {
        usage: leftover,
      }) as StreamChunk
    }
  }

  return out as StreamChunk
}

/**
 * Move TanStack extras into `metadata.tanstack`, then keep only spec keys.
 * Custom servers that skip `chat()` still round-trip `finishReason` on SSE/HTTP/WS.
 * Fan-out extras (encrypted-value, TOOL_CALL_RESULT) stay on the `chat()` path;
 * this encoder is 1:1 with the durability log offset.
 */
export function toWireChunk(
  chunk: StreamChunk | AdapterYieldChunk,
): StreamChunk {
  if (isNormalizedStreamChunk(chunk)) {
    if (chunk.type === EventType.CUSTOM) {
      return stripDurabilityBatchHint(chunk as StreamChunk)
    }
    if (chunk.type === EventType.TOOL_CALL_END) {
      if (chunk.input === undefined) {
        return chunk as StreamChunk
      }
      const { input: _omit, ...rest } = chunk
      return rest as StreamChunk
    }
    if (
      chunk.type === EventType.RUN_FINISHED ||
      chunk.type === EventType.RUN_ERROR
    ) {
      if (!isTanstackUsage(chunk.usage)) {
        return stripDurabilityBatchHint(chunk as StreamChunk)
      }
      return stripDurabilityBatchHint(stripToSpec(chunk))
    }
    return chunk as StreamChunk
  }
  const [normalized] = normalizeStreamChunk(chunk)
  return stripDurabilityBatchHint(stripToSpec(normalized ?? chunk))
}
