import {
  isAssistantSegmentOf,
  isProviderExecutedToolCall,
} from '../../utilities/provider-executed'
import {
  APPROVAL_REPLY_MARK,
  approvalReplyContent,
  isApprovalReply,
  isContentPartArray,
  isDenialReply,
  isToolResultOutcome,
  normalizeToolResult,
  parseToolOutput,
  textToolResultMark,
} from '../../utilities/tool-result'
import {
  appMetadata,
  mergeMetadata,
  tanstackMetadata,
  withTanstackMetadata,
} from '../../utilities/merge-metadata'
import {
  REDACTED_THINKING_ID_PREFIX,
  isRedactedThinkingId,
} from '../../utilities/reasoning-encrypted-value'
import {
  buildBlockOrder,
  orderedAssistantBlocks,
} from '../../utilities/block-order'
import type { BlockOrderEntry } from '../../utilities/block-order'
import {
  splitSubagentWire,
  isAdapterChild,
  subagentWireText,
} from '../../utilities/subagent-wire'
import type { Message as AGUIMessage } from '@ag-ui/core'
import type {
  ContentPart,
  MessagePart,
  ModelMessage,
  StructuredOutputPart,
  TanStackMessageMetadata,
  TextPart,
  ThinkingPart,
  ToolCall,
  ToolCallPart,
  SubagentPart,
  UIMessage,
  UIResourcePart,
} from '../../types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// ===========================
// Message Converters
// ===========================

/**
 * Check if a MessagePart is a content part (text, image, audio, video, document)
 * that maps directly to a ModelMessage ContentPart.
 */
function isContentPart(part: MessagePart): part is ContentPart {
  return (
    part.type === 'text' ||
    part.type === 'image' ||
    part.type === 'audio' ||
    part.type === 'video' ||
    part.type === 'document'
  )
}

export function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function encryptedValueFrom(value: object): string | undefined {
  if ('encryptedValue' in value) {
    const fromSpec = nonEmptyString(value.encryptedValue)
    if (fromSpec !== undefined) return fromSpec
  }
  return nonEmptyString(tanstackMetadata(value)?.signature)
}

/** `{ redacted: true }` when a reasoning message's id marks a redacted block. */
function redactedFrom(value: object) {
  return 'id' in value && isRedactedThinkingId(value.id)
    ? { redacted: true }
    : {}
}

function toolCallFromWire(toolCall: ToolCall, bag: unknown): ToolCall {
  const fromBag =
    bag != null && typeof bag === 'object' && !Array.isArray(bag)
      ? bag
      : undefined
  const encrypted = encryptedValueFrom(toolCall)
  if (bag === null && encrypted === undefined) {
    return { ...toolCall, metadata: null }
  }
  if (fromBag === undefined && encrypted === undefined) return toolCall
  return {
    ...toolCall,
    metadata: {
      ...(fromBag ?? {}),
      ...(encrypted !== undefined ? { thoughtSignature: encrypted } : {}),
    },
  }
}

/**
 * Collapse an array of ContentParts into the most compact ModelMessage content:
 * - Empty array → null
 * - All text parts → joined string (or null if empty)
 * - Mixed content → ContentPart array as-is
 */
function collapseContentParts(
  parts: Array<ContentPart>,
): string | null | Array<ContentPart> {
  if (parts.length === 0) return null

  const allText = parts.every((p) => p.type === 'text')
  if (allText) {
    const joined = parts.map((p) => p.content).join('')
    return joined || null
  }

  return parts
}

/**
 * User content for the model: one text part becomes its string (null when
 * empty). Several text parts, or any media, stay parts, so a reload shows
 * the same parts. Empty text parts are dropped: Anthropic and Bedrock reject
 * an empty text block.
 */
function userContent(
  allParts: Array<ContentPart>,
): string | null | Array<ContentPart> {
  const parts = allParts.filter((p) => p.type !== 'text' || p.content !== '')
  const [first] = parts
  if (first?.type === 'text' && parts.length === 1) return first.content || null
  return parts.length > 0 ? parts : null
}

/**
 * Extract text content from ModelMessage content (string, null, or ContentPart array).
 * Used when only the text portion is needed (e.g., tool result content).
 */
function getTextContent(
  content: string | null | undefined | Array<ContentPart>,
): string {
  // Tool-call-only assistant turns carry no text and reach here as `null` or
  // `undefined`; both must collapse to an empty string rather than crash on
  // `.filter` (issue #532 — the interrupt-boundary MessagesSnapshot).
  if (content === null || content === undefined) return ''
  if (typeof content === 'string') return content
  return content
    .filter((part): part is TextPart => part.type === 'text')
    .map((part) => part.content)
    .join('')
}

function historyTextFromParts(parts: ReadonlyArray<MessagePart>): string {
  const blocks: Array<string> = []
  for (const part of parts) {
    if (part.type === 'text' && part.content !== '') {
      blocks.push(part.content)
    } else if (
      part.type === 'structured-output' &&
      part.status === 'complete' &&
      part.raw !== ''
    ) {
      blocks.push(part.raw)
    } else if (
      part.type === 'subagent' &&
      !isAdapterChild(part.subagent.metadata) &&
      // A child that a tool call started reports through that call's result.
      part.subagent.parentToolCallId === undefined
    ) {
      const nested = subagentHistoryText(part)
      if (nested !== '') blocks.push(nested)
    }
  }
  return blocks.join('\n\n')
}

/** Child text for a later turn. The name stays so the next agent can tell the notes apart. */
export function subagentHistoryText(part: SubagentPart): string {
  const blocks: Array<string> = []
  for (const message of part.subagent.messages) {
    if (!('parts' in message)) continue
    const text = historyTextFromParts(message.parts).trim()
    if (text !== '') blocks.push(text)
  }
  if (blocks.length === 0) return ''
  return `${part.subagent.name}:\n${blocks.join('\n\n')}`
}

function toolResultContent(
  content: string | null | undefined | Array<ContentPart>,
): string | Array<ContentPart> {
  return Array.isArray(content) ? content : getTextContent(content)
}

/**
 * Convert UIMessages or ModelMessages to ModelMessages
 */
export function convertMessagesToModelMessages(
  messages: Array<UIMessage | ModelMessage>,
): Array<ModelMessage> {
  const { top, groups } = splitSubagentWire(messages)
  if (groups.length === 0) return convertOwnMessages(messages)

  // Child wire messages leave the parent history. The parent model reads each
  // child's text on the assistant message before it, the same as for a UI
  // subagent part. A child that a tool call started reports through the tool
  // result instead.
  const blocks = new Map<string | undefined, Array<string>>()
  for (const group of groups) {
    // A child of the adapter stays out: the adapter keeps its own history.
    if (
      group.info.parentToolCallId !== undefined ||
      isAdapterChild(group.info.metadata)
    )
      continue
    const text = subagentWireText(group.messages)
    if (text === '') continue
    // A `continues` row was joined into the row before it, so it is no host.
    const host = top
      .slice(0, group.hostIndex + 1)
      .findLast(
        (message) =>
          message.role === 'assistant' &&
          tanstackMetadata(message)?.continues === undefined,
      )
    const hostId = host && 'id' in host ? host.id : undefined
    blocks.set(hostId, [
      ...(blocks.get(hostId) ?? []),
      `${group.info.name}:\n${text}`,
    ])
  }
  const converted = convertOwnMessages(top)
  for (const [hostId, texts] of blocks) {
    const block = texts.join('\n\n')
    const index =
      hostId === undefined
        ? -1
        : converted.findIndex(
            (message) => message.role === 'assistant' && message.id === hostId,
          )
    const host = converted[index]
    if (!host) {
      converted.push({ role: 'assistant', content: block })
      continue
    }
    // ponytail: the added text makes a `blockOrder` map on the host invalid,
    // so readers use the default order for that one message.
    const { content, folded } = withFoldedText(host.content, block)
    converted[index] = withTanstackMetadata(
      { ...host, content },
      {
        subagentText: [...(tanstackMetadata(host)?.subagentText ?? []), folded],
      },
    )
  }
  return converted
}

