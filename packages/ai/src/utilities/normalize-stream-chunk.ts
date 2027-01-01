import { EventType } from '../types'
import type { StreamChunk, ToolCallResultEvent } from '../types'
import type { AdapterYieldChunk } from './adapter-yield-chunk'
import { isTanstackUsage, toSpecTokenUsage } from './ag-ui-usage'
import type { MetadataRecord } from './merge-metadata'
import { tanstackMetadata, withTanstackMetadata } from './merge-metadata'
import { finishToolCallArguments } from './tool-call-arguments'
import { reasoningEncryptedValue } from './reasoning-encrypted-value'
import { specKeysFor } from './spec-event-keys'

const BASE_SKIP_LEFTOVER: ReadonlySet<string> = new Set([
  'result',
  'error',
  'tanstack:interruptErrors',
])

const DELTA_SKIP_LEFTOVER: ReadonlySet<string> = new Set([
  'result',
  'error',
  'tanstack:interruptErrors',
  'model',
  'content',
  'args',
])

const TOOL_CALL_END_SKIP_LEFTOVER: ReadonlySet<string> = new Set([
  'result',
  'error',
  'tanstack:interruptErrors',
  'input',
])

const normalizedStreamChunks = new WeakSet<object>()
const toolEndParsedInputs = new WeakMap<object, unknown>()

export function isNormalizedStreamChunk(chunk: object): boolean {
  return normalizedStreamChunks.has(chunk)
}

export function getCachedToolEndInput(chunk: object): unknown {
  return toolEndParsedInputs.get(chunk)
}

