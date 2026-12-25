import jsonPatch from 'fast-json-patch'
import { generateMessageId } from './messages'
import { mergeMetadata } from '../../utilities/merge-metadata'
import { EventType } from '../../types'
import type {
  ActivityDeltaEvent,
  ActivityPart,
  ActivityRecord,
  ActivitySnapshotEvent,
  StreamChunk,
  UIMessage,
} from '../../types'

/** Returns `true` when a chunk is an `ACTIVITY_SNAPSHOT` or `ACTIVITY_DELTA`. */
export function isActivityChunk(
  chunk: StreamChunk,
): chunk is ActivitySnapshotEvent | ActivityDeltaEvent {
  return (
    chunk.type === EventType.ACTIVITY_SNAPSHOT ||
    chunk.type === EventType.ACTIVITY_DELTA
  )
}

function isActivityPart(
  part: UIMessage['parts'][number],
): part is ActivityPart {
  return part.type === 'activity'
}

function isActivityContent(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

export function activityRecordToUIMessage(record: ActivityRecord): UIMessage {
  return {
    id: record.id,
    role: 'activity',
    parts: [
      {
        type: 'activity',
        activityType: record.activityType,
        content: structuredClone(record.content),
        ...(record.subagentRunId !== undefined && {
          subagentRunId: record.subagentRunId,
        }),
      },
    ],
    ...(record.metadata != null
      ? { metadata: structuredClone(record.metadata) }
      : {}),
  }
}

/**
 * Insert activity rows into a model-derived UI transcript at each record's
 * stored `index`. Earlier records are inserted first so later indexes stay
 * aligned with the growing list.
 */
export function interleaveActivityRecords(
  modelUI: Array<UIMessage>,
  records: Array<ActivityRecord>,
): Array<UIMessage> {
  const out = [...modelUI]
  const sorted = [...records].sort((a, b) => a.index - b.index)
  for (const record of sorted) {
    out.splice(
      Math.min(record.index, out.length),
      0,
      activityRecordToUIMessage(record),
    )
  }
  return out
}

/**
 * Collect inbound `role: 'activity'` messages: a UIMessage with an activity
 * part, or an AG-UI `ActivityMessage`. `index` is the position in the
 * original inbound list so reconstruct can put them back.
 */
export function peelInboundActivities(
  messages: ReadonlyArray<{
    role?: string
    id?: string
    parts?: UIMessage['parts']
    metadata?: unknown
    activityType?: unknown
    content?: unknown
    subagentRunId?: unknown
  }>,
): Array<ActivityRecord> {
  const records: Array<ActivityRecord> = []
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'activity') continue
    const source = Array.isArray(message.parts)
      ? message.parts.find(isActivityPart)
      : message
    if (
      typeof source?.activityType !== 'string' ||
      !isActivityContent(source.content)
    ) {
      continue
    }
    const subagentRunId = source.subagentRunId ?? message.subagentRunId
    records.push({
      id: message.id || generateMessageId(),
      activityType: source.activityType,
      content: structuredClone(source.content),
      index,
      ...(typeof subagentRunId === 'string' && { subagentRunId }),
      ...(isActivityContent(message.metadata)
        ? { metadata: structuredClone(message.metadata) }
        : {}),
    })
  }
  return records
}

export function applyActivitySnapshotToUIMessages(
  messages: Array<UIMessage>,
  chunk: Extract<StreamChunk, { type: 'ACTIVITY_SNAPSHOT' }>,
): Array<UIMessage> {
  const { messageId, activityType, content } = chunk
  const replace = chunk.replace ?? true
  const existingIndex = messages.findIndex((m) => m.id === messageId)
  const existing = existingIndex >= 0 ? messages[existingIndex] : undefined

  if (existing && existing.role !== 'activity') {
    console.warn(
      `ACTIVITY_SNAPSHOT: Message '${messageId}' is not an activity message`,
    )
    return messages
  }
  if (existing && !replace) return messages

  const metadata = mergeMetadata(
    existing?.role === 'activity' ? existing.metadata : undefined,
    chunk.metadata,
  )
  const next: UIMessage = {
    id: messageId,
    role: 'activity',
    parts: [
      {
        type: 'activity',
        activityType,
        content: structuredClone(content ?? {}),
      },
    ],
    ...(metadata != null ? { metadata } : {}),
    ...(existing?.role === 'activity' && existing.createdAt != null
      ? { createdAt: existing.createdAt }
      : {}),
    ...(existing?.role === 'activity' && existing.name != null
      ? { name: existing.name }
      : {}),
  }

  if (existingIndex === -1) return [...messages, next]
  return messages.map((msg, index) => (index === existingIndex ? next : msg))
}

export function applyActivityDeltaToUIMessages(
  messages: Array<UIMessage>,
  chunk: Extract<StreamChunk, { type: 'ACTIVITY_DELTA' }>,
): Array<UIMessage> {
  const { messageId, activityType, patch } = chunk
  const existingIndex = messages.findIndex((m) => m.id === messageId)
  if (existingIndex === -1) {
    console.warn(`ACTIVITY_DELTA: No activity message '${messageId}'`)
    return messages
  }

  const existing = messages[existingIndex]
  if (existing == null || existing.role !== 'activity') {
    console.warn(
      `ACTIVITY_DELTA: Message '${messageId}' is not an activity message`,
    )
    return messages
  }

  const activityPart = existing.parts.find(isActivityPart)
  if (activityPart && activityPart.activityType !== activityType) {
    console.warn(
      `ACTIVITY_DELTA: activityType '${activityType}' does not match '${activityPart.activityType}' for '${messageId}'`,
    )
    return messages
  }
  const baseContent = structuredClone(activityPart?.content ?? {})

  try {
    const result = jsonPatch.applyPatch(baseContent, patch ?? [], true, true)
    if (!isActivityContent(result.newDocument)) {
      console.warn(
        `ACTIVITY_DELTA: patched content for '${messageId}' is not an object`,
      )
      return messages
    }
    const nextPart: ActivityPart = {
      type: 'activity',
      activityType,
      content: result.newDocument,
    }
    const parts = activityPart
      ? existing.parts.map((part) =>
          part.type === 'activity' ? nextPart : part,
        )
      : [nextPart]
    const metadata = mergeMetadata(existing.metadata, chunk.metadata)
    return messages.map((msg, index) =>
      index === existingIndex
        ? { ...msg, parts, ...(metadata != null ? { metadata } : {}) }
        : msg,
    )
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    console.warn(
      `Failed to apply activity patch for '${messageId}': ${errorMessage}`,
    )
    return messages
  }
}