/**
 * A row's content with the text folded from subagent cards first, then a
 * blank line, then the content the row has of its own. The folded text keeps
 * the line break, so a client that shows the cards drops both
 * (metadata.tanstack.subagentText).
 */
function withFoldedText(content: ModelMessage['content'], block: string) {
  const ownText = typeof content === 'string' && content !== ''
  const ownParts = Array.isArray(content) && content.length > 0
  const folded = ownText || ownParts ? `${block}\n\n` : block
  return {
    folded,
    content: Array.isArray(content)
      ? [{ type: 'text' as const, content: folded }, ...content]
      : ownText
        ? `${folded}${content}`
        : folded,
  }
}

function convertOwnMessages(
  messages: Array<UIMessage | ModelMessage>,
): Array<ModelMessage> {
  // Pre-pass: collect toolCallIds already represented in anchor UIMessage parts.
  // Fan-out tool messages whose toolCallId matches an anchored ToolResultPart
  // are AG-UI duplicates and must be dropped to avoid double-feeding the LLM.
  // Lazily allocate the Set only when at least one UIMessage exists.
  let anchoredToolCallIds: Set<string> | null = null
  for (const msg of messages) {
    if ('parts' in msg) {
      if (!anchoredToolCallIds) anchoredToolCallIds = new Set<string>()
      for (const part of msg.parts) {
        if (part.type === 'tool-result') {
          anchoredToolCallIds.add(part.toolCallId)
        }
      }
    }
  }

  const modelMessages: Array<ModelMessage> = []
  let pendingThinking: NonNullable<ModelMessage['thinking']> = []
  // The last assistant row and the message it went into, for `continues`.
  let lastAssistantRow:
    | { id: string | undefined; message: ModelMessage }
    | undefined
  for (const msg of messages) {
    if ('parts' in msg) {
      modelMessages.push(...uiMessageToModelMessages(msg))
      continue
    }

    const modelMessage = restoreModelMessageCreatedAt(
      restoreToolResultOwnership(msg),
    )
    const role = (modelMessage as { role: string }).role

    if (
      role === 'tool' &&
      anchoredToolCallIds !== null &&
      modelMessage.toolCallId &&
      anchoredToolCallIds.has(modelMessage.toolCallId)
    ) {
      continue
    }

    if (role === 'reasoning') {
      const content = (msg as { content?: string }).content
      const signature = encryptedValueFrom(msg)
      if (content || signature !== undefined) {
        pendingThinking.push({
          content: typeof content === 'string' ? content : '',
          ...(signature !== undefined ? { signature } : {}),
          ...redactedFrom(msg),
        })
      }
      continue
    }

    if (role === 'activity') {
      continue
    }

    if (role === 'developer') {
      modelMessages.push({
        role: 'system' as ModelMessage['role'],
        content: (msg as { content: string }).content,
        ...optionalName(modelMessage),
        ...optionalCreatedAt(modelMessage),
        ...(modelMessage.metadata !== undefined && {
          metadata: modelMessage.metadata,
        }),
      })
      continue
    }

    // The AG-UI wire has no form for a user message with no parts and sends
    // empty text. It reaches the model as null, as from the UI parts.
    if (role === 'user' && (msg as { content?: unknown }).content === '') {
      modelMessages.push({ ...modelMessage, content: null })
      continue
    }

    if (
      role === 'user' &&
      Array.isArray((msg as { content?: unknown }).content)
    ) {
      const content = (msg as { content: Array<{ type: string }> }).content
      // TanStack ModelMessage text parts use `{ content }`. AG-UI wire text
      // parts use `{ text }`. Only rewrite the AG-UI shape.
      if (
        !content.some(
          (part) =>
            part.type === 'text' && 'text' in part && !('content' in part),
        )
      ) {
        modelMessages.push(modelMessage)
        continue
      }
      const parts = aguiUserContentToParts(
        content as Extract<AGUIMessage, { role: 'user' }>['content'],
      )
      const contentParts = parts.filter(isContentPart)
      modelMessages.push({
        role: 'user',
        content: userContent(contentParts),
        ...((msg as { id?: string }).id !== undefined && {
          id: (msg as { id: string }).id,
        }),
        ...optionalName(modelMessage),
        ...optionalCreatedAt(modelMessage),
        ...(modelMessage.metadata !== undefined && {
          metadata: modelMessage.metadata,
        }),
      })
      continue
    }

    if (role === 'assistant') {
      const source = modelMessage
      const toolCallMetadata = tanstackMetadata(msg)?.toolCallMetadata
      const toolCalls = source.toolCalls?.map((toolCall) =>
        toolCallFromWire(toolCall, toolCallMetadata?.[toolCall.id]),
      )
      const row: ModelMessage = {
        ...source,
        ...(toolCalls !== undefined ? { toolCalls } : {}),
        ...(pendingThinking.length > 0
          ? {
              thinking: [...(source.thinking ?? []), ...pendingThinking],
            }
          : {}),
      }
      pendingThinking = []
      // A row that exists only for the block order joins the row before it.
      const continues = tanstackMetadata(msg)?.continues
      if (
        lastAssistantRow !== undefined &&
        modelMessages.at(-1) === lastAssistantRow.message &&
        continues !== undefined &&
        continues === lastAssistantRow.id
      ) {
        const joined = joinAssistantRows(lastAssistantRow.message, row)
        modelMessages[modelMessages.length - 1] = joined
        lastAssistantRow = { id: source.id, message: joined }
      } else {
        modelMessages.push(row)
        lastAssistantRow = { id: source.id, message: row }
      }
      continue
    }

    modelMessages.push(modelMessage)
  }
  return modelMessages
}

/**
 * The blocks of an assistant message as order entries: in map order when
 * the map is valid, else in the default order.
 */
function blockOrderEntries(message: ModelMessage): Array<BlockOrderEntry> {
  const blocks = orderedAssistantBlocks(message)
  if (blocks) {
    return blocks.map((block): BlockOrderEntry => {
      if (block.type === 'thinking') return { type: 'thinking' }
      if (block.type === 'text') return { type: 'text', text: block.text }
      return { type: 'tool-call', id: block.toolCall.id }
    })
  }
  return [
    ...(message.thinking ?? []).map((): BlockOrderEntry => ({
      type: 'thinking',
    })),
    ...(typeof message.content === 'string'
      ? [{ type: 'text' as const, text: message.content }]
      : []),
    ...(message.toolCalls ?? []).map((toolCall): BlockOrderEntry => ({
      type: 'tool-call',
      id: toolCall.id,
    })),
  ]
}

/**
 * Join an assistant wire row marked `continues` into the message of the
 * assistant row before it, and extend that message's order map. The message
 * keeps the first row's id and merges metadata from both rows.
 */
