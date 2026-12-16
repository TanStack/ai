import type { AnyActivityTypeDefinition } from '@tanstack/ai/client'
import type {
  MessagePart,
  ToolApprovalInterrupt,
  ToolCallPart,
  ToolResultPart,
  UIMessage,
} from '../types'
import type {
  ChatUIInterrupt,
  ChatUIPartKey,
  ChatUISelectInput,
  ChatUISelectedMessage,
  ChatUISelectedPart,
  ChatUISelection,
} from './types'

const PART_KEY_BY_TYPE: Record<string, ChatUIPartKey> = {
  text: 'text',
  image: 'image',
  audio: 'audio',
  video: 'video',
  document: 'document',
  thinking: 'thinking',
  activity: 'activity',
  'tool-call': 'toolCall',
  'tool-result': 'toolResult',
  'structured-output': 'structuredOutput',
  'ui-resource': 'uiResource',
  subagent: 'subagent',
}

export function partTypeToKey(type: string): ChatUIPartKey | string {
  const mapped = PART_KEY_BY_TYPE[type]
  if (mapped) return mapped
  return type.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

export function collectInlineToolNames(
  toolInterrupts?: Record<string, unknown>,
  mappedToolNames?: ReadonlyArray<string>,
): Array<string> {
  const listPlaced = new Set(Object.keys(toolInterrupts ?? {}))
  return (mappedToolNames ?? []).filter((name) => !listPlaced.has(name))
}

export function resolveInterruptComponent(
  interrupt: ChatUIInterrupt,
  interruptsMap:
    | {
        tools?: Record<string, unknown>
        generic?: Record<string, unknown>
        unbound?: unknown
      }
    | undefined,
): unknown {
  if (!interruptsMap) return undefined
  if (interrupt.kind === 'tool-approval') {
    return interruptsMap.tools?.[interrupt.toolName]
  }
  if (interrupt.kind === 'unbound') {
    if (interruptsMap.unbound !== undefined) {
      return interruptsMap.unbound
    }
    return interruptsMap.generic?.fallback
  }
  const generic = interruptsMap.generic
  if (!generic) return undefined
  const definitionId =
    'definitionId' in interrupt && typeof interrupt.definitionId === 'string'
      ? interrupt.definitionId
      : undefined
  if (definitionId && definitionId !== 'fallback') {
    const registered = generic[definitionId]
    if (registered) return registered
  }
  return generic.fallback
}

function isToolCallPart(part: MessagePart): part is ToolCallPart {
  return part.type === 'tool-call'
}

function isToolResultPart(part: MessagePart): part is ToolResultPart {
  return part.type === 'tool-result'
}

function isToolApproval(
  interrupt: ChatUIInterrupt,
): interrupt is ToolApprovalInterrupt {
  return interrupt.kind === 'tool-approval'
}

const EMPTY_STRINGS: ReadonlyArray<string> = []
const EMPTY_RESULTS: ReadonlyArray<ToolResultPart> = []

interface MessageToolInfo {
  readonly callIds: ReadonlyArray<string>
  readonly results: ReadonlyArray<ToolResultPart>
  readonly hasDirectToolParts: boolean
}

const messageToolInfoCache = new WeakMap<UIMessage, MessageToolInfo>()
const selectedMessageCache = new WeakMap<
  UIMessage,
  ChatUISelectedMessage<any>
>()
const simplePartCache = new WeakMap<MessagePart, ChatUISelectedPart>()
const toolCallPartCache = new WeakMap<
  ToolCallPart,
  {
    result: ToolResultPart | undefined
    interrupt: ToolApprovalInterrupt | undefined
    selected: ChatUISelectedPart
  }
>()
const toolResultPartCache = new WeakMap<
  ToolResultPart,
  { matched: boolean; selected: ChatUISelectedPart }
>()

function collectNestedToolParts(
  messages: ReadonlyArray<UIMessage>,
  callIds: Array<string>,
  results: Array<ToolResultPart>,
): void {
  for (const message of messages) {
    const nested = getMessageToolInfo(message)
    for (const id of nested.callIds) callIds.push(id)
    for (const res of nested.results) results.push(res)
  }
}

function getMessageToolInfo(message: UIMessage): MessageToolInfo {
  const cached = messageToolInfoCache.get(message)
  if (cached) return cached

  let callIds: Array<string> | undefined
  let results: Array<ToolResultPart> | undefined
  let hasDirectToolParts = false

  for (const part of message.parts) {
    if (isToolCallPart(part)) {
      hasDirectToolParts = true
      callIds ??= []
      callIds.push(part.id)
    } else if (isToolResultPart(part)) {
      hasDirectToolParts = true
      results ??= []
      results.push(part)
    } else if (part.type === 'subagent') {
      callIds ??= []
      results ??= []
      collectNestedToolParts(part.subagent.messages, callIds, results)
    }
  }

  const info: MessageToolInfo = {
    callIds: callIds && callIds.length > 0 ? callIds : EMPTY_STRINGS,
    results: results && results.length > 0 ? results : EMPTY_RESULTS,
    hasDirectToolParts,
  }
  messageToolInfoCache.set(message, info)
  return info
}

function collectToolParts(
  messages: ReadonlyArray<UIMessage>,
  callIds: Set<string>,
  resultsByCallId: Map<string, ToolResultPart>,
): void {
  for (const message of messages) {
    const info = getMessageToolInfo(message)
    for (const id of info.callIds) callIds.add(id)
    for (const res of info.results) resultsByCallId.set(res.toolCallId, res)
  }
}

export function selectChatInterrupts(
  input: Pick<ChatUISelectInput, 'messages' | 'interrupts' | 'inlineToolNames'>,
): Array<ChatUIInterrupt> {
  const interrupts = input.interrupts ?? []
  if (interrupts.length === 0) return []
  const inlineToolNames = input.inlineToolNames
  if (!inlineToolNames || inlineToolNames.length === 0) {
    return [...interrupts]
  }
  const inlineSet = new Set(inlineToolNames)
  let hasRelevantApproval = false
  for (const interrupt of interrupts) {
    if (isToolApproval(interrupt) && inlineSet.has(interrupt.toolName)) {
      hasRelevantApproval = true
      break
    }
  }
  if (!hasRelevantApproval) return [...interrupts]

  const callIds = new Set<string>()
  for (const message of input.messages) {
    for (const id of getMessageToolInfo(message).callIds) {
      callIds.add(id)
    }
  }
  return interrupts.filter((interrupt) => {
    if (!isToolApproval(interrupt)) return true
    if (!inlineSet.has(interrupt.toolName)) return true
    return !callIds.has(interrupt.toolCallId)
  })
}

export function selectChatUI<
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> | undefined =
    undefined,
>(input: ChatUISelectInput<TActivities>): ChatUISelection<TActivities> {
  const messages = input.messages
  const interrupts = input.interrupts ?? []
  const inlineToolNames = new Set(input.inlineToolNames ?? [])

  const resultsByCallId = new Map<string, ToolResultPart>()
  const callIds = new Set<string>()
  collectToolParts(messages, callIds, resultsByCallId)

  const approvalByCallId = new Map<string, ToolApprovalInterrupt>()
  for (const interrupt of interrupts) {
    if (isToolApproval(interrupt)) {
      approvalByCallId.set(interrupt.toolCallId, interrupt)
    }
  }

  const selectedMessages: Array<ChatUISelectedMessage<TActivities>> =
    messages.map((message) => {
      const info = getMessageToolInfo(message)
      const cached = selectedMessageCache.get(message) as
        | ChatUISelectedMessage<TActivities>
        | undefined
      if (!info.hasDirectToolParts && cached) {
        return cached
      }

      const nextParts: Array<ChatUISelectedPart> = []
      let allSame =
        cached !== undefined && cached.parts.length === message.parts.length
      for (let i = 0; i < message.parts.length; i++) {
        const part = message.parts[i]
        if (!part) continue
        const selectedPart = toSelectedPart(
          part,
          resultsByCallId,
          approvalByCallId,
          callIds,
        )
        if (allSame && cached && cached.parts[i] !== selectedPart) {
          allSame = false
        }
        nextParts.push(selectedPart)
      }

      if (allSame && cached) {
        return cached
      }

      const selected: ChatUISelectedMessage<TActivities> = {
        message,
        parts: nextParts,
      }
      selectedMessageCache.set(message, selected)
      return selected
    })

  return {
    messages: selectedMessages,
    interrupts: interrupts.filter((interrupt) => {
      if (!isToolApproval(interrupt)) return true
      if (!inlineToolNames.has(interrupt.toolName)) return true
      return !callIds.has(interrupt.toolCallId)
    }),
  }
}

function toSelectedPart(
  part: MessagePart,
  resultsByCallId: Map<string, ToolResultPart>,
  approvalByCallId: Map<string, ToolApprovalInterrupt>,
  callIds: Set<string>,
): ChatUISelectedPart {
  if (isToolCallPart(part)) {
    const result = resultsByCallId.get(part.id)
    const interrupt = approvalByCallId.get(part.id)
    const cached = toolCallPartCache.get(part)
    if (cached && cached.result === result && cached.interrupt === interrupt) {
      return cached.selected
    }
    const selected: ChatUISelectedPart = {
      key: 'toolCall',
      part,
      ...(result ? { result } : {}),
      ...(interrupt ? { interrupt } : {}),
      input: part.input,
      output: part.output,
    }
    toolCallPartCache.set(part, { result, interrupt, selected })
    return selected
  }

  if (isToolResultPart(part)) {
    const matched = callIds.has(part.toolCallId)
    const cached = toolResultPartCache.get(part)
    if (cached && cached.matched === matched) {
      return cached.selected
    }
    const selected: ChatUISelectedPart = {
      key: 'toolResult',
      part,
      matched,
    }
    toolResultPartCache.set(part, { matched, selected })
    return selected
  }

  const cachedSimple = simplePartCache.get(part)
  if (cachedSimple) return cachedSimple
  const selected: ChatUISelectedPart = {
    key: partTypeToKey(part.type) as Exclude<
      ChatUIPartKey,
      'toolCall' | 'toolResult'
    >,
    part,
  }
  simplePartCache.set(part, selected)
  return selected
}

export function automaticPartsForMessage(
  selected: Pick<ChatUISelectedMessage, 'parts'>,
): Array<ChatUISelectedPart> {
  return selected.parts.filter(
    (part) => !(part.key === 'toolResult' && part.matched),
  )
}

export function selectMessageUI<
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> | undefined =
    undefined,
>(
  message: UIMessage<any, unknown, undefined, TActivities>,
  input: Omit<ChatUISelectInput, 'messages'>,
): ChatUISelectedMessage<TActivities> {
  return (
    selectChatUI({ ...input, messages: [message] }).messages[0] ?? {
      message,
      parts: [],
    }
  )
}
