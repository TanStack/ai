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

interface MessageCacheEntry<
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> | undefined =
    any,
> {
  readonly callIds: ReadonlyArray<string>
  readonly results: ReadonlyArray<ToolResultPart>
  readonly hasDirectToolParts: boolean
  simpleSelected: ChatUISelectedMessage<TActivities> | undefined
  toolSelected: ChatUISelectedMessage<TActivities> | undefined
}

const messageCache = new WeakMap<UIMessage, MessageCacheEntry>()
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
    const nested = getMessageCacheEntry(message)
    for (const id of nested.callIds) callIds.push(id)
    for (const res of nested.results) results.push(res)
  }
}

function detachSelected<T extends ChatUISelectedMessage<any>>(selected: T): T {
  return { ...selected, parts: selected.parts.slice() }
}

function getMessageCacheEntry(message: UIMessage): MessageCacheEntry {
  const cached = messageCache.get(message)
  // A frozen snapshot cannot change under the cache. A mutable message can.
  if (cached && Object.isFrozen(message)) return cached

  let callIds: Array<string> | undefined
  let results: Array<ToolResultPart> | undefined
  let hasDirectToolParts = false

  for (let i = 0; i < message.parts.length; i++) {
    const part = message.parts[i]
    if (!part) continue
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

  let simpleSelected: ChatUISelectedMessage<any> | undefined
  if (!hasDirectToolParts) {
    const partsLen = message.parts.length
    const nextParts = new Array<ChatUISelectedPart>(partsLen)
    for (let i = 0; i < partsLen; i++) {
      const part = message.parts[i]
      if (!part) continue
      nextParts[i] = toSelectedSimplePart(part)
    }
    simpleSelected = {
      message,
      parts: nextParts,
    }
  }

  const entry: MessageCacheEntry = {
    callIds: callIds && callIds.length > 0 ? callIds : EMPTY_STRINGS,
    results: results && results.length > 0 ? results : EMPTY_RESULTS,
    hasDirectToolParts,
    simpleSelected,
    toolSelected: undefined,
  }
  if (Object.isFrozen(message)) messageCache.set(message, entry)
  return entry
}

function filterStandaloneInterrupts(
  interrupts: ReadonlyArray<ChatUIInterrupt>,
  inlineSet: ReadonlySet<string>,
  callIds: ReadonlySet<string>,
): Array<ChatUIInterrupt> {
  return interrupts.filter((interrupt) => {
    if (!isToolApproval(interrupt)) return true
    if (!inlineSet.has(interrupt.toolName)) return true
    return !callIds.has(interrupt.toolCallId)
  })
}

export function selectChatInterrupts<
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> | undefined =
    undefined,
>(
  input: Pick<
    ChatUISelectInput<TActivities>,
    'messages' | 'interrupts' | 'inlineToolNames'
  >,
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
  for (let i = 0; i < input.messages.length; i++) {
    const message = input.messages[i]
    if (!message) continue
    const ids = getMessageCacheEntry(message).callIds
    for (let j = 0; j < ids.length; j++) {
      const id = ids[j]
      if (id !== undefined) callIds.add(id)
    }
  }
  return filterStandaloneInterrupts(interrupts, inlineSet, callIds)
}

export function selectChatUI<
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> | undefined =
    undefined,
>(input: ChatUISelectInput<TActivities>): ChatUISelection<TActivities> {
  const messages = input.messages
  const interrupts = input.interrupts ?? []
  const len = messages.length
  const selectedMessages = new Array<ChatUISelectedMessage<TActivities>>(len)

  let callIds: Set<string> | undefined
  let resultsByCallId: Map<string, ToolResultPart> | undefined
  let hasToolMessages = false

  for (let i = 0; i < len; i++) {
    const message = messages[i]
    if (!message) continue
    const entry = getMessageCacheEntry(message)
    if (entry.callIds.length > 0) {
      callIds ??= new Set()
      for (let j = 0; j < entry.callIds.length; j++) {
        const id = entry.callIds[j]
        if (id !== undefined) callIds.add(id)
      }
    }
    if (entry.results.length > 0) {
      resultsByCallId ??= new Map()
      for (let j = 0; j < entry.results.length; j++) {
        const res = entry.results[j]
        if (res) resultsByCallId.set(res.toolCallId, res)
      }
    }
    if (!entry.hasDirectToolParts && entry.simpleSelected) {
      selectedMessages[i] = detachSelected(entry.simpleSelected)
    } else {
      hasToolMessages = true
    }
  }

  let approvalByCallId: Map<string, ToolApprovalInterrupt> | undefined
  if (interrupts.length > 0 && hasToolMessages) {
    for (let i = 0; i < interrupts.length; i++) {
      const interrupt = interrupts[i]
      if (interrupt && isToolApproval(interrupt)) {
        approvalByCallId ??= new Map()
        approvalByCallId.set(interrupt.toolCallId, interrupt)
      }
    }
  }

  if (hasToolMessages) {
    for (let i = 0; i < len; i++) {
      if (selectedMessages[i] !== undefined) continue
      const message = messages[i]
      if (!message) continue
      const entry = getMessageCacheEntry(message)
      const prevSelected = entry.toolSelected
      const partsLen = message.parts.length
      const nextParts = new Array<ChatUISelectedPart>(partsLen)
      let allSame =
        prevSelected !== undefined && prevSelected.parts.length === partsLen

      for (let j = 0; j < partsLen; j++) {
        const part = message.parts[j]
        if (!part) continue
        const selectedPart = toSelectedPart(
          part,
          resultsByCallId,
          approvalByCallId,
          callIds,
        )
        if (allSame && prevSelected && prevSelected.parts[j] !== selectedPart) {
          allSame = false
        }
        nextParts[j] = selectedPart
      }

      if (allSame && prevSelected) {
        selectedMessages[i] = detachSelected(prevSelected)
      } else {
        const selected: ChatUISelectedMessage<TActivities> = {
          message,
          parts: nextParts,
        }
        entry.toolSelected = selected
        selectedMessages[i] = detachSelected(selected)
      }
    }
  }

  let filteredInterrupts: Array<ChatUIInterrupt>
  if (interrupts.length === 0) {
    filteredInterrupts = []
  } else if (!input.inlineToolNames || input.inlineToolNames.length === 0) {
    filteredInterrupts = [...interrupts]
  } else {
    const inlineSet = new Set(input.inlineToolNames)
    filteredInterrupts = interrupts.filter((interrupt) => {
      if (!isToolApproval(interrupt)) return true
      if (!inlineSet.has(interrupt.toolName)) return true
      return !callIds?.has(interrupt.toolCallId)
    })
  }

  return {
    messages: selectedMessages,
    interrupts: filteredInterrupts,
  }
}

function toSelectedSimplePart(part: MessagePart): ChatUISelectedPart {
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

function toSelectedPart(
  part: MessagePart,
  resultsByCallId: ReadonlyMap<string, ToolResultPart> | undefined,
  approvalByCallId: ReadonlyMap<string, ToolApprovalInterrupt> | undefined,
  callIds: ReadonlySet<string> | undefined,
): ChatUISelectedPart {
  if (isToolCallPart(part)) {
    const result = resultsByCallId?.get(part.id)
    const interrupt = approvalByCallId?.get(part.id)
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
    const matched = callIds ? callIds.has(part.toolCallId) : false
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

  return toSelectedSimplePart(part)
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