function joinAssistantRows(
  previous: ModelMessage,
  row: ModelMessage,
): ModelMessage {
  const text = [previous.content, row.content]
    .filter((content) => typeof content === 'string')
    .join('')
  const thinking = [...(previous.thinking ?? []), ...(row.thinking ?? [])]
  const toolCalls = [...(previous.toolCalls ?? []), ...(row.toolCalls ?? [])]
  const blockOrder = buildBlockOrder([
    ...blockOrderEntries(previous),
    ...blockOrderEntries(row),
  ])
  // Each row lists only its own ui resources. Keep them all.
  const rowResources = tanstackMetadata(row)?.uiResources ?? []
  const metadata = mergeMetadata(previous.metadata, row.metadata)
  let joinedMetadata =
    metadata === undefined
      ? undefined
      : {
          ...metadata,
          ...(metadata.tanstack ? { tanstack: { ...metadata.tanstack } } : {}),
        }
  if (joinedMetadata?.tanstack) {
    delete joinedMetadata.tanstack.continues
    if (Object.keys(joinedMetadata.tanstack).length === 0)
      delete joinedMetadata.tanstack
  }
  if (joinedMetadata && Object.keys(joinedMetadata).length === 0)
    joinedMetadata = undefined
  const merged: ModelMessage = { ...previous }
  if (joinedMetadata === undefined) delete merged.metadata
  else merged.metadata = joinedMetadata
  const base =
    rowResources.length > 0
      ? withTanstackMetadata(merged, {
          uiResources: [
            ...(tanstackMetadata(previous)?.uiResources ?? []),
            ...rowResources,
          ],
        })
      : merged
  return {
    ...base,
    ...(text !== '' && { content: text }),
    ...(toolCalls.length > 0 && { toolCalls }),
    ...(thinking.length > 0 && { thinking }),
    ...(blockOrder && { blockOrder }),
  }
}

function restoreModelMessageCreatedAt(message: ModelMessage): ModelMessage {
  const createdAt =
    coerceCreatedAt(message.createdAt) ?? createdAtFromMetadata(message)
  if (createdAt === undefined) {
    if (message.createdAt === undefined) return message
    const { createdAt: _invalid, ...rest } = message
    return rest
  }
  return Object.is(message.createdAt, createdAt)
    ? message
    : { ...message, createdAt }
}

export function restoreToolResultOwnership<T extends object>(message: T): T {
  if (!('role' in message) || message.role !== 'tool') return message
  const source = message
  const metadata = tanstackMetadata(source)
  const owned = metadata?.toolResult
  if (!isRecord(owned)) return message
  if ('content' in owned && !isContentPartArray(owned.content)) return message
  const next = { ...message }
  if (!('id' in owned)) Reflect.deleteProperty(next, 'id')
  if (!('createdAt' in owned)) Reflect.deleteProperty(next, 'createdAt')
  if (typeof owned.id === 'string') Reflect.set(next, 'id', owned.id)
  if (typeof owned.createdAt === 'string') {
    const createdAt = coerceCreatedAt(owned.createdAt)
    if (createdAt) Reflect.set(next, 'createdAt', createdAt)
  }
  if (isContentPartArray(owned.content)) {
    Reflect.set(next, 'content', owned.content)
  }
  const sourceMetadata: unknown = Reflect.get(source, 'metadata')
  if (isRecord(sourceMetadata)) {
    const tanstack = sourceMetadata.tanstack
    if (isRecord(tanstack)) {
      const { toolResult: _toolResult, ...restTanstack } = tanstack
      const restMetadata = { ...sourceMetadata }
      if (Object.keys(restTanstack).length) restMetadata.tanstack = restTanstack
      else delete restMetadata.tanstack
      if (Object.keys(restMetadata).length)
        Reflect.set(next, 'metadata', restMetadata)
      else Reflect.deleteProperty(next, 'metadata')
    }
  }
  return next
}

/**
 * Rebuild a `Date` from a live `Date` or from an ISO string.
 * `JSON.stringify` turns `Date` into a string, so persistence reload
 * and AG-UI wire both land here as strings.
 */
export function coerceCreatedAt(value: unknown): Date | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value
  }
  if (typeof value !== 'string') return undefined
  const createdAt = new Date(value)
  return Number.isNaN(createdAt.getTime()) ? undefined : createdAt
}

function normalizeMessagePart(part: MessagePart): MessagePart {
  if (part.type !== 'tool-result') return part
  const createdAt = coerceCreatedAt(part.createdAt)
  const { createdAt: _createdAt, ...rest } = part
  return createdAt === undefined ? rest : { ...rest, createdAt }
}

function createdAtFromMetadata(source: object): Date | undefined {
  return coerceCreatedAt(tanstackMetadata(source)?.createdAt)
}

function optionalCreatedAt(source: { createdAt?: unknown }): {
  createdAt?: Date
} {
  const createdAt = coerceCreatedAt(source.createdAt)
  return createdAt !== undefined ? { createdAt } : {}
}

function optionalName(source: { name?: string }): { name?: string } {
  return source.name !== undefined ? { name: source.name } : {}
}

function isUiResourcePart(value: unknown): value is UIResourcePart {
  return (
    isRecord(value) &&
    value.type === 'ui-resource' &&
    typeof value.toolCallId === 'string' &&
    typeof value.toolName === 'string' &&
    isRecord(value.resource) &&
    typeof value.resource.uri === 'string' &&
    typeof value.resource.mimeType === 'string'
  )
}

function uiResourceKey(part: UIResourcePart): string {
  return `${part.toolCallId}\0${part.toolName}\0${part.resource.uri}`
}

/**
 * Append the `UIResourcePart` entries of `resources` to `ui`, one part per
 * key (tool call id, tool name, uri): an entry whose key is already shown is
 * skipped. Anything that is not an array holds no entries.
 */
export function appendUiResources(
  ui: UIMessage,
  resources: unknown,
): UIMessage {
  const parts = [...ui.parts]
  const seen = new Set(parts.filter(isUiResourcePart).map(uiResourceKey))
  const valid = Array.isArray(resources)
    ? resources.filter(isUiResourcePart)
    : []
  for (const part of valid) {
    const key = uiResourceKey(part)
    if (seen.has(key)) continue
    seen.add(key)
    parts.push(part)
  }
  return { ...ui, parts }
}

/**
 * Build a UIResourcePart from the value of a CUSTOM `ui-resource` chunk
 * emitted via `ctx.emitCustomEvent('ui-resource', ...)` (MCP Apps). The
 * emission-side value carries `resource`/`serverId`/`toolName` plus the
 * `toolCallId` stamped by the tool-call context wrapper — the `type`
 * discriminator is added here. Returns undefined when the value does not
 * match the ui-resource shape.
 */
export function uiResourcePartFromCustomValue(
  value: unknown,
): UIResourcePart | undefined {
  if (!isRecord(value)) return undefined
  const part: unknown = { type: 'ui-resource', ...value }
  return isUiResourcePart(part) ? part : undefined
}

/**
 * Store an emitted ui-resource part on the assistant ModelMessage that owns
 * its `toolCallId` (the tool-call anchor), so it survives later
 * MESSAGES_SNAPSHOT chunks — e.g. the interrupt snapshot emitted when the
 * run pauses on a client tool (#1397). Mirrors how `toolCallMetadata` is
 * preserved on the anchor (#867).
 *
 * Returns the SAME array reference when no anchor owns the tool call or the
 * resource is already stored (idempotent).
 */