export function applyActivitySnapshotToRecords(
  records: Array<ActivityRecord>,
  chunk: Extract<StreamChunk, { type: 'ACTIVITY_SNAPSHOT' }>,
  nextIndex: number,
): Array<ActivityRecord> {
  const { messageId, activityType, content } = chunk
  const replace = chunk.replace ?? true
  const existingIndex = records.findIndex((record) => record.id === messageId)
  const existing = existingIndex >= 0 ? records[existingIndex] : undefined

  if (existing && !replace) {
    return records
  }

  const metadata = mergeMetadata(existing?.metadata, chunk.metadata)
  const subagentRunId = existing?.subagentRunId ?? chunk.subagentRunId
  const nextRecord: ActivityRecord = {
    id: messageId,
    activityType,
    content: structuredClone(content ?? {}),
    index: existing?.index ?? nextIndex,
    ...(subagentRunId !== undefined && { subagentRunId }),
    ...(metadata != null ? { metadata } : {}),
  }

  if (existingIndex === -1) {
    return [...records, nextRecord]
  }
  const next = records.slice()
  next[existingIndex] = nextRecord
  return next
}

/**
 * Merge `current` rows into `base` rows by id. A row that `base` has keeps
 * its `index`, and the `current` content wins. A new row keeps its own
 * `index`.
 */
export function mergeActivityRecords(
  base: ReadonlyArray<ActivityRecord>,
  current: ReadonlyArray<ActivityRecord>,
): Array<ActivityRecord> {
  const byId = new Map(base.map((record) => [record.id, record]))
  for (const record of current) {
    const index = byId.get(record.id)?.index ?? record.index
    byId.set(record.id, { ...record, index })
  }
  return [...byId.values()]
}

function patchSingleActivityRecord(
  existing: ActivityRecord,
  chunk: Extract<StreamChunk, { type: 'ACTIVITY_DELTA' }>,
): ActivityRecord | undefined {
  const { messageId, activityType, patch } = chunk
  if (existing.activityType !== activityType) {
    console.warn(
      `ACTIVITY_DELTA: activityType '${activityType}' does not match '${existing.activityType}' for '${messageId}'`,
    )
    return undefined
  }
  const baseContent = structuredClone(existing.content)
  try {
    const result = jsonPatch.applyPatch(baseContent, patch ?? [], true, true)
    if (!isActivityContent(result.newDocument)) {
      console.warn(
        `ACTIVITY_DELTA: patched content for '${messageId}' is not an object`,
      )
      return undefined
    }
    const metadata = mergeMetadata(existing.metadata, chunk.metadata)
    const nextRecord: ActivityRecord = {
      id: existing.id,
      activityType: existing.activityType,
      content: result.newDocument,
      index: existing.index,
      ...(existing.subagentRunId !== undefined && {
        subagentRunId: existing.subagentRunId,
      }),
      ...(metadata != null ? { metadata } : {}),
    }
    return nextRecord
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    console.warn(
      `Failed to apply activity patch for '${messageId}': ${errorMessage}`,
    )
    return undefined
  }
}

/**
 * Apply an `ACTIVITY_DELTA` and report whether an existing record's content
 * actually changed (reused by TextEngine so the patch is never applied twice).
 */
export function patchActivityDeltaRecord(
  records: Array<ActivityRecord>,
  chunk: Extract<StreamChunk, { type: 'ACTIVITY_DELTA' }>,
): { changed: boolean; records: Array<ActivityRecord> } {
  const existingIndex = records.findIndex(
    (record) => record.id === chunk.messageId,
  )
  const existing = existingIndex >= 0 ? records[existingIndex] : undefined
  if (!existing) {
    // Unknown id may exist on the client, so propagate it downstream.
    return { changed: true, records }
  }
  const patched = patchSingleActivityRecord(existing, chunk)
  if (
    !patched ||
    JSON.stringify(patched.content) === JSON.stringify(existing.content)
  ) {
    return { changed: false, records }
  }
  const next = records.slice()
  next[existingIndex] = patched
  return { changed: true, records: next }
}

export function applyActivityDeltaToRecords(
  records: Array<ActivityRecord>,
  chunk: Extract<StreamChunk, { type: 'ACTIVITY_DELTA' }>,
): Array<ActivityRecord> {
  const existingIndex = records.findIndex(
    (record) => record.id === chunk.messageId,
  )
  const existing = existingIndex >= 0 ? records[existingIndex] : undefined
  if (!existing) {
    console.warn(`ACTIVITY_DELTA: No activity message '${chunk.messageId}'`)
    return records
  }
  const patched = patchSingleActivityRecord(existing, chunk)
  if (!patched) {
    return records
  }
  const next = records.slice()
  next[existingIndex] = patched
  return next
}
