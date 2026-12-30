import { tanstackMetadata } from './merge-metadata'
import type { ContentPart, ModelMessage, ToolResultOutcome } from '../types'

const CONTENT_PART_TYPES = new Set([
  'text',
  'image',
  'audio',
  'video',
  'document',
])

export function isToolResultOutcome(
  value: unknown,
): value is ToolResultOutcome {
  return value === 'cancelled' || value === 'denied'
}

/**
 * Structural check for a single `ContentPart`. A text part must carry a string
 * `content`. Every other part carries a source with a string `value`; a file
 * source's `value` is a non-empty opaque handle, and its optional `provider`
 * is a string.
 */
export function isContentPart(value: unknown): value is ContentPart {
  if (typeof value !== 'object' || value === null) return false
  const part = value as Record<string, unknown>
  if (typeof part.type !== 'string' || !CONTENT_PART_TYPES.has(part.type)) {
    return false
  }
  if (part.type === 'text') {
    return typeof part.content === 'string'
  }
  const source = part.source
  if (typeof source !== 'object' || source === null) return false
  const src = source as Record<string, unknown>
  if (typeof src.value !== 'string') return false
  // `file` sources carry an opaque handle in `value`; `provider`, when set,
  // names the issuer.
  if (src.type === 'file') {
    return (
      src.value.length > 0 &&
      (src.provider === undefined || typeof src.provider === 'string')
    )
  }
  // `data` sources require a mimeType (matches ContentPartDataSource); `url`
  // sources don't. Requiring it here keeps the runtime guard consistent with
  // the type and avoids emitting `data:undefined;base64,...` downstream.
  if (src.type === 'data') return typeof src.mimeType === 'string'
  return src.type === 'url'
}

/**
 * True iff `value` is a NON-EMPTY array whose every element is a valid
 * `ContentPart`. Empty arrays and mixed arrays return false so they continue
 * to be treated as ordinary (stringified) data — this keeps the auto-detection
 * footgun narrow.
 */
export function isContentPartArray(
  value: unknown,
): value is Array<ContentPart> {
  return Array.isArray(value) && value.length > 0 && value.every(isContentPart)
}

/**
 * Error text for a failed tool result: `output.error` when it is a string,
 * else the output itself when it is a string, else a generic message.
 * `StreamProcessor` and `chat()` history share it, so a reload shows the
 * same text as the live stream.
 */
export function toolResultErrorText(output: unknown): string {
  if (
    output &&
    typeof output === 'object' &&
    'error' in output &&
    typeof output.error === 'string'
  ) {
    return output.error
  }
  return typeof output === 'string' ? output : 'Tool execution failed'
}

/**
 * The `metadata.tanstack` of a tool result whose tool returned a string, or
 * undefined. See `TanStackMessageMetadata.toolResultKind`.
 */
export function textToolResultMark(
  output: unknown,
): { toolResultKind: 'text' } | undefined {
  return typeof output === 'string' ? { toolResultKind: 'text' } : undefined
}

const APPROVAL_MESSAGES = {
  approved: 'User approved this action',
  denied: 'User denied this action',
}

/**
 * The tool message content the approval flow writes for a tool-call part the
 * user answered but that has no output yet.
 */
export function approvalReplyContent(approved: boolean): string {
  return JSON.stringify({
    approved,
    ...(approved && { pendingExecution: true }),
    message: approved ? APPROVAL_MESSAGES.approved : APPROVAL_MESSAGES.denied,
  })
}

/** The metadata mark on an approved reply. See `toolResultKind`. */
export const APPROVAL_REPLY_MARK = { toolResultKind: 'approval' } as const

/**
 * Whether a tool message is the approval flow's reply for an approved tool
 * that has not run yet, not a tool output. A reply carries
 * `toolResultKind: 'approval'`. A row stored before that mark counts only
 * when its content is exactly the reply the flow writes; any other tool
 * value, `pendingExecution` or not, is an output.
 */
export function isApprovalReply(
  message: Pick<ModelMessage, 'content' | 'metadata'>,
): boolean {
  const kind = tanstackMetadata(message)?.toolResultKind
  if (kind !== undefined) return kind === 'approval'
  return message.content === approvalReplyContent(true)
}

/**
 * Whether a tool message is the approval flow's reply for a denied tool that
 * has not run yet: a denied outcome with no error text. The denied result a
 * run writes always has its error text, so the run still has to write it.
 */
export function isDenialReply(
  message: Pick<ModelMessage, 'error' | 'metadata'>,
): boolean {
  return (
    message.error === undefined &&
    tanstackMetadata(message)?.toolResultOutcome === 'denied'
  )
}

/**
 * Parse tool result content as JSON. Plain text, and any content marked
 * `toolResultKind: 'text'` in `metadata`, stays a string.
 */
export function parseToolOutput(
  content: string,
  metadata?: Record<string, unknown> | null,
): unknown {
  if (tanstackMetadata({ metadata })?.toolResultKind === 'text') return content
  try {
    return JSON.parse(content)
  } catch {
    return content
  }
}

/**
 * Normalize a tool's return value for transport:
 * - string            → unchanged
 * - ContentPart array → unchanged (multimodal, passed through to the adapter)
 * - anything else     → `JSON.stringify`
 */
export function normalizeToolResult(
  result: unknown,
): string | Array<ContentPart> {
  if (typeof result === 'string') return result
  if (isContentPartArray(result)) return result
  return JSON.stringify(result)
}