export function appendUiResourceToModelMessages(
  messages: Array<ModelMessage>,
  part: UIResourcePart,
): Array<ModelMessage> {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message || message.role !== 'assistant') continue
    const ownsToolCall = message.toolCalls?.some(
      (toolCall) => toolCall.id === part.toolCallId,
    )
    if (!ownsToolCall) continue
    const previous = tanstackMetadata(message)?.uiResources ?? []
    if (
      previous.some((stored) => uiResourceKey(stored) === uiResourceKey(part))
    ) {
      return messages
    }
    const nextMessage = {
      ...message,
      metadata: {
        ...message.metadata,
        tanstack: {
          ...tanstackMetadata(message),
          uiResources: [...previous, part],
        },
      },
    }
    const next = messages.slice()
    next[index] = nextMessage
    return next
  }
  return messages
}

function assistantMetadata(
  uiMessage: UIMessage,
): UIMessage['metadata'] | undefined {
  const fromParts = uiMessage.parts.filter(isUiResourcePart)
  const current = uiMessage.metadata ?? {}
  const previous = tanstackMetadata(uiMessage)
  const tanstack: TanStackMessageMetadata = { ...previous }
  if (tanstack.run) {
    tanstack.run = { ...tanstack.run }
    delete tanstack.run.startedAt
    delete tanstack.run.finishedAt
  }
  // These fields describe wire rows. The converters rebuild them from parts.
  delete tanstack.createdAt
  delete tanstack.continues
  delete tanstack.structuredOutput
  delete tanstack.toolCallMetadata
  delete tanstack.toolResult
  delete tanstack.toolResultOutcome
  delete tanstack.uiResources
  if (fromParts.length > 0) tanstack.uiResources = fromParts
  const result = { ...current }
  if (Object.keys(tanstack).length > 0) result.tanstack = tanstack
  else delete result.tanstack
  return Object.keys(result).length > 0 ? result : undefined
}

/**
 * Convert a UIMessage to ModelMessage(s)
 *
 * Walks the parts array IN ORDER to preserve the interleaving of text,
 * tool calls, and tool results. This is critical for multi-round tool
 * flows where the model generates text, calls a tool, gets the result,
 * then generates more text and calls another tool.
 *
 * The output preserves the sequential structure:
 *   text1 → toolCall1 → toolResult1 → text2 → toolCall2 → toolResult2
 * becomes:
 *   assistant: {content: "text1", toolCalls: [toolCall1]}
 *   tool: toolResult1
 *   assistant: {content: "text2", toolCalls: [toolCall2]}
 *   tool: toolResult2
 *
 * @param uiMessage - The UIMessage to convert
 * @returns An array of ModelMessages preserving part ordering
 */
export function uiMessageToModelMessages(
  uiMessage: UIMessage,
): Array<ModelMessage> {
  // Skip system messages - they're handled via systemPrompts, not ModelMessages
  if (uiMessage.role === 'system') {
    return []
  }

  // AG-UI activity is frontend-only and must never enter model input.
  if (uiMessage.role === 'activity') {
    return []
  }

  // For non-assistant messages (user), use the simpler path since they
  // don't have tool calls or tool results to interleave
  if (uiMessage.role !== 'assistant') {
    return [buildUserOrToolMessage(uiMessage)]
  }

  // For assistant messages, walk parts in order to preserve interleaving
  return buildAssistantMessages(uiMessage)
}

/**
 * Build a single ModelMessage for user messages (simple path).
 * Preserves ordering of text and multimodal content parts.
 */
function buildUserOrToolMessage(uiMessage: UIMessage): ModelMessage {
  const contentParts: Array<ContentPart> = []
  for (const part of uiMessage.parts) {
    if (isContentPart(part)) {
      contentParts.push(part)
    }
  }

  return {
    id: uiMessage.id,
    role: uiMessage.role as 'user' | 'assistant' | 'tool',
    content: userContent(contentParts),
    ...optionalName(uiMessage),
    ...optionalCreatedAt(uiMessage),
    ...(uiMessage.metadata !== undefined && { metadata: uiMessage.metadata }),
  }
}

// Accumulator for building an assistant segment (content + tool calls)
interface AssistantSegment {
  contentParts: Array<ContentPart>
  structuredOutput?: StructuredOutputPart
  toolCalls: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
    /** Provider-specific metadata that round-trips with the tool call.
     * Untyped at this framework layer; adapters narrow it via their
     * `TToolCallMetadata` generic. */
    metadata?: unknown
  }>
  /** The blocks of this segment in parts order, for the order map. */
  order: Array<BlockOrderEntry>
  /** The blocks of the subagent cards folded into this segment. */
  cards: Array<string>
}

function createSegment(): AssistantSegment {
  return { contentParts: [], toolCalls: [], order: [], cards: [] }
}

function isToolCallIncluded(part: ToolCallPart): boolean {
  return (
    part.state === 'input-complete' ||
    part.state === 'complete' ||
    part.state === 'approval-requested' ||
    part.state === 'approval-responded' ||
    part.state === 'error' ||
    part.output !== undefined
  )
}

/**
 * Build ModelMessages for an assistant UIMessage, preserving the
 * sequential interleaving of text, tool calls, and tool results.
 *
 * Walks parts in order. Text and tool-call parts accumulate into the
 * current "segment". When a tool-result part is encountered, the
 * current segment is flushed as an assistant message, then the tool
 * result is emitted as a tool message.
 */