export function hasCachedToolEndInput(chunk: object): boolean {
  return toolEndParsedInputs.has(chunk)
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function encryptedValueExtras(chunk: AdapterYieldChunk): Array<StreamChunk> {
  if (chunk.type !== EventType.TOOL_CALL_START) return []
  const thoughtSignature = stringField(
    (chunk.metadata as { thoughtSignature?: unknown } | undefined)
      ?.thoughtSignature,
  )
  if (thoughtSignature === undefined || !chunk.toolCallId) return []
  const timestamp =
    'timestamp' in chunk && typeof chunk.timestamp === 'number'
      ? chunk.timestamp
      : undefined
  return [
    reasoningEncryptedValue({
      subtype: 'tool-call',
      entityId: chunk.toolCallId,
      encryptedValue: thoughtSignature,
      timestamp,
    }),
  ]
}

export function normalizeStreamChunkSingle(
  chunk: AdapterYieldChunk,
): StreamChunk | Array<StreamChunk> {
  const specKeys = specKeysFor(chunk.type)

  // Fast-path high-frequency content/args/reasoning deltas when they carry
  // only spec fields and/or stripped delta leftovers (model/content/args).
  if (
    chunk.type === EventType.TEXT_MESSAGE_CONTENT ||
    chunk.type === EventType.TOOL_CALL_ARGS ||
    chunk.type === EventType.REASONING_MESSAGE_CONTENT
  ) {
    let hasStrippedKey = false
    let hasCustomExtra = false
    for (const key in chunk) {
      if (specKeys.has(key)) continue
      const val: unknown = Reflect.get(chunk, key)
      if (val === undefined || DELTA_SKIP_LEFTOVER.has(key)) {
        hasStrippedKey = true
      } else {
        hasCustomExtra = true
        break
      }
    }
    if (!hasCustomExtra) {
      if (!hasStrippedKey) {
        normalizedStreamChunks.add(chunk)
        return chunk as StreamChunk
      }
      const specOnly: Record<string, unknown> = {}
      for (const key in chunk) {
        if (specKeys.has(key)) {
          specOnly[key] = Reflect.get(chunk, key)
        }
      }
      normalizedStreamChunks.add(specOnly)
      return specOnly as StreamChunk
    }
  }

  return normalizeSlowChunk(chunk, specKeys)
}

export function normalizeStreamChunk(
  chunk: AdapterYieldChunk,
): Array<StreamChunk> {
  const single = normalizeStreamChunkSingle(chunk)
  return Array.isArray(single) ? single : [single]
}

function normalizeSlowChunk(
  chunk: AdapterYieldChunk,
  specKeys: ReadonlySet<string>,
): Array<StreamChunk> {
  const specChunk: Record<string, unknown> & {
    metadata?: MetadataRecord | null
  } = {}
  const tanstack: MetadataRecord = {}

  const isDeltaType =
    chunk.type === EventType.TEXT_MESSAGE_CONTENT ||
    chunk.type === EventType.TOOL_CALL_ARGS ||
    chunk.type === EventType.REASONING_MESSAGE_CONTENT

  if (chunk.model !== undefined && !isDeltaType) {
    tanstack.model = chunk.model
  }

  if (chunk.finishReason !== undefined) {
    tanstack.finishReason = chunk.finishReason
  }

  const interruptErrors = chunk['tanstack:interruptErrors']
  if (interruptErrors !== undefined) {
    tanstack.interruptErrors = interruptErrors
  }

  if (chunk.type === EventType.CUSTOM || chunk.type === EventType.RUN_ERROR) {
    if (chunk.threadId !== undefined) {
      tanstack.threadId = chunk.threadId
    }
    if (chunk.runId !== undefined) {
      tanstack.runId = chunk.runId
    }
  }

  // A TOOL_CALL_END sends its arguments once, as `args` made to match
  // `input`. `restorePublicUsage` reads the cached parsed input back.
  let sendsArgs = false
  let cachedToolEndInput: unknown
  let hasCachedToolEnd = false
  if (
    chunk.type === EventType.TOOL_CALL_END &&
    typeof (chunk.args ?? tanstackMetadata(chunk)?.args) === 'string'
  ) {
    sendsArgs = true
    const finished = finishToolCallArguments('', chunk)
    tanstack.args = finished.args
    cachedToolEndInput = finished.input
    hasCachedToolEnd = true
  }

  const skipLeftover = isDeltaType
    ? DELTA_SKIP_LEFTOVER
    : sendsArgs
      ? TOOL_CALL_END_SKIP_LEFTOVER
      : BASE_SKIP_LEFTOVER

  for (const key of Object.keys(chunk)) {
    const value: unknown = Reflect.get(chunk, key)
    if (specKeys.has(key)) {
      specChunk[key] = value
    } else if (
      value !== undefined &&
      !skipLeftover.has(key) &&
      tanstack[key] === undefined
    ) {
      tanstack[key] = value
    }
  }

  if (
    (chunk.type === EventType.RUN_FINISHED ||
      chunk.type === EventType.RUN_ERROR) &&
    isTanstackUsage(specChunk.usage)
  ) {
    const { usage, leftover } = toSpecTokenUsage(specChunk.usage, {
      model: typeof chunk.model === 'string' ? chunk.model : undefined,
    })
    specChunk.usage = usage
    if (leftover !== undefined) {
      tanstack.usage = leftover
    }
  }

  let hasTanstack = false
  for (const _ in tanstack) {
    hasTanstack = true
    break
  }

  const normalized = hasTanstack
    ? withTanstackMetadata(specChunk, tanstack)
    : specChunk

  if (sendsArgs) {
    const nt = tanstackMetadata(normalized)
    if (nt && 'input' in nt) delete nt.input
  }

  normalizedStreamChunks.add(normalized)
  if (hasCachedToolEnd) {
    toolEndParsedInputs.set(normalized, cachedToolEndInput)
  }

  const extras = encryptedValueExtras(chunk)
  if (
    extras.length === 0 &&
    !(chunk.type === EventType.TOOL_CALL_END && chunk.result !== undefined)
  ) {
    return [normalized as StreamChunk]
  }

  const main: Array<StreamChunk> = [normalized as StreamChunk]

  if (chunk.type === EventType.TOOL_CALL_END && chunk.result !== undefined) {
    const parentMessageId: unknown = Reflect.get(chunk, 'parentMessageId')
    const resultChunk: ToolCallResultEvent = {
      type: EventType.TOOL_CALL_RESULT,
      toolCallId: chunk.toolCallId,
      content: Array.isArray(chunk.result)
        ? JSON.stringify(chunk.result)
        : chunk.result,
      messageId:
        typeof parentMessageId === 'string' && parentMessageId !== ''
          ? parentMessageId
          : chunk.toolCallId,
    }
    if (chunk.state === 'output-error') {
      main.push({
        ...resultChunk,
        metadata: { tanstack: { state: chunk.state } },
      })
    } else {
      main.push(resultChunk)
    }
  }

  if (extras.length > 0) {
    main.push(...extras)
  }

  return main
}