function buildAssistantMessages(uiMessage: UIMessage): Array<ModelMessage> {
  // A single UI message can fan out into several model messages. Keep the
  // shared UI id on each one so persistence can retain the original identity.
  const messageList: Array<ModelMessage> = []
  let current = createSegment()
  let pendingThinking: NonNullable<ModelMessage['thinking']> = []

  // Track emitted tool result IDs to avoid duplicates.
  // A tool call can have BOTH an explicit tool-result part AND an output
  // field on the tool-call part. We only want one per tool call ID.
  const emittedToolResultIds = new Set<string>()
  const identityFields = {
    id: uiMessage.id,
    ...optionalName(uiMessage),
    ...optionalCreatedAt(uiMessage),
  }
  const metadata = assistantMetadata(uiMessage)
  const assistantFields = {
    ...identityFields,
    ...(metadata !== undefined && { metadata }),
  }

  function flushSegment(force = false): void {
    const own = collapseContentParts(current.contentParts)
    // The card blocks come first, as on the AG-UI wire.
    const cards =
      current.cards.length > 0
        ? withFoldedText(own, current.cards.join('\n\n'))
        : undefined
    const content = cards ? cards.content : own
    const hasContent = content !== null
    const hasToolCalls = current.toolCalls.length > 0
    const hasThinking = pendingThinking.length > 0
    // A map can only point into string content. It covers the segment's own
    // blocks: a reader of a row with folded card text finds that it does not
    // fit and uses the default order, as for the wire.
    const blockOrder = Array.isArray(content)
      ? undefined
      : buildBlockOrder(current.order)

    if (force || hasContent || hasToolCalls || hasThinking) {
      const row: ModelMessage = {
        ...assistantFields,
        role: 'assistant',
        content,
        ...(hasToolCalls && { toolCalls: current.toolCalls }),
        ...(hasThinking && { thinking: pendingThinking }),
        ...(current.structuredOutput && {
          structuredOutput: current.structuredOutput,
        }),
        ...(blockOrder && { blockOrder }),
      }
      messageList.push(
        cards
          ? withTanstackMetadata(row, { subagentText: [cards.folded] })
          : row,
      )
      pendingThinking = []
    }
    current = createSegment()
  }

  for (const part of uiMessage.parts) {
    switch (part.type) {
      case 'text':
        current.contentParts.push(part)
        current.order.push({ type: 'text', text: part.content })
        break

      case 'image':
      case 'audio':
      case 'video':
      case 'document':
        current.contentParts.push(part)
        break

      case 'tool-call':
        if (isToolCallIncluded(part)) {
          current.toolCalls.push({
            id: part.id,
            type: 'function' as const,
            function: {
              name: part.name,
              arguments: part.arguments,
            },
            ...(part.metadata !== undefined && { metadata: part.metadata }),
          })
          current.order.push({ type: 'tool-call', id: part.id })
        }
        break

      case 'tool-result':
        // Flush the current assistant segment before emitting the tool result
        flushSegment(messageList.length === 0)

        // Emit the tool result
        if (
          (part.state === 'complete' || part.state === 'error') &&
          !emittedToolResultIds.has(part.toolCallId)
        ) {
          const metadata =
            part.outcome === undefined
              ? part.metadata
              : withTanstackMetadata(part, { toolResultOutcome: part.outcome })
                  .metadata
          messageList.push({
            ...(part.id !== undefined && { id: part.id }),
            ...optionalCreatedAt(part),
            role: 'tool',
            content: part.content,
            toolCallId: part.toolCallId,
            ...(part.name !== undefined && { name: part.name }),
            ...(metadata !== undefined && { metadata }),
            ...(part.error !== undefined && { error: part.error }),
          })
          emittedToolResultIds.add(part.toolCallId)
        }
        break

      case 'thinking':
        if (part.content || part.signature) {
          // Provider-executed tools have no tool-result part, so thinking
          // after them has to start the next segment or it replays first.
          if (current.toolCalls.some(isProviderExecutedToolCall)) {
            flushSegment()
          }
          pendingThinking.push({
            content: part.content,
            ...(part.signature && { signature: part.signature }),
            ...(part.redacted && { redacted: true }),
          })
          current.order.push({ type: 'thinking' })
        }
        break

      case 'structured-output':
        // Only emit completed structured responses into history. Streaming or
        // errored buffers would push malformed JSON into the next LLM turn's
        // assistant content. `raw` is the source of truth; `data` is the
        // defensive fallback for terminal-only completes that didn't ship raw.
        if (part.status === 'complete') {
          const serialized =
            part.raw !== ''
              ? part.raw
              : part.data !== undefined
                ? safeJsonStringify(part.data)
                : ''
          if (serialized !== '') {
            current.contentParts.push({ type: 'text', content: serialized })
            current.order.push({ type: 'text', text: serialized })
            current.structuredOutput = part
          }
        }
        break

      case 'ui-resource':
        // MCP Apps widget — rendered client-side only. It must never enter
        // model input, so it is intentionally dropped from the model message.
        break

      case 'activity':
        // Frontend-only AG-UI activity. Never converted into ModelMessage input.
        break

      case 'subagent': {
        // A child that a tool call started reports through the tool result.
        // A child of the adapter stays a card: the adapter keeps its own
        // history.
        const block =
          part.subagent.parentToolCallId === undefined &&
          !isAdapterChild(part.subagent.metadata)
            ? subagentHistoryText(part)
            : ''
        if (block !== '') current.cards.push(block)
        break
      }

      default:
        break
    }
  }

  // Flush any remaining accumulated content
  flushSegment()

  // Emit tool results from client tool-call parts with output or approval,
  // but only if not already covered by an explicit tool-result part above.
  // These are appended at the end since they don't have explicit tool-result
  // parts in the parts array to trigger inline emission.
  for (const part of uiMessage.parts) {
    if (part.type !== 'tool-call') continue

    // Output takes priority — if the tool has already produced a result,
    // emit the concrete output regardless of approval metadata.
    if (part.output !== undefined && !emittedToolResultIds.has(part.id)) {
      const textMark = textToolResultMark(part.output)
      messageList.push({
        role: 'tool',
        content: normalizeToolResult(part.output),
        toolCallId: part.id,
        ...(textMark && { metadata: { tanstack: textMark } }),
      })
      emittedToolResultIds.add(part.id)
    }

    // Approval response without output — emit approval status for iteration tracking
    if (
      part.output === undefined &&
      part.state === 'approval-responded' &&
      part.approval?.approved !== undefined &&
      !emittedToolResultIds.has(part.id)
    ) {
      const approved = part.approval.approved
      messageList.push({
        role: 'tool',
        content: approvalReplyContent(approved),
        toolCallId: part.id,
        metadata: {
          tanstack: approved
            ? APPROVAL_REPLY_MARK
            : { toolResultOutcome: 'denied' as const },
        },
      })
      emittedToolResultIds.add(part.id)
    }
  }

  // If no messages were produced (e.g., empty parts), emit a minimal assistant message
  if (messageList.length === 0) {
    messageList.push({
      ...assistantFields,
      role: 'assistant',
      content: null,
    })
  }

  return messageList
}

function thinkingToPart(
  thinking: NonNullable<ModelMessage['thinking']>[number],
): ThinkingPart {
  return {
    type: 'thinking',
    content: thinking.content,
    ...(thinking.signature && { signature: thinking.signature }),
    ...(thinking.redacted && { redacted: true }),
  }
}

function toolCallToPart(toolCall: ToolCall): ToolCallPart {
  // Model-message arguments are complete, so surface the parsed input.
  // A malformed arguments string just leaves `input` undefined.
  let input: unknown
  try {
    input = JSON.parse(toolCall.function.arguments)
  } catch {
    input = undefined
  }
  return {
    type: 'tool-call',
    id: toolCall.id,
    name: toolCall.function.name,
    arguments: toolCall.function.arguments,
    state: 'input-complete', // Model messages have complete arguments
    ...(input !== undefined && { input }),
    ...(toolCall.metadata !== undefined && { metadata: toolCall.metadata }),
  }
}

/**
 * Convert a ModelMessage to UIMessage
 *
 * This conversion creates a parts-based structure:
 * - content field → TextPart
 * - toolCalls array → ToolCallPart[]
 * - role="tool" messages should be converted separately and merged
 *
 * @param modelMessage - The ModelMessage to convert
 * @param id - Optional ID for the UIMessage (generated if not provided)
 * @returns A UIMessage with parts
 */
export function modelMessageToUIMessage(
  modelMessage: ModelMessage,
  id?: string,
): UIMessage {
  const parts: Array<MessagePart> = []
  const createdAt = coerceCreatedAt(modelMessage.createdAt)

  // Handle tool results (when role is "tool") - only produce tool-result part,
  // not a text part (the content IS the tool result, not display text)
  const structuredOutput =
    modelMessage.structuredOutput ??
    snapshotStructuredOutput(tanstackMetadata(modelMessage)?.structuredOutput)

  // A valid order map puts the blocks back in the order the model sent them.
  const ordered =
    modelMessage.role === 'assistant' && structuredOutput === undefined
      ? orderedAssistantBlocks(modelMessage)
      : undefined

  if (ordered) {
    for (const block of ordered) {
      if (block.type === 'text') {
        parts.push({ type: 'text', content: block.text })
      } else if (block.type === 'tool-call') {
        parts.push(toolCallToPart(block.toolCall))
      } else if (block.thinking.content || block.thinking.signature) {
        parts.push(thinkingToPart(block.thinking))
      }
    }
  } else {
    if (modelMessage.role === 'assistant' && modelMessage.thinking?.length) {
      for (const thinking of modelMessage.thinking) {
        if (!thinking.content && !thinking.signature) continue
        parts.push(thinkingToPart(thinking))
      }
    }

    if (modelMessage.role === 'assistant' && structuredOutput) {
      if (
        typeof modelMessage.content === 'string' &&
        modelMessage.content &&
        modelMessage.content !== structuredOutput.raw
      ) {
        const suffix = structuredOutput.raw
        const text =
          suffix !== '' && modelMessage.content.endsWith(suffix)
            ? modelMessage.content.slice(0, -suffix.length)
            : modelMessage.content
        if (text) parts.push({ type: 'text', content: text })
      }
      parts.push(structuredOutput)
    } else if (modelMessage.role === 'tool' && modelMessage.toolCallId) {
      const rawToolResultOutcome =
        tanstackMetadata(modelMessage)?.toolResultOutcome
      const toolResultOutcome = isToolResultOutcome(rawToolResultOutcome)
        ? rawToolResultOutcome
        : undefined
      const resultState =
        modelMessage.error === undefined && toolResultOutcome === undefined
          ? 'complete'
          : 'error'
      parts.push({
        type: 'tool-result',
        toolCallId: modelMessage.toolCallId,
        content: toolResultContent(modelMessage.content),
        state: resultState,
        ...(toolResultOutcome !== undefined && { outcome: toolResultOutcome }),
        ...(modelMessage.id !== undefined && { id: modelMessage.id }),
        ...(modelMessage.name !== undefined && { name: modelMessage.name }),
        ...(modelMessage.metadata !== undefined && {
          metadata: modelMessage.metadata,
        }),
        ...(createdAt !== undefined && { createdAt }),
        ...(modelMessage.error !== undefined && { error: modelMessage.error }),
      })
    } else if (Array.isArray(modelMessage.content)) {
      // Multimodal content - preserve all content parts as MessageParts
      for (const part of modelMessage.content) {
        parts.push(part)
      }
    } else {
      // String or null content
      const textContent = getTextContent(modelMessage.content)
      if (textContent) {
        parts.push({
          type: 'text',
          content: textContent,
        })
      }
    }

    // Handle tool calls
    if (modelMessage.toolCalls && modelMessage.toolCalls.length > 0) {
      for (const toolCall of modelMessage.toolCalls) {
        parts.push(toolCallToPart(toolCall))
      }
    }
  }

  const metadata =
    modelMessage.metadata &&
    withoutTanstackFields(modelMessage.metadata, PART_FIELDS)
  const ui: UIMessage = {
    id: id || generateMessageId(),
    role: modelMessage.role === 'tool' ? 'assistant' : modelMessage.role,
    parts,
    ...optionalName(modelMessage),
    ...(createdAt !== undefined && { createdAt }),
    ...(metadata !== undefined && { metadata }),
  }
  return appendUiResources(ui, tanstackMetadata(modelMessage)?.uiResources)
}

/**
 * Normalize a single AG-UI `MESSAGES_SNAPSHOT` message into a `UIMessage`.
 *
 * AG-UI snapshot messages use the wire shape `{ id, role, content }` and have
 * no `parts` array. Casting them directly to `UIMessage` is unsafe: any code
 * that later reads `message.parts` (e.g. the devtools `onToolCallStateChange`
 * handler) crashes with "Cannot read properties of undefined (reading 'find')".
 *
 * Each role is mapped to the canonical `UIMessage` shape, reusing
 * `modelMessageToUIMessage` for the roles that share `ModelMessage`'s structure.
 * The original AG-UI `id` is preserved so later `TEXT_MESSAGE_CONTENT` /
 * `TOOL_CALL_*` events still route by `messageId` (falling back to a generated
 * id only when the snapshot omits one). Messages that already carry `parts`
 * (e.g. a TanStack server echoing `UIMessage`s back over the wire) pass through
 * unchanged apart from ensuring an id.
 */
export function aguiSnapshotMessageToUIMessage(
  message: AGUIMessage | UIMessage,
): UIMessage {
  if ('parts' in message) {
    return applySnapshotMetadata(message, {
      ...message,
      id: message.id || generateMessageId(),
    })
  }

  const id = message.id || generateMessageId()

  switch (message.role) {
    case 'user':
      return applySnapshotMetadata(message, {
        id,
        role: 'user',
        parts: aguiUserContentToParts(message.content),
      })
    case 'assistant': {
      const metadata = tanstackMetadata(message)
      const toolCallMetadata = metadata?.toolCallMetadata
      const structuredOutput = snapshotStructuredOutput(
        metadata?.structuredOutput,
      )
      const toolCalls = message.toolCalls?.map((toolCall) => {
        const callMetadata =
          toolCallMetadata != null && typeof toolCallMetadata === 'object'
            ? (toolCallMetadata as Record<string, unknown>)[toolCall.id]
            : undefined
        return callMetadata !== undefined
          ? { ...toolCall, metadata: callMetadata }
          : toolCall
      })
      return applySnapshotMetadata(
        message,
        modelMessageToUIMessage(
          {
            role: 'assistant',
            content: message.content ?? null,
            ...optionalName(message),
            ...(toolCalls && { toolCalls }),
            ...(structuredOutput && { structuredOutput }),
          },
          id,
        ),
      )
    }
    case 'tool': {
      message = restoreToolResultOwnership(message)
      const createdAt =
        coerceCreatedAt(
          'createdAt' in message ? message.createdAt : undefined,
        ) ?? createdAtFromMetadata(message)
      return applySnapshotMetadata(
        message,
        modelMessageToUIMessage(
          {
            role: 'tool',
            content: isContentPartArray(message.content)
              ? message.content
              : aguiContentToContentParts(message.content),
            toolCallId: message.toolCallId,
            ...('name' in message && typeof message.name === 'string'
              ? { name: message.name }
              : {}),
            ...('id' in message && typeof message.id === 'string'
              ? { id: message.id }
              : {}),
            ...('metadata' in message && message.metadata != null
              ? { metadata: message.metadata }
              : {}),
            ...(createdAt !== undefined ? { createdAt } : {}),
            ...(message.error !== undefined && { error: message.error }),
          },
          id,
        ),
      )
    }
    case 'system':
    case 'developer':
      // `ModelMessage` has no system/developer role; build the part directly.
      return applySnapshotMetadata(message, {
        id,
        role: 'system',
        parts: message.content
          ? [{ type: 'text', content: message.content }]
          : [],
      })
    case 'reasoning': {
      const signature = encryptedValueFrom(message)
      const content = typeof message.content === 'string' ? message.content : ''
      return applySnapshotMetadata(message, {
        id,
        role: 'assistant',
        parts:
          content || signature !== undefined
            ? [
                {
                  type: 'thinking' as const,
                  content,
                  ...(signature !== undefined ? { signature } : {}),
                  ...redactedFrom(message),
                },
              ]
            : [],
      })
    }
    case 'activity':
      return applySnapshotMetadata(message, {
        id,
        role: 'activity',
        parts: [
          {
            type: 'activity',
            activityType: message.activityType,
            content: structuredClone(message.content),
          },
        ],
      })
    default:
      // Any future role has no text/parts equivalent today.
      return applySnapshotMetadata(message, {
        id,
        role: 'assistant',
        parts: [],
      })
  }
}

/**
 * Message parts are the source of truth: a message does not keep these
 * fields once they are parts.
 */
const PART_FIELDS = ['structuredOutput', 'uiResources'] as const
/**
 * The fields that describe a wire row: `createdAt` becomes the message's
 * `createdAt`, and `toolCallMetadata` goes onto each tool-call part
 * (docs/protocol/metadata.md).
 */
const WIRE_ROW_FIELDS = [
  ...PART_FIELDS,
  'createdAt',
  'toolCallMetadata',
] as const

/** `metadata` without the named `tanstack` fields. Undefined when nothing is left. */
function withoutTanstackFields(
  metadata: NonNullable<UIMessage['metadata']>,
  fields: ReadonlyArray<keyof TanStackMessageMetadata>,
): UIMessage['metadata'] {
  const tanstack = tanstackMetadata(metadata)
  if (tanstack === undefined) return metadata
  const rest = { ...tanstack }
  for (const field of fields) delete rest[field]
  const { tanstack: _wire, ...others } = metadata
  const kept =
    Object.keys(rest).length > 0 ? { ...others, tanstack: rest } : others
  return Object.keys(kept).length > 0 ? kept : undefined
}

/** Copy snapshot metadata when it is a record. Rebuild createdAt from tanstack.createdAt. */
function applySnapshotMetadata(source: object, ui: UIMessage): UIMessage {
  const normalizedParts = ui.parts.map((part) => normalizeMessagePart(part))
  if (normalizedParts !== ui.parts) ui = { ...ui, parts: normalizedParts }
  const name =
    'name' in source && typeof source.name === 'string'
      ? source.name
      : undefined
  let next = name !== undefined ? { ...ui, name } : ui

  let metadata: NonNullable<UIMessage['metadata']> | undefined
  if ('metadata' in source) {
    const raw = source.metadata
    if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) {
      metadata = raw as NonNullable<UIMessage['metadata']>
      const kept = withoutTanstackFields(metadata, WIRE_ROW_FIELDS)
      if (kept !== undefined) {
        next = { ...next, metadata: kept }
      } else {
        const { metadata: _dropped, ...rest } = next
        next = rest
      }
    }
  }

  const createdAt =
    coerceCreatedAt(next.createdAt) ??
    (metadata !== undefined ? createdAtFromMetadata(metadata) : undefined)
  if (createdAt !== undefined && !Object.is(createdAt, next.createdAt)) {
    next = { ...next, createdAt }
  } else if (createdAt === undefined && next.createdAt !== undefined) {
    const { createdAt: _invalid, ...rest } = next
    next = rest
  }

  return appendUiResources(next, tanstackMetadata(metadata)?.uiResources)
}

function snapshotStructuredOutput(
  value: TanStackMessageMetadata['structuredOutput'],
): StructuredOutputPart | undefined {
  if (
    value == null ||
    (value.status !== 'streaming' &&
      value.status !== 'complete' &&
      value.status !== 'error') ||
    typeof value.raw !== 'string'
  ) {
    return undefined
  }
  const base = {
    type: 'structured-output' as const,
    raw: value.raw,
    ...(value.partial !== undefined ? { partial: value.partial } : {}),
    ...(value.reasoning ? { reasoning: value.reasoning } : {}),
    ...(value.errorMessage !== undefined
      ? { errorMessage: value.errorMessage }
      : {}),
  }
  if (value.status !== 'complete') return { ...base, status: value.status }
  // A complete part must carry `data`. Drop a malformed snapshot so the
  // message falls back to plain text.
  if (value.data === undefined) return undefined
  return { ...base, status: 'complete', data: value.data }
}

/**
 * Convert AG-UI user message content into `UIMessage` parts.
 *
 * AG-UI user content is either a plain string or a multimodal array whose text
 * entries use `{ type: 'text', text }` (vs. TanStack's `{ type: 'text', content }`).
 * Text entries are rewritten to the TanStack shape; image/audio/video/document
 * entries already match `ContentPart` and pass through.
 */
function aguiUserContentToParts(
  content: Extract<AGUIMessage, { role: 'user' }>['content'],
): Array<MessagePart> {
  const converted = aguiContentToContentParts(content)
  return typeof converted === 'string'
    ? converted
      ? [{ type: 'text', content: converted }]
      : []
    : converted
}

/** Convert wire content parts. Data, url, and file sources pass through. */
export function aguiContentToContentParts(
  content: Extract<AGUIMessage, { role: 'user' }>['content'],
): string | Array<ContentPart> {
  if (typeof content === 'string') return content
  return content.map((part) => {
    if (part.type !== 'text') return part
    const { text, ...rest } = part
    return { ...rest, content: text }
  })
}

/** The live `approval` of a tool call, from its stored result row. */
function storedApproval(row: ModelMessage): ToolCallPart['approval'] {
  const approval: unknown = tanstackMetadata(row)?.approval
  if (!isRecord(approval) || typeof approval.id !== 'string') return undefined
  return {
    id: approval.id,
    needsApproval: true,
    ...(typeof approval.approved === 'boolean' && {
      approved: approval.approved,
    }),
  }
}

/**
 * An assistant message with only whitespace text: no tool calls, results,
 * or thinking. `StreamProcessor` drops one at the end of a stream (some
 * models, such as Gemini, answer only a newline during auto-continuation), so the
 * reload drops it too.
 */
export function isWhitespaceOnlyMessage(message: UIMessage): boolean {
  return (
    message.parts.length > 0 &&
    message.parts.every(
      (part) => part.type === 'text' && part.content.trim() === '',
    )
  )
}

/**
 * Count the UIMessages that `modelMessagesToUIMessages` produces without
 * allocating UIMessage or MessagePart wrappers.
 */
export function countUIMessagesFromModelMessages(
  modelMessages: Array<ModelMessage>,
): number {
  let count = 0
  let currentAssistantId: string | null = null
  let assistantHasParts = false
  let assistantHasVisibleContent = false
  let assistantStopError = false

  const flushAssistant = () => {
    if (currentAssistantId === null) return
    if (
      !assistantHasParts ||
      assistantHasVisibleContent ||
      assistantStopError
    ) {
      count++
    }
    currentAssistantId = null
  }

  for (const msg of modelMessages) {
    if (msg.role === 'tool') {
      if (msg.toolCallId !== undefined && currentAssistantId !== null) {
        const content = toolResultContent(msg.content)
        const rawToolResultOutcome = tanstackMetadata(msg)?.toolResultOutcome
        const toolResultOutcome = isToolResultOutcome(rawToolResultOutcome)
          ? rawToolResultOutcome
          : undefined
        if (
          msg.error === undefined &&
          toolResultOutcome === undefined &&
          typeof content === 'string' &&
          content.includes('"pendingExecution"')
        ) {
          const parsed = parseToolOutput(content, msg.metadata)
          if (
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            (parsed as Record<string, unknown>).pendingExecution === true
          ) {
            continue
          }
        }
        assistantHasParts = true
        assistantHasVisibleContent = true
      } else {
        flushAssistant()
        count++
      }
      continue
    }

    if (msg.role !== 'assistant') {
      flushAssistant()
      count++
      continue
    }

    const segment =
      currentAssistantId !== null &&
      (msg.id === currentAssistantId ||
        isAssistantSegmentOf(msg.id, currentAssistantId))
    if (!segment) {
      flushAssistant()
      currentAssistantId = msg.id ?? ''
      assistantHasParts = false
      assistantHasVisibleContent = false
      assistantStopError = tanstackMetadata(msg)?.stopReason === 'error'
    }

    if (msg.thinking?.length) {
      for (const t of msg.thinking) {
        if (t.content || t.signature) {
          assistantHasParts = true
          assistantHasVisibleContent = true
          break
        }
      }
    }
    const structuredOutput =
      msg.structuredOutput ??
      snapshotStructuredOutput(tanstackMetadata(msg)?.structuredOutput)
    if (structuredOutput) {
      assistantHasParts = true
      assistantHasVisibleContent = true
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        assistantHasParts = true
        if (part.type !== 'text' || part.content.trim() !== '') {
          assistantHasVisibleContent = true
          break
        }
      }
    } else {
      const textContent = getTextContent(msg.content)
      if (textContent) {
        assistantHasParts = true
        if (textContent.trim() !== '') {
          assistantHasVisibleContent = true
        }
      }
    }
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      assistantHasParts = true
      assistantHasVisibleContent = true
    }
    const uiResources = tanstackMetadata(msg)?.uiResources
    if (Array.isArray(uiResources) && uiResources.some(isUiResourcePart)) {
      assistantHasParts = true
      assistantHasVisibleContent = true
    }
  }

  flushAssistant()
  return count
}

/**
 * Convert an array of ModelMessages to UIMessages
 *
 * This handles merging tool result messages with their corresponding assistant
 * messages, and assistant segments that share the same stable message ID.
 *
 * @param modelMessages - Array of ModelMessages to convert
 * @returns Array of UIMessages
 */
export function modelMessagesToUIMessages(
  modelMessages: Array<ModelMessage>,
): Array<UIMessage> {
  const uiMessages: Array<UIMessage> = []
  let currentAssistantMessage: UIMessage | null = null
  // The stored id of the current assistant message: its later rows merge.
  let currentStoredId = ''
  // A store that chat() did not write can repeat an id. A later message
  // takes the first free name after it (`-2`, `-3`, …), so every message id
  // is unique.
  const ids = new Set<string>()
  const push = (message: UIMessage) => {
    const base = message.id
    for (let n = 2; ids.has(message.id); n++) message.id = `${base}-${n}`
    ids.add(message.id)
    uiMessages.push(message)
  }

  for (const msg of modelMessages) {
    if (msg.role === 'tool') {
      // Tool result - merge into the last assistant message if possible
      if (
        msg.toolCallId !== undefined &&
        currentAssistantMessage &&
        currentAssistantMessage.role === 'assistant'
      ) {
        const content = toolResultContent(msg.content)
        const rawToolResultOutcome = tanstackMetadata(msg)?.toolResultOutcome
        const toolResultOutcome = isToolResultOutcome(rawToolResultOutcome)
          ? rawToolResultOutcome
          : undefined
        const toolCallPart = currentAssistantMessage.parts.find(
          (part): part is ToolCallPart =>
            part.type === 'tool-call' && part.id === msg.toolCallId,
        )

        // The approval flow's reply is not a tool output: the user approved
        // or denied a call that has not run yet. Keep the call in
        // approval-responded state and skip the synthetic tool-result row so
        // re-hydration never treats it as done. A reply whose call the store
        // lost still shows, as a result.
        const isApproved =
          msg.error === undefined &&
          toolResultOutcome === undefined &&
          isApprovalReply(msg)
        if (toolCallPart && (isApproved || isDenialReply(msg))) {
          toolCallPart.state = 'approval-responded'
          toolCallPart.approval = {
            id: `approval_${msg.toolCallId}`,
            needsApproval: true,
            approved: isApproved,
          }
          continue
        }

        const resultState =
          msg.error === undefined && toolResultOutcome === undefined
            ? 'complete'
            : 'error'

        if (toolCallPart) {
          toolCallPart.output =
            typeof content === 'string'
              ? parseToolOutput(content, msg.metadata)
              : content
          toolCallPart.state = resultState
          const approval = storedApproval(msg)
          if (approval) toolCallPart.approval = approval
          // Only the app keys. The tool-result part keeps the full metadata.
          const resultMetadata = appMetadata(msg.metadata)
          if (resultMetadata !== undefined) {
            toolCallPart.resultMetadata = resultMetadata
          } else {
            delete toolCallPart.resultMetadata
          }
        }

        currentAssistantMessage.parts.push({
          type: 'tool-result',
          toolCallId: msg.toolCallId,
          content,
          state: resultState,
          ...(toolResultOutcome !== undefined && {
            outcome: toolResultOutcome,
          }),
          ...(msg.id !== undefined &&
            msg.id !== currentAssistantMessage.id && { id: msg.id }),
          ...(msg.name !== undefined && { name: msg.name }),
          ...(msg.metadata !== undefined && { metadata: msg.metadata }),
          ...optionalCreatedAt(msg),
          ...(msg.error !== undefined && { error: msg.error }),
        })
      } else {
        // No assistant message to merge into, create a standalone one
        push(modelMessageToUIMessage(msg, msg.id))
      }
    } else {
      // Regular message. Preserve a persisted stable id so a hydrated message
      // keeps the same identity as its live stream (enables in-place resume).
      const uiMessage = modelMessageToUIMessage(msg, msg.id)
      if (
        msg.role === 'assistant' &&
        currentAssistantMessage &&
        (msg.id === currentStoredId ||
          isAssistantSegmentOf(msg.id, currentStoredId))
      ) {
        currentAssistantMessage.parts.push(...uiMessage.parts)
        continue
      }
      currentStoredId = uiMessage.id
      push(uiMessage)

      // Track assistant messages for potential tool result merging
      if (msg.role === 'assistant') {
        currentAssistantMessage = uiMessage
      } else {
        currentAssistantMessage = null
      }
    }
  }

  return uiMessages.filter(
    (message) =>
      message.role !== 'assistant' ||
      !isWhitespaceOnlyMessage(message) ||
      tanstackMetadata(message)?.stopReason === 'error',
  )
}

/**
 * Normalize a message (UIMessage or ModelMessage) to a UIMessage
 * Ensures the message has an ID and createdAt timestamp
 *
 * @param message - Either a UIMessage or ModelMessage
 * @param generateId - Function to generate a message ID if needed
 * @returns A UIMessage with guaranteed id and createdAt
 */
export function normalizeToUIMessage(
  message: UIMessage | ModelMessage,
  generateId: () => string,
): UIMessage {
  if ('parts' in message) {
    // Already a UIMessage
    const parts = message.parts.map((part) => normalizeMessagePart(part))
    return {
      ...message,
      parts,
      id: message.id || generateId(),
      createdAt: coerceCreatedAt(message.createdAt) ?? new Date(),
    }
  } else {
    // ModelMessage - convert to UIMessage
    return {
      ...modelMessageToUIMessage(message, generateId()),
      createdAt: coerceCreatedAt(message.createdAt) ?? new Date(),
    }
  }
}

/**
 * The id of an assistant message that no text or tool-call parent names: the
 * id of its first reasoning message or tool call, or `-2`, `-3`, … after it
 * when a message already has that id (an adapter can reuse its ids). The
 * id of a redacted block loses its `redacted_thinking-` prefix: on the wire
 * that prefix marks each reasoning id built from the message id as redacted.
 * StreamProcessor and chat() both name such a message this way, so the
 * reload keeps the live id.
 */
export function freeMessageId(
  firstId: string,
  messages: ReadonlyArray<{ id?: string }>,
): string {
  const base = isRedactedThinkingId(firstId)
    ? firstId.slice(REDACTED_THINKING_ID_PREFIX.length)
    : firstId
  const taken = new Set(messages.map((message) => message.id))
  // Of the first `taken.size + 1` names, one is free: the loop ends there.
  let id = base
  for (let n = 2; n <= taken.size + 1 && taken.has(id); n++) id = `${base}-${n}`
  return id
}

/**
 * Generate a unique message ID
 */
export function generateMessageId(): string {
  return `msg-${Date.now()}-${Math.random().toString(36).substring(7)}`
}
