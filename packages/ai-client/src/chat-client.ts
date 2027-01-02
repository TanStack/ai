import {
  EventType,
  INTERRUPT_BINDING_VERSION,
  StreamProcessor,
  cloneAndDeepFreezeJson,
  convertSchemaToJsonSchema,
  copyThinkingStepOf,
  generateMessageId,
  hashSchemaInput,
  isStandardSchema,
  mergeMetadata,
  normalizeApprovalSchema,
  normalizeToUIMessage,
  readInterruptBinding,
  restoreInboundChunk,
  sandboxApprovalActivity,
  subagentInputOf,
  tanstackMetadata,
  validateWithStandardSchema,
  withInterruptBinding,
} from '@tanstack/ai/client'
import {
  ByokBlockedError,
  ByokMissingError,
  ByokUnresolvedProviderError,
} from '@tanstack/ai/byok'
import {
  byokFallbackProviderId,
  prepareResolvedByokHeaders,
  resolveByokProviderId,
} from './byok/resolve'
import { rejectClientResultMetadata } from './client-tool-utils'
import { isMcpSnapshot, scheduleStreamingSnapshot } from './devtools-internal'
import { createNoOpChatDevtoolsBridge } from './devtools-noop'
import {
  anySignal,
  fetcherToConnectionAdapter,
  getChunkRunId,
  normalizeConnectionAdapter,
} from './connection-adapters'
import { ChatPersistor } from './client-persistor'
import { ClearedStreamTracker } from './cleared-stream-tracker'
import { normalizeMessagesDates } from './message-date-normalizer'
import { InterruptManager } from './interrupt-manager'
import { TextPacer } from './text-pacer'
import type {
  AnyActivityTypeDefinition,
  AnyClientTool,
  ContentPart,
  Interrupt,
  InterruptDefinition,
  InterruptSubmissionError,
  ModelMessage,
  RunAgentResumeItem,
  SchemaInput,
  StreamChunk,
  ToolResultOutcome,
} from '@tanstack/ai/client'
import type { ByokClient } from './byok'
import type {
  ChatHydrateOptions,
  ChatRunConfig,
  ChatHydrationResult,
  ConnectionAdapter,
  SubscribeConnectionAdapter,
} from './connection-adapters'
import type {
  ChatClientEventEmitter,
  ChatClientRunEventContext,
} from './events'
import type {
  AIDevtoolsChatSnapshot,
  ChatDevtoolsBridge,
  ChatDevtoolsBridgeOptions,
} from './devtools'
import {
  createAtom,
  freezeSnapshotMessages,
  freezeSnapshotPart,
  patchAtom,
  subscribeAtom,
} from './snapshot-atom'
import type { Atom } from './snapshot-atom'
import type {
  BoundInterrupts,
  ChatClientOptions,
  ChatClientSnapshot,
  ChatClientState,
  ChatFetcher,
  ChatInterruptState,
  ResolvableChatInterrupt,
  ChatPendingInterrupt,
  ChatResumeSnapshot,
  ChatResumeState,
  ConnectionStatus,
  MessagePart,
  MultimodalContent,
  QueueBusyReason,
  QueueOption,
  QueueStrategy,
  QueuedMessage,
  SendMessageOptions,
  SubagentHandle,
  ToolCallPart,
  ToolResultPart,
  UIMessage,
  WhenBusy,
} from './types'
import type {
  InterruptManagerChangeSource,
  InterruptManagerSubmission,
} from './interrupt-manager'

/** Internal queue entry — public {@link QueuedMessage} plus optional per-send body. */
interface InternalQueuedMessage extends QueuedMessage {
  body?: Record<string, any>
}

const STREAM_PROCESSING_BUDGET_MS = 8

function subagentCardFields(subagent: SubagentHandle) {
  const { input: _old, ...card } = subagent
  const input = subagentInputOf(card.metadata)
  return input === undefined ? card : { ...card, input }
}

function messageHasSubagentPart(message: UIMessage): boolean {
  for (let i = 0; i < message.parts.length; i++) {
    if (message.parts[i]?.type === 'subagent') return true
  }
  return false
}

function structuredOutputRaw(messages: ReadonlyArray<UIMessage>): string {
  let raw = ''
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      if (part.type === 'structured-output') raw += part.raw
    }
  }
  return raw
}

type SchedulerWithYield = {
  yield?: () => Promise<void>
}

/**
 * Wait for `promise`, but reject with an AbortError once `signal` aborts.
 * A client tool that never settles must not block stop().
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort)
    })
  })
}

function yieldToHost(): Promise<void> {
  const { scheduler } = globalThis as typeof globalThis & {
    scheduler?: SchedulerWithYield
  }
  if (scheduler?.yield) return scheduler.yield()
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function assertUniqueInterruptDefinitions(
  interrupts:
    | ReadonlyArray<InterruptDefinition<any, any, any, any>>
    | undefined,
): void {
  const ids = new Set<string>()
  for (const interrupt of interrupts ?? []) {
    if (ids.has(interrupt.id)) {
      throw new Error(`Duplicate interrupt definition id: ${interrupt.id}`)
    }
    ids.add(interrupt.id)
  }
}

type ChatClientUpdateOptionsWithoutContext<
  TTools extends ReadonlyArray<AnyClientTool>,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    readonly [],
> = {
  connection?: ConnectionAdapter
  fetcher?: ChatFetcher
  forwardedProps?: Record<string, any>
  byok?: ByokClient
  byokProvider?: () => string | undefined
  tools?: TTools
  interrupts?: TInterrupts
  genUi?: ChatClientOptions['genUi']
  queue?: QueueOption
  onResponse?: (response?: Response) => void | Promise<void>
  onChunk?: (chunk: StreamChunk) => void
  onFinish?: (message: UIMessage) => void
  onError?: (error: Error) => void
  onSubscriptionChange?: (isSubscribed: boolean) => void
  onConnectionStatusChange?: (status: ConnectionStatus) => void
  onSessionGeneratingChange?: (isGenerating: boolean) => void
  onHydratingChange?: (isHydrating: boolean) => void
  onQueueChange?: (queue: Array<QueuedMessage>) => void
  onResumeStateChange?: (
    resumeState: ChatResumeState | null,
    pendingInterrupts: BoundInterrupts<TTools, TInterrupts>,
  ) => void
  /**
   * Fires whenever the id of the run in flight changes: the new id when a run
   * starts (including a rejoin), `null` when it settles.
   */
  onRunIdChange?: (runId: string | null) => void
  onInterruptStateChange?: (
    state: ChatInterruptState<TTools, TInterrupts>,
    context: { source: 'hydrate' | 'live' },
  ) => void
  onCustomEvent?: (
    eventType: string,
    data: unknown,
    context: { toolCallId?: string },
  ) => void
}

type ClientToolResult = {
  toolCallId: string
  tool: string
  output: any
  state?: 'output-available' | 'output-error'
  errorText?: string
}

function resolveTransport(transport: {
  connection?: ConnectionAdapter
  fetcher?: ChatFetcher
}): ConnectionAdapter {
  const { connection, fetcher } = transport
  if (connection && fetcher) {
    throw new Error(
      'ChatClient: pass either `connection` or `fetcher`, not both.',
    )
  }
  if (connection) return connection
  if (fetcher) return fetcherToConnectionAdapter(fetcher)
  throw new Error('ChatClient: either `connection` or `fetcher` is required.')
}

function connectionDrainsOnSend(connection: ConnectionAdapter): boolean {
  return 'connect' in connection
}

function isIntermediateToolTurn(chunk: StreamChunk): boolean {
  if (chunk.type !== 'RUN_FINISHED') return false
  if (chunk.outcome?.type === 'interrupt') return false
  // A loop stop keeps finishReason tool_calls. That event ends the stream.
  if (tanstackMetadata(chunk)?.loopStopped === true) return false
  const extra = chunk as StreamChunk & { finishReason?: unknown }
  if (extra.finishReason !== undefined) {
    return extra.finishReason === 'tool_calls'
  }
  return tanstackMetadata(chunk)?.finishReason === 'tool_calls'
}

export interface NormalizedQueueConfig {
  whenBusy: WhenBusy
  drain: 'fifo' | 'batch'
  onOverflow: 'reject' | 'drop-oldest'
  maxSize?: number
  strategy?: QueueStrategy
}

export function normalizeQueueOption(
  option: QueueOption | undefined,
): NormalizedQueueConfig {
  const base: NormalizedQueueConfig = {
    whenBusy: 'queue',
    drain: 'fifo',
    onOverflow: 'reject',
  }
  if (!option) return base
  if (typeof option === 'string') return { ...base, whenBusy: option }
  if (typeof option === 'function') return { ...base, strategy: option }

  const maxSize = option.maxSize
  if (maxSize !== undefined) {
    if (!Number.isInteger(maxSize) || maxSize < 0) {
      throw new Error(
        'ChatClient: queue.maxSize must be a non-negative integer',
      )
    }
  }

  return {
    whenBusy: option.whenBusy ?? 'queue',
    drain: option.drain ?? 'fifo',
    onOverflow: option.onOverflow ?? 'reject',
    ...(maxSize !== undefined ? { maxSize } : {}),
  }
}

/**
 * Merge a run of queued messages into a single send for `drain: 'batch'`.
 * All-string content is joined with newlines; mixed/multimodal content is
 * flattened into a single `ContentPart` array. The last item's `body` wins.
 * Object-form metadata is merged last-write-wins per key.
 */
function mergeQueuedMessages(items: Array<InternalQueuedMessage>): {
  content: string | MultimodalContent
  body?: Record<string, any>
} {
  const body = items.at(-1)?.body
  const stringContents: Array<string> = []
  for (const item of items) {
    if (typeof item.content !== 'string') {
      break
    }
    stringContents.push(item.content)
  }
  if (stringContents.length === items.length) {
    return {
      content: stringContents.join('\n'),
      ...(body !== undefined ? { body } : {}),
    }
  }
  const parts: Array<ContentPart> = []
  let metadata: Record<string, any> | undefined
  for (const item of items) {
    if (typeof item.content === 'string') {
      parts.push({ type: 'text', content: item.content })
      continue
    }
    if (typeof item.content.content === 'string') {
      parts.push({ type: 'text', content: item.content.content })
    } else {
      parts.push(...item.content.content)
    }
    metadata = mergeMetadata(metadata, item.content.metadata)
  }
  return {
    content: {
      content: parts,
      ...(metadata !== undefined ? { metadata } : {}),
    },
    ...(body !== undefined ? { body } : {}),
  }
}

/**
 * Extract a boolean approval decision from an AG-UI resume payload, if present.
 * Tool-approval resolutions carry `{ approved: boolean, ... }`; generic
 * interrupt payloads do not.
 */
function readApprovalApproved(payload: unknown): boolean | undefined {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    return undefined
  }
  if (!('approved' in payload) || typeof payload.approved !== 'boolean') {
    return undefined
  }
  return payload.approved
}

/** A client tool call that needs approval, from a server that did not ask. */
interface LocalApproval {
  toolCallId: string
  toolName: string
  input: unknown
  tool: AnyClientTool
}

/**
 * The tool-approval interrupt that chat() sends for a call, built on the
 * client for a server that does not send one (issue #1945).
 */
function localApprovalInterrupt(
  id: string,
  interruptedRunId: string,
  call: LocalApproval,
): Interrupt {
  const approval = normalizeApprovalSchema(
    call.tool.approvalSchema,
    call.tool.inputSchema,
  )
  return withInterruptBinding(
    {
      id,
      reason: 'tool_call',
      message: `Approval required to run ${call.toolName}`,
      toolCallId: call.toolCallId,
      responseSchema: approval.responseSchema,
      metadata: {
        kind: 'approval',
        toolName: call.toolName,
        input: call.input,
      },
    },
    {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'tool-approval',
      interruptId: id,
      interruptedRunId,
      generation: 0,
      toolName: call.toolName,
      toolCallId: call.toolCallId,
      originalArgs: call.input,
      inputSchemaHash: hashSchemaInput(call.tool.inputSchema),
      approvalSchemaHash: approval.approvalSchemaHash,
      responseSchemaHash: approval.responseSchemaHash,
    },
  )
}

function readResumeState(
  snapshot: ChatResumeSnapshot,
): ChatResumeState | undefined {
  const value: unknown = snapshot
  if (
    value === null ||
    typeof value !== 'object' ||
    !('resumeState' in value)
  ) {
    return undefined
  }
  const resumeState = value.resumeState
  if (
    resumeState === null ||
    typeof resumeState !== 'object' ||
    !('threadId' in resumeState) ||
    typeof resumeState.threadId !== 'string' ||
    resumeState.threadId.length === 0 ||
    !('runId' in resumeState) ||
    typeof resumeState.runId !== 'string' ||
    resumeState.runId.length === 0
  ) {
    return undefined
  }
  return { threadId: resumeState.threadId, runId: resumeState.runId }
}

/**
 * How long a reload rejoin waits for its first chunk before giving up. A durable
 * backend keeps a from-start join open waiting for a producer; without this
 * bound a stale pointer to an unknown/evicted run would pin the UI loading for
 * the backend's full first-chunk deadline (tens of seconds). Kept short so the
 * client decides "reachable or not" quickly.
 */
const REJOIN_CONNECT_DEADLINE_MS = 2000

/**
 * Chunk types that (re)build the assistant message on a rejoin. The hydrated
 * in-flight partial is dropped only when one of these arrives — never on
 * `RUN_STARTED` alone — so a rejoin that connects but delivers no content cannot
 * leave an empty assistant bubble.
 */
const REJOIN_REBUILD_TRIGGERS = new Set<string>([
  'TEXT_MESSAGE_START',
  'TEXT_MESSAGE_CONTENT',
  'TEXT_MESSAGE_CHUNK',
  'REASONING_MESSAGE_CONTENT',
  'REASONING_MESSAGE_CHUNK',
  'TOOL_CALL_START',
  'TOOL_CALL_CHUNK',
  'MESSAGES_SNAPSHOT',
  // Drop the hydrated card before this chunk creates it again. A subagent
  // turn may have no parent text, so the text triggers arrive too late.
  'SUBAGENT_STARTED',
])

function rebuildsAssistantMessage(chunk: StreamChunk): boolean {
  if (chunk.type === 'REASONING_ENCRYPTED_VALUE') {
    return (
      chunk.subtype === 'message' &&
      typeof chunk.encryptedValue === 'string' &&
      chunk.encryptedValue.length > 0
    )
  }
  return REJOIN_REBUILD_TRIGGERS.has(chunk.type)
}

function messageRunIdOf(message: UIMessage): string | undefined {
  const tanstack = message.metadata?.tanstack
  if (!tanstack || typeof tanstack !== 'object') return undefined
  const run = (tanstack as { run?: { id?: unknown }; runId?: unknown }).run
  if (run && typeof run === 'object' && typeof run.id === 'string' && run.id) {
    return run.id
  }
  const direct = (tanstack as { runId?: unknown }).runId
  return typeof direct === 'string' && direct ? direct : undefined
}

/**
 * True when a trailing hydrated assistant message belongs to a settled earlier
 * turn (for example an interrupted turn with tool calls) and must NOT be
 * deleted when joining a continuation run.
 */
function shouldPreserveTrailingAssistant(
  last: UIMessage,
  joinedRunId: string,
  chunk: StreamChunk,
): boolean {
  const lastRunId = messageRunIdOf(last)
  if (lastRunId !== undefined && lastRunId !== joinedRunId) {
    return true
  }
  let hasToolOrSubagent = false
  for (const part of last.parts) {
    if (part.type === 'tool-call') {
      hasToolOrSubagent = true
      if (
        part.state === 'approval-requested' ||
        part.state === 'approval-responded'
      ) {
        return true
      }
    } else if (part.type === 'tool-result' || part.type === 'subagent') {
      hasToolOrSubagent = true
    }
  }
  if (!hasToolOrSubagent) return false
  // A reasoning chunk's messageId names the thinking step, not the assistant
  // message, so it cannot show that the replay builds a different message.
  if (
    !chunk.type.startsWith('REASONING_') &&
    'messageId' in chunk &&
    typeof chunk.messageId === 'string' &&
    chunk.messageId !== '' &&
    chunk.messageId !== last.id
  ) {
    return true
  }
  if (
    chunk.type === 'TOOL_CALL_START' &&
    !last.parts.some(
      (part) => part.type === 'tool-call' && part.id === chunk.toolCallId,
    )
  ) {
    return true
  }
  return false
}

function findToolCallAndResult(
  messages: ReadonlyArray<UIMessage>,
  toolCallId: string,
): { toolCall?: ToolCallPart; toolResult?: ToolResultPart } {
  let toolCall: ToolCallPart | undefined
  let toolResult: ToolResultPart | undefined
  const visit = (list: ReadonlyArray<UIMessage>) => {
    for (const message of list) {
      for (const part of message.parts) {
        if (part.type === 'tool-call' && part.id === toolCallId) {
          toolCall = part
        } else if (
          part.type === 'tool-result' &&
          part.toolCallId === toolCallId
        ) {
          toolResult = part
        } else if (part.type === 'subagent') {
          visit(part.subagent.messages)
        }
      }
    }
  }
  visit(messages)
  return { toolCall, toolResult }
}

type ApprovalPartSnapshot = {
  toolCallId: string
  state: ToolCallPart['state']
  approval: ToolCallPart['approval']
}

function collectApprovalSnapshots(
  messages: ReadonlyArray<UIMessage>,
  approvalIds: ReadonlySet<string>,
): Array<ApprovalPartSnapshot> {
  const snapshots: Array<ApprovalPartSnapshot> = []
  const visit = (list: ReadonlyArray<UIMessage>) => {
    for (const message of list) {
      for (const part of message.parts) {
        if (part.type === 'tool-call') {
          const matchesApproval =
            (part.approval?.id !== undefined &&
              approvalIds.has(part.approval.id)) ||
            approvalIds.has(`approval_${part.id}`)
          if (matchesApproval) {
            snapshots.push({
              toolCallId: part.id,
              state: part.state,
              approval: part.approval ? { ...part.approval } : undefined,
            })
          }
        } else if (part.type === 'subagent') {
          visit(part.subagent.messages)
        }
      }
    }
  }
  visit(messages)
  return snapshots
}

// Take client-tool answers off the tree: the tool-call part goes back to
// `input-complete` with no output, and its tool-result part goes away.
function removeToolAnswers(
  messages: Array<UIMessage>,
  toolCallIds: ReadonlySet<string>,
): Array<UIMessage> {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.flatMap((part): Array<MessagePart> => {
      if (part.type === 'tool-result' && toolCallIds.has(part.toolCallId)) {
        return []
      }
      if (part.type === 'tool-call' && toolCallIds.has(part.id)) {
        const { output: _output, ...rest } = part
        return [{ ...rest, state: 'input-complete' }]
      }
      if (part.type === 'subagent') {
        const children = removeToolAnswers(part.subagent.messages, toolCallIds)
        return [{ ...part, subagent: { ...part.subagent, messages: children } }]
      }
      return [part]
    }),
  }))
}

function revertApprovalParts(
  messages: Array<UIMessage>,
  snapshots: ReadonlyArray<ApprovalPartSnapshot>,
): Array<UIMessage> {
  if (snapshots.length === 0) return messages
  const byToolCallId = new Map(snapshots.map((item) => [item.toolCallId, item]))
  const mapMessages = (list: Array<UIMessage>): Array<UIMessage> =>
    list.map((message) => {
      let changed = false
      const parts = message.parts.map((part) => {
        if (part.type === 'tool-call') {
          const snap = byToolCallId.get(part.id)
          if (!snap) return part
          changed = true
          const next: ToolCallPart = { ...part, state: snap.state }
          if (snap.approval !== undefined) {
            next.approval = { ...snap.approval }
          } else {
            delete next.approval
          }
          return next
        }
        if (part.type === 'subagent') {
          const nextChildren = mapMessages(part.subagent.messages)
          if (nextChildren !== part.subagent.messages) {
            changed = true
            return {
              ...part,
              subagent: { ...part.subagent, messages: nextChildren },
            }
          }
        }
        return part
      })
      return changed ? { ...message, parts } : message
    })
  return mapMessages(messages)
}

function syncApprovalToolCallParts(
  messages: Array<UIMessage>,
  descriptors: ReadonlyArray<Interrupt>,
): { messages: Array<UIMessage>; changed: boolean } {
  const approvalsByToolCallId = new Map<string, string>()
  for (const descriptor of descriptors) {
    const binding = readInterruptBinding(descriptor)
    if (binding?.kind === 'tool-approval') {
      approvalsByToolCallId.set(binding.toolCallId, descriptor.id)
    }
  }
  if (approvalsByToolCallId.size === 0) {
    return { messages, changed: false }
  }
  let anyChanged = false
  const mapMessages = (list: Array<UIMessage>): Array<UIMessage> =>
    list.map((message) => {
      let msgChanged = false
      const parts = message.parts.map((part) => {
        if (part.type === 'tool-call') {
          const approvalId = approvalsByToolCallId.get(part.id)
          if (!approvalId) return part
          if (
            part.state === 'approval-requested' &&
            part.approval?.id === approvalId &&
            part.approval.needsApproval === true &&
            part.approval.approved === undefined
          ) {
            return part
          }
          if (part.state === 'complete' || part.state === 'error') {
            return part
          }
          msgChanged = true
          anyChanged = true
          return {
            ...part,
            state: 'approval-requested' as const,
            approval: {
              id: approvalId,
              needsApproval: true,
            },
          }
        }
        if (part.type === 'subagent') {
          const nextChildren = mapMessages(part.subagent.messages)
          if (nextChildren !== part.subagent.messages) {
            msgChanged = true
            return {
              ...part,
              subagent: { ...part.subagent, messages: nextChildren },
            }
          }
        }
        return part
      })
      return msgChanged ? { ...message, parts } : message
    })
  const nextMessages = mapMessages(messages)
  return { messages: anyChanged ? nextMessages : messages, changed: anyChanged }
}

type SubagentCard = Extract<UIMessage['parts'][number], { type: 'subagent' }>

/**
 * Snapshot messages are frozen, and a host can pass them back in
 * (`setMessagesManually(snapshot.messages)`, `initialMessages`). The client
 * writes subagent handles into message parts, nested cards included, so copy
 * each frozen part down through subagent transcripts.
 */
function thawMessages(messages: ReadonlyArray<UIMessage>): Array<UIMessage> {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) => {
      if (!Object.isFrozen(part)) return part
      if (part.type === 'subagent') {
        return {
          ...part,
          subagent: {
            ...part.subagent,
            messages: thawMessages(part.subagent.messages),
          },
        }
      }
      if (part.type !== 'thinking') return { ...part }
      const next = { ...part }
      copyThinkingStepOf(part, next)
      return next
    }),
  }))
}

/** Every subagent card in the messages, nested cards included. */
function collectSubagentParts(
  messages: ReadonlyArray<UIMessage>,
): Array<SubagentCard> {
  const cards: Array<SubagentCard> = []
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'subagent') continue
      cards.push(part)
      cards.push(...collectSubagentParts(part.subagent.messages))
    }
  }
  return cards
}

function readSubagentRunId(chunk: StreamChunk) {
  if ('subagentRunId' in chunk && typeof chunk.subagentRunId === 'string') {
    return chunk.subagentRunId
  }
  return undefined
}

// Cap parent-chain walks so a cyclic replayed parentRunId cannot loop.
const MAX_RUN_LINEAGE_DEPTH = 64

/**
 * A deep copy of plain data. Dates stay Dates. Function-valued properties are
 * dropped.
 */
function copyForDevtools<T>(value: T): T
function copyForDevtools(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyForDevtools)
  if (value instanceof Date) return new Date(value.getTime())
  if (value === null || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'function') out[key] = copyForDevtools(item)
  }
  return out
}

export class ChatClient<
  TTools extends ReadonlyArray<AnyClientTool> = any,
  TContext = unknown,
  TInterrupts extends ReadonlyArray<InterruptDefinition<any, any, any, any>> =
    any,
  TActivities extends ReadonlyArray<AnyActivityTypeDefinition> | undefined =
    readonly [],
> {
  private readonly processor: StreamProcessor
  /** Structured-output text last given to onMessagesChange. */
  private publishedStructuredRaw = ''
  private readonly subagentHandles = new Map<string, SubagentHandle>()
  private readonly stoppedSubagentIds = new Set<string>()
  private connection: SubscribeConnectionAdapter
  private readonly threadId: string
  private readonly outputSchema: SchemaInput | undefined
  // Durable chat persistence (optional): messages + resume snapshot as one
  // combined record, so a full page reload restores the transcript, rehydrates
  // pending interrupts, and rejoins an in-flight run. Clear-during-stream
  // suppression is always on via ClearedStreamTracker so `clear()` works
  // without a storage adapter.
  private readonly persistor?: ChatPersistor
  private readonly clearedStreamTracker = new ClearedStreamTracker()
  private readonly snapshotAtom: Atom<
    ChatClientSnapshot<TTools, TInterrupts, TActivities>
  > = createAtom<ChatClientSnapshot<TTools, TInterrupts, TActivities>>({
    messages: [],
    status: 'ready',
    isLoading: false,
    error: undefined,
    isSubscribed: false,
    connectionStatus: 'disconnected',
    sessionGenerating: false,
    queue: [],
    runId: null,
    hasOlderMessages: false,
    isHydrating: false,
    interruptState: {
      interrupts: Object.freeze([]),
      interruptErrors: Object.freeze([]),
      hasPendingInterrupts: false,
      resuming: false,
    } as ChatInterruptState<TTools, TInterrupts>,
  })
  // The snapshot atom is the only copy of this state. Setters patch it.
  private get status() {
    return this.snapshotAtom.get().status
  }
  private get isLoading() {
    return this.snapshotAtom.get().isLoading
  }
  private get error() {
    return this.snapshotAtom.get().error
  }
  private get isSubscribed() {
    return this.snapshotAtom.get().isSubscribed
  }
  private get connectionStatus() {
    return this.snapshotAtom.get().connectionStatus
  }
  private get sessionGenerating() {
    return this.snapshotAtom.get().sessionGenerating
  }
  private get hasOlderMessages() {
    return this.snapshotAtom.get().hasOlderMessages
  }
  private get isHydrating() {
    return this.snapshotAtom.get().isHydrating
  }
  private get currentRunId() {
    return this.snapshotAtom.get().runId
  }
  // Interrupt-resume tracking: the run/thread of the most recent interrupted
  // run, so approvals/client-tool results can be sent back. Cleared when the
  // run terminates. This is STATE (interrupt) resume, not delivery/cursor.
  private lastResume: ChatResumeState | null = null
  // Replay can deliver a parent pause after a descendant already finished.
  private readonly runParents = new Map<string, string>()
  private readonly supersededInterruptRunIds = new Set<string>()
  // The in-flight run id already handed to `resumeInFlightRun`, so a persisted
  // run is rejoined at most once even when both the sync read and the async
  // hydrate surface the same resume pointer.
  private rejoinedRunId: string | null = null
  private readonly interruptManager: InterruptManager<TTools, TInterrupts>
  private activeInterruptSubmission: InterruptManagerSubmission | undefined
  private interruptSubmissionFailure:
    | { errors: ReadonlyArray<InterruptSubmissionError> }
    | undefined
  // Interrupt ids that the server says it committed in this submission (the
  // `interrupts:committed` CUSTOM event). A committed answer is not reverted.
  private readonly committedInterruptIds = new Set<string>()
  private readonly joinedRunWaiters = new Map<string, () => void>()
  // When set, the next streamResponse() continues this interrupted run instead
  // of starting a fresh run (consumed once).
  private pendingResumeParentRunId: string | null = null
  private pendingResumeThreadId: string | null = null
  private pendingResumeItems: Array<RunAgentResumeItem> | null = null
  private activeResumeThreadId: string | null = null
  private activeResumeRunId: string | null = null
  private forwardedPropsOption: Record<string, any> = {}
  private byok: ByokClient | undefined
  private byokProvider: (() => string | undefined) | undefined
  private context: TContext | undefined = undefined
  private pendingMessageBody: Record<string, any> | undefined = undefined
  private queueConfig: NormalizedQueueConfig
  private messageQueue: Array<InternalQueuedMessage> = []
  /**
   * True from the moment `sendMessage` claims the client until its
   * `streamResponse` settles. Closes the race where concurrent callers both
   * see `isLoading === false`, both append a user message, and only one stream
   * actually runs (leaving stranded user messages with no reply).
   */
  private sendInFlight = false
  /**
   * True while `drainQueue` is delivering queued messages. Concurrent
   * `sendMessage` calls during a drain are treated as busy and follow
   * `whenBusy` (default: queue).
   */
  private messageQueueDraining = false
  /**
   * Set by `whenBusy: 'interrupt'` so an in-progress FIFO drain loop stops
   * before starting the next queued item (the interrupting send owns the client).
   */
  private stopMessageQueueDrain = false
  private resumeQueueDrainAfterInterrupt = false
  /**
   * Sync claim held for the duration of `deliverMessage` so concurrent
   * deliverers cannot both append a user message before only one stream runs.
   */
  private deliverClaim = false
  private abortController: AbortController | null = null
  private readonly clientToolsRef: { current: Map<string, AnyClientTool> }
  private readonly devtoolsBridge: ChatDevtoolsBridge
  /**
   * Alias for `this.events`. The bridge installs an
   * emitter that auto-attaches run/thread context and auto-emits a
   * snapshot after every event, so chat-client only ever calls
   * `this.events.X(...)` exactly like it did before devtools landed.
   */
  private readonly events: ChatClientEventEmitter
  private currentStreamId: string | null = null
  private currentMessageId: string | null = null
  private readonly postStreamActions: Array<{
    run: () => Promise<void>
    onSkip?: () => void
  }> = []
  // Track pending client tool executions to await them before stream finalization
  private readonly interruptToolControllers = new Map<string, AbortController>()
  private readonly pendingToolExecutions: Map<string, Promise<void>> = new Map()
  private handingOverPendingToolCalls = false
  // Handed-over calls that need approval. After the chunk, they become local
  // tool-approval interrupts, and their answer stays on the client.
  private pendingLocalApprovals: Array<LocalApproval> = []
  private localApprovals: {
    runId: string
    calls: Map<string, LocalApproval>
  } | null = null
  private activeClientTools: Map<string, AnyClientTool> | null = null
  private activeContext: TContext | undefined = undefined
  // Flag to deduplicate continuation checks during action draining
  private continuationPending = false
  private subscriptionAbortController: AbortController | null = null
  /** Aborts the `abortSignal` of running client tools on `stop()`. */
  private clientToolAbortController = new AbortController()
  private processingResolve: (() => void) | null = null
  /**
   * `connect()` adapters push the full HTTP body into the subscribe queue, then
   * wait until that queue is idle. After `send()` returns, every chunk from this
   * request has been processed. Subscribe/send sockets do not drain that way.
   */
  private connectionDrainsOnSend = false
  private errorReportedGeneration: number | null = null
  private streamGeneration = 0
  // Stream generations whose request reached `connection.send`.
  private readonly streamReachedSend = new Set<number>()
  private continuationGeneration = 0
  // stop() preserves late results for DevTools. clear() discards them.
  private clearGeneration = 0
  private clearing = false
  // Generation of the run that opened the current stream. Public
  // `addToolResult` must use this, not the live counter: `stop()` increments
  // the live counter, so a post-stop call would otherwise look current.
  private streamContinuationGeneration = 0
  // Tracks whether a queued checkForContinuation was skipped because
  // continuationPending was true (chained approval scenario)
  private continuationSkipped = false
  // Number of client tool results applied to the transcript, and the number
  // the last continuation request carried. One continuation sends the results
  // of one round, so a second check with the same number would resend the same
  // messages (#2464).
  private toolResultRevision = 0
  private continuedToolResultRevision = -1
  private draining = false
  private readonly activeRunIds = new Set<string>()
  /** Latched by `dispose()`; stops any late async callback starting new work. */
  private disposed = false
  /**
   * The error a failed mount hydration or a resume conflict set, cleared by the
   * next successful hydration.
   */
  private hydrationError: Error | undefined
  /** Whether a view is currently watching. See `attach` / `detach`. */
  private tailing = false
  /** `historyGeneration` of the mount hydration GET still in flight, if any. */
  private hydrationInFlight: number | undefined
  /** An async storage adapter is still reading the persisted transcript. */
  private storeHydrating = false
  /** Constructor inputs `attach()` needs on every re-attach, not just the first. */
  private rejoinRunId: string | null = null
  /** Run id `stop()` cancelled. Skip rejoin of this id until a new send. */
  private cancelledRunId: string | null = null
  private detachGeneration = 0
  private readonly hydratedClientToolCallIds = new Set<string>()
  private readonly cachesMessages: boolean
  /**
   * Newest-window size from `history.pageSize`. Only set when
   * `persistence === true`.
   */
  private readonly historyPageSize: number | undefined
  /** Activity types a GenUI adapter asked to send to the server. */
  private sentActivityTypes: ReadonlySet<string>
  private olderMessagesCursor: string | undefined
  private readonly knownServerMessageIds = new Set<string>()
  private loadOlderMessagesInFlight = false
  private historyGeneration = 0
  private devtoolsMounted = false
  private cachedWireClientTools: Array<{
    name: string
    description: string
    parameters:
      | ReturnType<typeof convertSchemaToJsonSchema>
      | { type: 'object' }
  }> | null = null
  private prevToolsOption: ReadonlyArray<AnyClientTool> | undefined = undefined

  private readonly callbacksRef: {
    current: {
      onResponse: (response?: Response) => void | Promise<void>
      onChunk: (chunk: StreamChunk) => void
      onFinish: (message: UIMessage) => void
      onError: (error: Error) => void
      onMessagesChange: (messages: Array<UIMessage>) => void
      onLoadingChange: (isLoading: boolean) => void
      onErrorChange: (error: Error | undefined) => void
      onStatusChange: (status: ChatClientState) => void
      onSubscriptionChange: (isSubscribed: boolean) => void
      onConnectionStatusChange: (status: ConnectionStatus) => void
      onSessionGeneratingChange: (isGenerating: boolean) => void
      onHydratingChange: (isHydrating: boolean) => void
      onQueueChange: (queue: Array<QueuedMessage>) => void
      onResumeStateChange: (
        resumeState: ChatResumeState | null,
        pendingInterrupts: BoundInterrupts<TTools, TInterrupts>,
      ) => void
      onRunIdChange: (runId: string | null) => void
      onInterruptStateChange: (
        state: ChatInterruptState<TTools, TInterrupts>,
        context: { source: 'hydrate' | 'live' },
      ) => void
      onCustomEvent: (
        eventType: string,
        data: unknown,
        context: { toolCallId?: string },
      ) => void
    }
  }

  constructor(
    options: ChatClientOptions<TTools, TContext, TInterrupts, TActivities>,
  ) {
    assertUniqueInterruptDefinitions(options.interrupts)
    // `threadId` is the wire, DevTools, and persistence identity. Checked at
    // runtime too, because JS callers are not held to the type.
    if (typeof options.threadId !== 'string' || options.threadId === '') {
      throw new Error('ChatClient: threadId is required (a non-empty string).')
    }
    this.threadId = options.threadId
    this.outputSchema = options.outputSchema
    // `persistence` is `false`/omitted (ephemeral, in-memory), `true`
    // (server-authoritative: cache nothing client-side, hydrate the thread from
    // the server by `threadId` on mount), or a storage adapter
    // (client-authoritative: cache the transcript plus resume pointer). Only the
    // server-authoritative mode turns transcript caching off; that is what gates
    // the mount hydration and keeps a client record from shadowing server history.
    let cachesMessages = true
    if (options.persistence === true) {
      cachesMessages = false
      this.historyPageSize = options.history?.pageSize
    } else if (options.persistence) {
      // A storage adapter: keep the combined record (transcript + resume pointer)
      // in the browser. Persistence keys on `threadId` (the conversation
      // identity) so a reload with the same `threadId` finds the same record.
      this.persistor = new ChatPersistor(
        options.persistence,
        options.threadId,
        (messages) => this.processor.setMessages(messages),
        (snapshot) => this.applyPersistedResume(snapshot),
      )
      this.historyPageSize = undefined
    } else {
      this.historyPageSize = undefined
    }
    this.sentActivityTypes = new Set(
      (options.genUi ?? []).flatMap(
        (adapter) => adapter.client?.sendActivityTypes ?? [],
      ),
    )
    this.forwardedPropsOption = options.forwardedProps || {}
    this.byok = options.byok
    this.byokProvider = options.byokProvider
    this.context = options.context
    this.queueConfig = normalizeQueueOption(options.queue)
    const transport = resolveTransport(options)
    this.connectionDrainsOnSend = connectionDrainsOnSend(transport)
    this.connection = normalizeConnectionAdapter(transport)

    // Build client tools map
    this.clientToolsRef = { current: new Map() }
    this.prevToolsOption = options.tools ? [...options.tools] : undefined
    if (options.tools) {
      for (const tool of options.tools) {
        this.clientToolsRef.current.set(tool.name, tool)
      }
    }

    this.devtoolsBridge = (
      options.devtoolsBridgeFactory ?? createNoOpChatDevtoolsBridge
    )(this.buildDevtoolsBridgeOptions(options.devtools))
    this.events = this.devtoolsBridge.events

    this.callbacksRef = {
      current: {
        onResponse: options.onResponse || (() => {}),
        onChunk: options.onChunk || (() => {}),
        onFinish: options.onFinish || (() => {}),
        onError: options.onError || (() => {}),
        onMessagesChange: options.onMessagesChange || (() => {}),
        onLoadingChange: options.onLoadingChange || (() => {}),
        onErrorChange: options.onErrorChange || (() => {}),
        onStatusChange: options.onStatusChange || (() => {}),
        onSubscriptionChange: options.onSubscriptionChange || (() => {}),
        onConnectionStatusChange:
          options.onConnectionStatusChange || (() => {}),
        onSessionGeneratingChange:
          options.onSessionGeneratingChange || (() => {}),
        onHydratingChange: options.onHydratingChange || (() => {}),
        onQueueChange: options.onQueueChange || (() => {}),
        onResumeStateChange: options.onResumeStateChange || (() => {}),
        onRunIdChange: options.onRunIdChange || (() => {}),
        onInterruptStateChange: options.onInterruptStateChange || (() => {}),
        onCustomEvent: options.onCustomEvent || (() => {}),
      },
    }

    this.interruptManager = new InterruptManager<TTools, TInterrupts>({
      ...(options.tools !== undefined ? { tools: options.tools } : {}),
      ...(options.interrupts !== undefined
        ? { interrupts: options.interrupts }
        : {}),
      submit: (submission) => this.submitInterruptBatch(submission),
      onChange: (source) => this.notifyResumeStateChange(source),
    })

    // Read sync storage BEFORE applying `initialResumeSnapshot` so a stored
    // record with no `resume` wins over a stale SSR snapshot.
    const persistedState = this.persistor?.readInitial()
    const syncPersistedState =
      persistedState instanceof Promise ? undefined : persistedState
    // A persistor exists only in client-authoritative mode, so a synchronously
    // read record's transcript is the conversation; adopt it over host
    // `initialMessages`. (Server-authoritative mode has no persistor and instead
    // hydrates from the server on mount, keyed by threadId.)
    const initialMessages = syncPersistedState
      ? syncPersistedState.messages
      : options.initialMessages && thawMessages(options.initialMessages)
    // A durable snapshot read synchronously from storage wins over the
    // in-memory `initialResumeSnapshot` fallback. A snapshot with pending
    // interrupts rehydrates the interrupt UI; a bare in-flight run is rejoined
    // after the processor is ready (see `rejoinRunId` below).
    let rejoinRunId: string | null = null
    const initialSnapshot = syncPersistedState
      ? syncPersistedState.resume
      : options.initialResumeSnapshot
    if (initialSnapshot) {
      const hasPendingInterrupts =
        Array.isArray(initialSnapshot.pendingInterrupts) &&
        initialSnapshot.pendingInterrupts.length > 0
      if (hasPendingInterrupts) {
        this.applyResumeSnapshot(initialSnapshot)
      } else if (initialSnapshot.resumeState.runId) {
        rejoinRunId = initialSnapshot.resumeState.runId
      }
    }

    const chunkStrategy = options.streamProcessor?.chunkStrategy
    this.publishedStructuredRaw = structuredOutputRaw(initialMessages ?? [])
    this.processor = new StreamProcessor({
      // A strategy with schedulers paces the screen, not the processor.
      ...(chunkStrategy && !chunkStrategy.createScheduler
        ? { chunkStrategy }
        : {}),
      ...(initialMessages ? { initialMessages } : {}),
      events: {
        onMessagesChange: (messages) => {
          this.publishedStructuredRaw = structuredOutputRaw(messages)
          // Restored or replaced messages bring their own cards. Give each one
          // its live handle before anyone reads the messages.
          if (!this.processingNonSubagentDelta) {
            this.syncSubagentHandles()
          }
          this.persistor?.notifyMessagesChanged(messages)
          const isTextEvent = this.processingTextEvent
          // The UI can change messages while it takes these. Do not pace that.
          this.processingTextEvent = false
          this.showMessages(
            this.textPacer?.update(messages, isTextEvent) ?? messages,
          )
          this.processingTextEvent = isTextEvent
          // The bridge only snapshots on status changes, and the panel draws a
          // child card from the snapshot, so without this the card would update
          // only when the parent run ends.
          if (this.devtoolsBridge.isEnabled) {
            scheduleStreamingSnapshot(this.devtoolsBridge)
          }
        },
        onStreamStart: () => {
          this.setStatus('streaming')
          if (!this.devtoolsBridge.isEnabled) {
            return
          }
          const assistantMessageId =
            this.processor.getCurrentAssistantMessageId()
          if (!assistantMessageId) {
            return
          }
          const messages = this.processor.getMessages()
          const assistantMessage = messages.find(
            (m: UIMessage) => m.id === assistantMessageId,
          )
          if (assistantMessage) {
            this.currentMessageId = assistantMessage.id
            this.events.messageAppended(
              assistantMessage,
              this.currentStreamId || undefined,
            )
          }
        },
        onStreamEnd: (message: UIMessage) => {
          this.callbacksRef.current.onFinish(message)
          this.setStatus('ready')
          // Resolve the processing-complete promise so streamResponse can continue
          this.resolveProcessing()
        },
        onError: (error: Error) => {
          this.reportStreamError(error)
        },
        onTextUpdate: (messageId: string, content: string) => {
          if (!this.devtoolsBridge.isEnabled) return
          // Emit text update to devtools
          if (this.currentStreamId) {
            this.events.textUpdated(this.currentStreamId, messageId, content)
          }
        },
        onThinkingUpdate: (
          messageId: string,
          _stepId: string,
          content: string,
        ) => {
          if (!this.devtoolsBridge.isEnabled) return
          // Emit thinking update to devtools
          if (this.currentStreamId) {
            this.events.thinkingUpdated(
              this.currentStreamId,
              messageId,
              content,
              undefined,
            )
          }
        },
        onStructuredOutputChange: (args) => {
          if (!this.devtoolsBridge.isEnabled) return
          const streamId = this.devtoolsBridge.resolveStreamId()
          const eventName =
            args.phase === 'start'
              ? 'structured-output:started'
              : args.phase === 'complete'
                ? 'structured-output:completed'
                : args.phase === 'error'
                  ? 'structured-output:errored'
                  : 'structured-output:updated'

          this.currentMessageId = args.messageId
          this.events.structuredOutputChanged(
            eventName,
            streamId,
            args.messageId,
            {
              status: args.status,
              raw: args.raw,
              ...(args.partial !== undefined ? { partial: args.partial } : {}),
              ...(args.data !== undefined ? { data: args.data } : {}),
              ...(args.reasoning !== undefined
                ? { reasoning: args.reasoning }
                : {}),
              ...(args.errorMessage !== undefined
                ? { errorMessage: args.errorMessage }
                : {}),
              ...(args.delta !== undefined ? { delta: args.delta } : {}),
            },
          )
        },
        onToolCallStateChange: (
          messageId: string,
          toolCallId: string,
          state: string,
          args: string,
        ) => {
          if (!this.devtoolsBridge.isEnabled || !this.currentStreamId) return
          // Get the tool name from the messages
          const messages = this.processor.getMessages()
          const message = messages.find((m: UIMessage) => m.id === messageId)
          const toolCallPart = message?.parts.find(
            (p: MessagePart): p is ToolCallPart =>
              p.type === 'tool-call' && p.id === toolCallId,
          )
          const toolName = toolCallPart?.name || 'unknown'

          // Emit tool call state change to devtools
          this.events.toolCallStateChanged(
            this.currentStreamId,
            messageId,
            toolCallId,
            toolName,
            state,
            args,
          )
        },
        onToolCall: (args: {
          toolCallId: string
          toolName: string
          input: any
        }) => {
          // Handle client-side tool execution automatically
          const clientTools =
            this.activeClientTools ?? this.clientToolsRef.current
          const clientTool = clientTools.get(args.toolName)
          // A success RUN_FINISHED hands over calls that no approval step
          // covered. A tool that needs approval asks the user first.
          if (
            this.handingOverPendingToolCalls &&
            clientTool?.needsApproval === true
          ) {
            this.pendingLocalApprovals.push({ ...args, tool: clientTool })
            return
          }
          if (clientTool) this.runClientTool(args, clientTool)
        },
        onApprovalRequest: (args: {
          toolCallId: string
          toolName: string
          input: any
          approvalId: string
        }) => {
          if (!this.devtoolsBridge.isEnabled) return
          const streamId = this.devtoolsBridge.resolveStreamId()
          const messageIdForApproval =
            this.findMessageIdForToolCall(args.toolCallId) ??
            this.currentMessageId ??
            ''

          this.events.approvalRequested(
            streamId,
            messageIdForApproval,
            args.toolCallId,
            args.toolName,
            args.input,
            args.approvalId,
          )
        },
        onCustomEvent: (
          eventType: string,
          data: unknown,
          context: { toolCallId?: string },
        ) => {
          // Server-side memory middleware transports its state as a `memory:state`
          // CUSTOM event (its own event bus never reaches this browser runtime).
          // Route it to the devtools bridge here — the designated custom-event
          // path — then still forward to the app's callback.
          if (eventType === 'memory:state') {
            this.devtoolsBridge.recordMemoryState(data)
          }
          if (
            eventType === 'compaction:started' ||
            eventType === 'compaction:state' ||
            eventType === 'compaction:ended'
          ) {
            this.devtoolsBridge.recordCompactionEvent(eventType, data)
          }
          if (eventType === 'skills:state') {
            this.devtoolsBridge.recordSkillsState(data)
          }
          if (eventType === 'mcp:state' && isMcpSnapshot(data)) return
          // `@tanstack/ai-persistence` sends it once the answers of a resume
          // are committed, before the follow-up model call.
          if (eventType === 'interrupts:committed') {
            const ids =
              typeof data === 'object' && data !== null
                ? (data as { interruptIds?: unknown }).interruptIds
                : undefined
            if (Array.isArray(ids)) {
              for (const id of ids) {
                if (typeof id === 'string') this.committedInterruptIds.add(id)
              }
            }
          }
          this.callbacksRef.current.onCustomEvent(eventType, data, context)
        },
      },
    })
    if (chunkStrategy?.createScheduler) {
      this.textPacer = new TextPacer(
        chunkStrategy.createScheduler.bind(chunkStrategy),
        this.processor.getMessages(),
        (messages) => this.showMessages(messages),
      )
    }
    // `initialMessages` do not fire a change event. Give their cards handles
    // and sync hydrated tool-approval parts so `approval-requested` renders.
    this.syncSubagentHandles()
    this.syncHydratedApprovalToolCalls()

    const storeHydration = this.persistor?.hydrateAsync(persistedState)
    if (storeHydration) {
      this.storeHydrating = true
      void storeHydration.finally(() => {
        this.storeHydrating = false
        this.syncIsHydrating()
      })
    }

    this.rejoinRunId = rejoinRunId
    this.cachesMessages = cachesMessages
    // Server-authoritative mode loads the thread on the first `attach()`.
    // Start as hydrating so the first render shows loading, not an empty thread.
    this.snapshotAtom.set(
      this.readSnapshot(
        this.storeHydrating || (!cachesMessages && !!this.connection.hydrate),
      ),
    )
    // A seeded in-flight run counts as loading from the first snapshot. The
    // first render (SSR included) then shows the run, and `stop()` can cancel
    // it before `attach()` joins it. `settleSeededRun` ends this state when
    // the seed is stale. No callbacks fire here: this is the initial state.
    if (rejoinRunId && this.connection.joinRun) {
      patchAtom(this.snapshotAtom, {
        isLoading: true,
        status: 'streaming',
        runId: rejoinRunId,
      })
    }
    // NO TAILING HERE, deliberately. Constructing a client must not open a
    // connection.
    //
    // A UI framework may build a client and then throw it away — React does it on
    // every double-invoked render, and the discarded instance is never mounted, so
    // nothing ever calls `detach()` or `dispose()` on it. When the constructor
    // opened a stream, that stream became unreachable and held one of the browser's
    // ~6 connections per origin until the page reloaded. Traced with CDP: connection
    // ids 1374/1396/1428/1437 were still held after eight thread switches, and a
    // later request waited 210 SECONDS for a free slot (`stallMs: 210752`).
    //
    // Guarding inside the client cannot fix that, because the leaking instance is
    // the one the framework discarded — every guard runs on the instance it kept.
    // Only "idle until a view attaches" makes a thrown-away client harmless.
    //
    // Callers therefore drive the lifecycle: `attach()` when a view mounts,
    // `detach()` when it unmounts. Every framework wrapper in this repo does.
  }

  /**
   * START TAILING: re-attach to an in-flight run so its chunks arrive here.
   *
   * Called by the constructor, and again by a UI wrapper every time its view
   * mounts. Idempotent — attaching while already attached does nothing — so the
   * constructor call and a wrapper's first mount cost one attach between them.
   *
   * Pairs with {@link detach}. The pair exists because tailing used to begin ONLY
   * in the constructor, which meant a view could never stop tailing and then
   * resume: unmount had to either keep the connection open or lose it for good.
   * Keeping it open is what starved the page — a browser allows ~6 connections per
   * origin, and one long-lived stream per view reaches that after a handful of
   * views, after which every other request queues (measured: an in-page fetch took
   * over two minutes while the same request from outside the browser took 17ms).
   */
  attach(): void {
    if (this.disposed || this.tailing) return
    this.tailing = true

    // Full page reload with an in-flight run persisted (synchronous store):
    // re-attach to it off the server's delivery-durability log so the stream
    // finishes here. Async stores rejoin from `applyPersistedResume` once the
    // hydrate resolves. Best-effort and non-blocking.
    //
    // Not in server-authoritative mode: the rejoin would own the client, the
    // hydrate below would back off, and the stored thread would never load.
    // There the hydrate result reports the active run and rejoins it.
    const hydratesFromServer = !this.cachesMessages && !!this.connection.hydrate
    if (this.rejoinRunId && !hydratesFromServer) {
      this.maybeRejoinInFlight(this.rejoinRunId)
    }

    // Reconcile any hydrated client-tool-execution interrupts once a view attaches.
    this.reconcileHydratedClientTools()

    // Server-authoritative (`persistence: true`): the client caches no transcript
    // and no run pointer — it re-hydrates from the server on mount, keyed by the
    // stable threadId. `hydrate` returns the stored transcript plus a cursor to
    // any in-flight run, which is tailed via the same joinRun path. This is what
    // makes reload AND a fresh device work with zero app glue (no loader/prop).
    if (hydratesFromServer) {
      this.hydrateFromServer()
    }
  }

  /**
   * STOP TAILING: drop the connection, keep everything else.
   *
   * Called by a UI wrapper when its view unmounts. The transcript, the resume
   * pointer and the run id all stay, so a later {@link attach} repaints instantly
   * and re-tails from the durable log — nothing is lost, because the run keeps
   * going server-side and its log holds every chunk.
   *
   * Deliberately NOT `dispose()`: this client is expected back. And deliberately
   * not `stop()`, which means "the user ended this run" — detaching says only that
   * nobody is watching right now.
   *
   * `rejoinedRunId` is cleared so the next `attach` can re-join the same run;
   * without that reset the guard in {@link maybeRejoinInFlight} would treat the
   * run as already joined and the view would come back silent.
   */
  detach(): void {
    if (!this.tailing) return
    // BEFORE the abort, because `resumeInFlightRun`'s cleanup reads it: a join
    // aborted before its first chunk normally means "this run is unreachable" and
    // clears the resume pointer. A detach is not that — the run is fine and we
    // intend to come back — so the pointer must survive.
    this.tailing = false
    this.detachGeneration++
    this.afterCancel({ setReadyStatus: true }, () => {
      this.rejoinedRunId = null
    })
  }

  /**
   * Mark hydrated tool-call parts matching pending `tool-approval` interrupts
   * as `approval-requested` so approval UIs match live runs after reload.
   */
  private syncHydratedApprovalToolCalls(): void {
    // Processor may not be created yet during constructor initial snapshot apply.
    if (!this.processor) return
    const descriptors = this.interruptManager.getDescriptors()
    if (descriptors.length === 0) return
    const { messages, changed } = syncApprovalToolCallParts(
      this.processor.getMessages(),
      descriptors,
    )
    if (changed) {
      this.processor.setMessages(messages)
    }
  }

  /**
   * Resume hydrated `client-tool-execution` interrupts after reload or mount.
   * If a tool result already exists in the transcript, feed it straight into
   * the interrupt manager; otherwise auto-run configured `execute` tools once.
   */
  private reconcileHydratedClientTools(): void {
    if (this.disposed || !this.tailing || !this.processor) return
    const descriptors = this.interruptManager.getDescriptors()
    if (descriptors.length === 0) return
    const messages = this.processor.getMessages()
    for (const descriptor of descriptors) {
      const binding = readInterruptBinding(descriptor)
      if (binding?.kind !== 'client-tool-execution') continue
      const toolCallId = binding.toolCallId
      if (!this.interruptManager.isClientToolPending(toolCallId)) continue
      if (this.hydratedClientToolCallIds.has(toolCallId)) continue
      const { toolCall, toolResult } = findToolCallAndResult(
        messages,
        toolCallId,
      )
      if (toolResult) {
        this.hydratedClientToolCallIds.add(toolCallId)
        if (toolResult.state === 'error' || toolResult.error !== undefined) {
          this.interruptManager.resolveClientToolError(
            toolCallId,
            toolResult.error || 'Tool execution failed',
          )
        } else {
          let parsedOutput: unknown = toolResult.content
          if (typeof toolResult.content === 'string') {
            try {
              parsedOutput = JSON.parse(toolResult.content)
            } catch {
              parsedOutput = toolResult.content
            }
          }
          this.interruptManager.resolveClientToolOutput(
            toolCallId,
            parsedOutput,
          )
        }
        continue
      }
      const clientTool = this.clientToolsRef.current.get(binding.toolName)
      if (!clientTool?.execute) continue
      this.hydratedClientToolCallIds.add(toolCallId)
      let input: unknown = toolCall?.input
      if (input === undefined && toolCall?.arguments) {
        try {
          input = JSON.parse(toolCall.arguments)
        } catch {
          input = {}
        }
      }
      this.runClientTool(
        {
          toolCallId,
          toolName: binding.toolName,
          input: input ?? {},
        },
        clientTool,
      )
    }
  }

  private applyResumeSnapshot(snapshot: ChatResumeSnapshot): void {
    this.hydratedClientToolCallIds.clear()
    const resumeState = readResumeState(snapshot)
    if (resumeState === undefined) {
      this.lastResume = null
      this.interruptManager.reset({ source: 'hydrate' })
      return
    }
    this.lastResume = resumeState
    const pendingInterrupts = Array.isArray(snapshot.pendingInterrupts)
      ? snapshot.pendingInterrupts
      : []
    if (pendingInterrupts.length === 0) {
      this.interruptManager.reset({ source: 'hydrate' })
      return
    }
    const generation = this.interruptGeneration(pendingInterrupts)
    this.interruptManager.hydrate(
      {
        threadId: resumeState.threadId,
        interruptedRunId: resumeState.runId,
        generation,
        interrupts: pendingInterrupts,
      },
      'hydrate',
    )
    this.syncHydratedApprovalToolCalls()
    if (this.tailing) {
      this.reconcileHydratedClientTools()
    }
  }

  /**
   * Apply a resume snapshot read from durable storage (or null when storage
   * loaded messages with no active resume). Restores interrupt state, clears
   * stale SSR snapshots when null, and rejoins bare in-flight runs.
   */
  private applyPersistedResume(snapshot: ChatResumeSnapshot | null): void {
    if (!snapshot) {
      this.lastResume = null
      this.rejoinRunId = null
      this.localApprovals = null
      this.pendingLocalApprovals = []
      this.hydratedClientToolCallIds.clear()
      this.interruptManager.reset({ source: 'hydrate' })
      this.settleSeededRun()
      return
    }
    this.applyResumeSnapshot(snapshot)
    const hasInterrupts =
      Array.isArray(snapshot.pendingInterrupts) &&
      snapshot.pendingInterrupts.length > 0
    const runId = snapshot.resumeState?.runId
    // A cached run pointer only reaches here through the persistor, which exists
    // only in client-authoritative mode, so a bare in-flight run rejoins here.
    // (Server-authoritative reconnect is resolved from the server by threadId in
    // `hydrateFromServer`.)
    if (!hasInterrupts && runId) {
      this.rejoinRunId = runId
      this.maybeRejoinInFlight(runId)
    } else {
      this.rejoinRunId = null
      this.settleSeededRun()
    }
  }

  /**
   * Rejoin a persisted in-flight run, guarded so it fires at most once and never
   * while another run is already active. Skipped when the connection is not
   * resumable (`joinRun` absent), so a non-durable transport is a no-op.
   */
  private maybeRejoinInFlight(
    runId: string,
    fallbackInterrupts?: NonNullable<ChatHydrationResult['interrupts']>,
  ): void {
    if (!this.connection.joinRun) return
    if (this.disposed || !this.tailing) return
    if (this.rejoinedRunId === runId) return
    // A fresh send (or an already-running rejoin) owns the client; don't stomp it.
    // `abortController`, not `isLoading`: a seeded run loads before its stream.
    if (this.abortController) return
    if (this.cancelledRunId === runId) return
    this.rejoinedRunId = runId
    this.resumeInFlightRun(runId, fallbackInterrupts)
  }

  /**
   * Server-authoritative mount hydration (`persistence: true`). The client holds
   * no transcript and no run pointer; on mount it asks the server — keyed by the
   * stable threadId — for the stored transcript and whether a run is still
   * generating. The transcript repaints immediately; an in-flight run is tailed
   * through the same durability rejoin as a reload. Best-effort and
   * non-blocking: a failure leaves the client empty rather than throwing, and a
   * send that starts first owns the client (hydration then backs off).
   */
  private hydrateFromServer(conflict?: {
    interruptedRunId: string
    attempt: number
  }): void {
    const hydrate = this.connection.hydrate
    if (!hydrate || this.abortController || this.disposed) {
      this.syncIsHydrating()
      return
    }
    // A re-attach while the last GET is still out reuses that GET. React Strict
    // Mode runs mount effects twice (attach, detach, attach), and the GET
    // applies its result because a view is attached again when it returns.
    if (this.hydrationInFlight === this.historyGeneration) return
    const pageSize = this.historyPageSize
    const hydrateOptions: ChatHydrateOptions | undefined =
      pageSize === undefined ? undefined : { limit: pageSize }
    // Settles only after the transcript is applied and any in-flight run is
    // re-joined, so `isLoading` turns on before `isHydrating` turns off.
    void (async () => {
      let result: ChatHydrationResult
      const generation = this.historyGeneration
      this.hydrationInFlight = generation
      // After a conflict the transcript is on screen already, so it is not loading.
      if (!conflict) this.syncIsHydrating()
      // A send, a clear, or a newer load clears or replaces `hydrationInFlight`
      // (see `supersedeHydration`). Then this result is stale.
      const isCurrent = () =>
        this.hydrationInFlight === generation &&
        generation === this.historyGeneration
      let current: boolean
      try {
        result = await hydrate(this.threadId, hydrateOptions)
        // The winner can commit between reading the transcript and reading
        // the pending batch. Confirm an idle snapshot once before applying it.
        if (
          conflict &&
          result.activeRun === null &&
          result.interrupts === null &&
          isCurrent() &&
          this.tailing &&
          !this.disposed &&
          !this.abortController
        ) {
          result = await hydrate(this.threadId, hydrateOptions)
        }
      } catch (cause) {
        // Same staleness guard as the success path below: a failure from an
        // older attempt must not touch the state of a newer one.
        if (isCurrent() && !this.retryConflictHydration(conflict)) {
          this.failHydration(cause)
        }
        return
      } finally {
        current = isCurrent()
        if (this.hydrationInFlight === generation) {
          this.hydrationInFlight = undefined
        }
      }
      if (!current) return
      // NO VIEW IS WATCHING ANY MORE (it unmounted while this fetch was in
      // flight). Applying anything now is pointless, and one thing is actively
      // harmful: the branch below calls `maybeRejoinInFlight`, which opens a TAIL.
      // A tail started here belongs to a view that has gone, so nothing will ever
      // abort it, and a browser allows only ~6 connections per origin — so a
      // handful of switches starve the page and every later request queues.
      //
      // `!this.tailing` is the case that actually bites: a switch calls `detach()`,
      // not `dispose()`, so a `disposed`-only check let the leak straight through.
      if (this.disposed || !this.tailing) return
      // A send may have started while the fetch was in flight — don't stomp it.
      if (this.abortController) return
      // Another client's answer is still in flight. A pending batch applied now
      // would run the client tool again, and a transcript applied now would miss
      // the answer, so keep the current state and ask later.
      if (conflict) {
        const otherRunActive =
          result.activeRun !== null &&
          result.activeRun.runId !== conflict.interruptedRunId
        const stillPending =
          result.interrupts?.runId === conflict.interruptedRunId &&
          result.interrupts.pending.length > 0
        if (otherRunActive || stillPending) {
          this.retryConflictHydration(conflict, otherRunActive)
          return
        }
      }
      // A retry after a failed load succeeded: drop that failure, but not an
      // error something else set since.
      if (this.hydrationError && this.error === this.hydrationError) {
        this.setError(undefined)
        this.setStatus('ready')
      }
      this.hydrationError = undefined
      this.applyHydrationPage(result.page)
      if (result.messages.length > 0) {
        const windowMessages = normalizeMessagesDates(result.messages)
        this.processor.setMessages(windowMessages)
        this.rememberServerMessageIds(windowMessages)
      }
      if (
        result.interrupts &&
        result.interrupts.pending.length > 0 &&
        (!result.activeRun?.runId ||
          result.activeRun.runId === result.interrupts.runId)
      ) {
        this.rejoinRunId = null
        this.localApprovals = null
        this.pendingLocalApprovals = []
        this.applyResumeSnapshot({
          resumeState: {
            threadId: this.threadId,
            runId: result.interrupts.runId,
          },
          pendingInterrupts: result.interrupts.pending,
        })
      } else if (result.activeRun?.runId) {
        const fallbackInterrupts =
          result.interrupts && result.interrupts.pending.length > 0
            ? result.interrupts
            : undefined
        this.localApprovals = null
        this.pendingLocalApprovals = []
        this.hydratedClientToolCallIds.clear()
        // Nothing waits on the server, so an interrupt still held here is stale.
        if (!fallbackInterrupts) {
          this.interruptManager.reset({ source: 'hydrate' })
        }
        this.rejoinRunId = result.activeRun.runId
        this.maybeRejoinInFlight(result.activeRun.runId, fallbackInterrupts)
      } else {
        // Server reported no active run and no pending interrupts: clear any
        // stale interrupt or resume state left from an earlier mount or SSR.
        this.lastResume = null
        this.rejoinRunId = null
        this.localApprovals = null
        this.pendingLocalApprovals = []
        this.hydratedClientToolCallIds.clear()
        if (
          this.interruptManager.getDescriptors().length > 0 ||
          this.interruptManager.getInterrupts().length > 0
        ) {
          this.interruptManager.reset({ source: 'hydrate' })
        }
      }
    })().finally(() => {
      this.syncIsHydrating()
      this.settleSeededRun()
    })
  }

  /**
   * Ask the server again, with backoff, after another client's answer won.
   * Stops when the view detaches or the interrupt batch here changes. Returns
   * false when no attempt is left.
   *
   * ponytail: gives up after about 15 s when no other run is active, which
   * means the other client's resume failed. A remount hydrates again.
   */
  private retryConflictHydration(
    conflict: { interruptedRunId: string; attempt: number } | undefined,
    otherRunActive = false,
  ): boolean {
    if (!conflict || (conflict.attempt >= 5 && !otherRunActive)) return false
    const descriptors = this.interruptManager.getDescriptors()
    const detachGeneration = this.detachGeneration
    setTimeout(
      () => {
        if (
          this.disposed ||
          detachGeneration !== this.detachGeneration ||
          this.interruptManager.getResuming() ||
          this.interruptManager.getDescriptors() !== descriptors
        ) {
          return
        }
        this.hydrateFromServer({ ...conflict, attempt: conflict.attempt + 1 })
      },
      Math.min(500 * 2 ** conflict.attempt, 8000),
    )
    return true
  }

  /**
   * End the loading state of a seeded run (see the constructor) that no stream
   * took over: the server reported no such run, or the thread failed to load.
   * Does nothing while a stream owns the client.
   */
  private settleSeededRun(): void {
    if (!this.isLoading || this.abortController) return
    this.setCurrentRunId(null)
    this.setIsLoading(false)
    if (this.status === 'streaming') this.setStatus('ready')
    // Sends made while the seed looked live were queued behind it.
    void this.drainPostStreamActions()
    if (this.status === 'ready') void this.drainQueue()
  }

  /**
   * Surface a mount-hydration failure (`persistence: true`) on the observable
   * fields, mirroring `GenerationClient.failHydration`, so "this thread failed
   * to load" is distinguishable from "this thread has no messages" and the app
   * can show an error / offer a retry. A genuine miss — the server having no
   * record for a fresh thread — resolves normally and never reaches here; only a
   * thrown transport / authorize-gate error does.
   *
   * Skipped when the view unmounted (`!tailing`) or a `sendMessage` took
   * ownership while the hydrate GET was in flight, so a live run's state always
   * wins over a stale mount-time failure — same guard as the success path above.
   */
  private failHydration(cause: unknown): void {
    if (this.disposed || !this.tailing) return
    if (this.abortController) return
    const error = cause instanceof Error ? cause : new Error(String(cause))
    // Mirror the send path: a BYOK key that is missing / locked must still
    // trigger the key-request flow on thread load, not just be reported.
    if (error instanceof ByokMissingError) {
      this.byok?.request(error.provider, 'missing')
    }
    if (error instanceof ByokBlockedError && error.reason === 'locked') {
      this.byok?.request(error.provider, 'locked')
    }
    this.hydrationError = error
    this.setStatus('error')
    this.setError(error)
    this.callbacksRef.current.onError(error)
  }

  mountDevtools(): void {
    if (this.devtoolsMounted) {
      return
    }

    this.devtoolsMounted = true
    this.devtoolsBridge.mountWithTools(this.processor.getMessages().length)
  }

  /**
   * Drain a runId-less RUN_ERROR that belongs to a cleared run the client is
   * still tracking. The persistor owns the cleared-run bookkeeping; the client
   * owns the active-run / session / processing state.
   */
  private drainIgnoredRunlessChunk(chunk: StreamChunk): void {
    if (chunk.type !== 'RUN_ERROR') return
    const runId = this.clearedStreamTracker.takeRunlessRunId()
    if (!runId) return
    this.activeRunIds.delete(runId)
    this.setSessionGenerating(this.activeRunIds.size > 0)
    this.resolveProcessing()
  }

  private retireIgnoredClearedTerminalChunk(chunk: StreamChunk): void {
    if (chunk.type !== 'RUN_FINISHED' && chunk.type !== 'RUN_ERROR') return
    const runId =
      getChunkRunId(chunk) ?? this.clearedStreamTracker.takeRunlessRunId()
    if (!runId) return
    this.activeRunIds.delete(runId)
    this.setSessionGenerating(this.activeRunIds.size > 0)
    if (!getChunkRunId(chunk)) {
      this.resolveProcessing()
    }
  }

  private updateRunLifecycle(
    chunk: StreamChunk,
    options?: { resolveProcessing?: boolean },
  ): void {
    if (chunk.type === 'RUN_STARTED') {
      const chunkRunId = getChunkRunId(chunk) ?? chunk.runId
      const parentRunId =
        'parentRunId' in chunk && typeof chunk.parentRunId === 'string'
          ? chunk.parentRunId
          : undefined
      if (parentRunId) {
        if (this.runParents.size >= 1024 && !this.runParents.has(chunkRunId)) {
          const oldest = this.runParents.keys().next().value
          if (oldest !== undefined) this.runParents.delete(oldest)
        }
        this.runParents.set(chunkRunId, parentRunId)
        if (this.supersededInterruptRunIds.has(chunkRunId)) {
          this.markLineageAnswered(parentRunId)
        }
      }
      this.activeResumeThreadId =
        'threadId' in chunk && typeof chunk.threadId === 'string'
          ? chunk.threadId
          : this.activeResumeThreadId
      this.activeResumeRunId = chunkRunId
      // Late RUN_STARTED for a run that already finished is replay, not a live
      // turn. A new send can reuse a finished run id while isLoading is true.
      const isAnsweredReplayStart =
        this.supersededInterruptRunIds.has(chunkRunId) && !this.isLoading
      if (!isAnsweredReplayStart) {
        this.activeRunIds.add(chunkRunId)
        this.clearedStreamTracker.onRunStarted(chunkRunId)
        this.setSessionGenerating(true)
      }
      // Persist a live-run resume snapshot so a full page reload can rejoin this
      // in-flight run via joinRun. Only a persistor writes it, and a persistor
      // exists only in client-authoritative mode; server-authoritative reconnect
      // is resolved from the server by threadId in `hydrateFromServer`, so no
      // client-cached run pointer (which goes stale the moment a turn spans a
      // second run) is ever written. Interrupt/terminal handling overwrites or
      // clears it in observeInterruptState.
      if (
        this.persistor &&
        this.connection.joinRun &&
        (!this.lastResume || this.activeInterruptSubmission !== undefined) &&
        !isAnsweredReplayStart
      ) {
        this.persistResumeSnapshot(
          {
            threadId: this.activeResumeThreadId ?? this.threadId,
            runId: chunkRunId,
          },
          { includeInterrupts: false },
        )
      }
      if (
        this.lastResume &&
        this.supersededInterruptRunIds.has(this.lastResume.runId)
      ) {
        this.lastResume = null
        this.persistor?.persistResumeSnapshot(null)
        this.interruptManager.reset()
      }
      return
    }

    if (chunk.type !== 'RUN_FINISHED' && chunk.type !== 'RUN_ERROR') {
      return
    }

    const runId = getChunkRunId(chunk)
    if (runId) {
      this.activeRunIds.delete(runId)
      this.clearedStreamTracker.onRunSettled(runId)
    } else if (chunk.type === 'RUN_ERROR') {
      // RUN_ERROR without runId is a session-level error; clear all runs.
      this.activeRunIds.clear()
      this.clearedStreamTracker.onSessionRunError()
    }
    this.setSessionGenerating(this.activeRunIds.size > 0)
    const skipProcessingResolve =
      chunk.type === 'RUN_FINISHED' && isIntermediateToolTurn(chunk)
    if (options?.resolveProcessing !== false && !skipProcessingResolve) {
      this.resolveProcessing()
    }
  }

  /**
   * Track interrupt state off the stream's terminal events. A RUN_FINISHED with
   * an interrupt outcome records the pending interrupts + the run/thread to
   * resume; any other terminal event for the tracked/current run clears that
   * state. This is interrupt (state) resume — there is no delivery cursor.
   */
  private observeInterruptState(chunk: StreamChunk): void {
    if (chunk.type !== 'RUN_FINISHED' && chunk.type !== 'RUN_ERROR') {
      return
    }

    if (this.activeInterruptSubmission && chunk.type === 'RUN_ERROR') {
      return
    }
    const runId = getChunkRunId(chunk)
    const threadId =
      'threadId' in chunk && typeof chunk.threadId === 'string'
        ? chunk.threadId
        : this.activeResumeThreadId

    // Record answered lineage before hydrating a pause. Intermediate
    // tool_calls RUN_FINISHED is a mid-turn handoff, not an answered pause.
    if (
      runId &&
      !isIntermediateToolTurn(chunk) &&
      (chunk.type === 'RUN_ERROR' ||
        (chunk.type === 'RUN_FINISHED' && chunk.outcome?.type !== 'interrupt'))
    ) {
      this.markLineageAnswered(runId)
    }

    if (chunk.type === 'RUN_FINISHED' && chunk.outcome?.type === 'interrupt') {
      // Track the REQUEST run id (what the client sent) so a resume targets the
      // same run even when provider events carry their own run id.
      const interruptedRunId =
        this.currentRunId ?? runId ?? this.activeResumeRunId ?? ''
      // Replay re-emits a pause that a continuation already answered.
      if (
        interruptedRunId &&
        this.supersededInterruptRunIds.has(interruptedRunId)
      ) {
        return
      }
      this.rejoinRunId = null
      this.localApprovals = null
      this.pendingLocalApprovals = []
      this.hydratedClientToolCallIds.clear()
      this.lastResume = {
        threadId: threadId ?? this.threadId,
        runId: interruptedRunId,
      }
      this.interruptManager.hydrate(
        {
          threadId: this.lastResume.threadId,
          interruptedRunId,
          generation: this.interruptGeneration(chunk.outcome.interrupts),
          interrupts: chunk.outcome.interrupts,
        },
        'live',
      )
      return
    }

    const isRunlessSessionError = chunk.type === 'RUN_ERROR' && !runId
    const isTrackedRunTerminal = Boolean(
      runId && this.lastResume?.runId === runId,
    )
    const isCurrentRunTerminal = Boolean(
      (runId && this.currentRunId === runId) ||
      (this.currentRunId && this.lastResume?.runId === this.currentRunId),
    )
    // Provider adapters sometimes stamp a different run id on continuation
    // events than the client-generated request id. RUN_STARTED updates
    // `activeResumeRunId`, so match that too.
    const isActiveStreamRunTerminal = Boolean(
      this.isLoading &&
      runId &&
      (runId === this.activeResumeRunId || runId === this.currentRunId),
    )
    const isCurrentStreamTerminal =
      this.isLoading && chunk.type === 'RUN_FINISHED' && !runId
    // A resume batch that finishes successfully (or with a non-interrupt
    // terminal) must always clear pending interrupts — even when the provider
    // run id does not correlate. Otherwise Approve works once but the UI
    // keeps showing a stale prompt and blocks follow-up turns.
    const isActiveInterruptSubmissionTerminal = Boolean(
      this.activeInterruptSubmission &&
      this.isLoading &&
      chunk.type === 'RUN_FINISHED' &&
      chunk.outcome?.type !== 'interrupt',
    )
    // Replay can deliver a parent pause after a descendant already finished,
    // and this terminal's run id may not match lastResume.
    const isLineageDescendantTerminal = Boolean(
      this.lastResume &&
      this.supersededInterruptRunIds.has(this.lastResume.runId),
    )
    if (
      isRunlessSessionError ||
      isTrackedRunTerminal ||
      isCurrentRunTerminal ||
      isActiveStreamRunTerminal ||
      isCurrentStreamTerminal ||
      isActiveInterruptSubmissionTerminal ||
      isLineageDescendantTerminal
    ) {
      this.lastResume = null
      this.rejoinRunId = null
      this.localApprovals = null
      this.hydratedClientToolCallIds.clear()
      // Run settled without an interrupt: drop the durable resume snapshot so a
      // later reload does not try to rejoin a finished run.
      this.persistor?.persistResumeSnapshot(null)
      this.interruptManager.reset()
      return
    }
    this.notifyResumeStateChange('live')
  }

  /** Walk parentRunId links and mark this run plus its ancestors as answered. */
  private markLineageAnswered(runId: string): void {
    let current: string | undefined = runId
    let hops = 0
    while (current !== undefined && hops < MAX_RUN_LINEAGE_DEPTH) {
      if (this.supersededInterruptRunIds.has(current)) return
      if (this.supersededInterruptRunIds.size >= 1024) {
        const oldest = this.supersededInterruptRunIds.values().next().value
        if (oldest !== undefined) this.supersededInterruptRunIds.delete(oldest)
      }
      this.supersededInterruptRunIds.add(current)
      current = this.runParents.get(current)
      hops++
    }
  }

  /**
   * The interrupt-resume state for the active/interrupted run (its run/thread
   * ids), or null when there is nothing to resume. Apps can persist this to
   * resume interrupts across a full reload.
   */
  getResumeState(): ChatResumeState | null {
    return this.lastResume ? { ...this.lastResume } : null
  }

  /**
   * The id of the run this client has in flight — one it started via a send or
   * rejoined via `joinRun` — or null when there is none. Unlike
   * {@link getResumeState}, this tracks ordinary runs too, not only one that is
   * interrupted or being resumed. A run another client started and that arrives
   * over a live subscription is not this client's run and is not reported here.
   */
  getCurrentRunId(): string | null {
    return this.currentRunId
  }

  private setCurrentRunId(runId: string | null): void {
    if (this.currentRunId === runId) return
    patchAtom(this.snapshotAtom, { runId })
    this.callbacksRef.current.onRunIdChange(runId)
  }

  getInterruptState(): ChatInterruptState<TTools, TInterrupts> {
    return this.interruptManager.getState()
  }

  getInterrupts(): BoundInterrupts<TTools, TInterrupts> {
    return this.interruptManager.getInterrupts() as BoundInterrupts<
      TTools,
      TInterrupts
    >
  }

  /**
   * The raw interrupt descriptors the current run waits on. Unlike
   * `getInterrupts()`, this includes client-tool executions. Pass them as
   * `pendingInterrupts` in a resume snapshot to hand the run to a new client.
   */
  getInterruptDescriptors(): ReadonlyArray<ChatPendingInterrupt> {
    return this.interruptManager.getDescriptors()
  }

  resolveInterrupts(approved: boolean): void
  resolveInterrupts(
    resolver: (
      interrupt: ResolvableChatInterrupt<TTools, TInterrupts>,
    ) => undefined,
  ): void
  resolveInterrupts(
    resolution:
      | boolean
      | ((
          interrupt: ResolvableChatInterrupt<TTools, TInterrupts>,
        ) => undefined),
  ): void {
    if (this.disposed) return
    // Branch so TypeScript can select the InterruptManager.resolve overloads.
    if (typeof resolution === 'boolean') {
      this.interruptManager.resolve(resolution)
      return
    }
    this.interruptManager.resolve(resolution)
  }

  cancelInterrupts(): void {
    if (this.disposed) return
    const running = [...this.interruptToolControllers].filter(([id]) =>
      this.interruptManager.hasClientToolInterrupt(id),
    )
    this.interruptManager.cancel()
    // Release the wait after cancellation is staged, even if a tool ignores abort.
    for (const [, controller] of running) controller.abort()
  }

  retryInterrupts(): void {
    if (this.disposed) return
    this.interruptManager.retry()
  }

  /** Unsafe low-level resume escape hatch. Prefer bound interrupt methods. */
  resumeInterruptsUnsafe(
    resume: Array<RunAgentResumeItem>,
    state?: ChatResumeState,
  ): Promise<boolean> {
    const target = state ?? this.lastResume
    if (!target) return Promise.resolve(false)
    return this.resumeInterruptsUnsafeForGeneration(
      resume,
      target,
      this.continuationGeneration,
    )
  }

  private resumeInterruptsUnsafeForGeneration(
    resume: Array<RunAgentResumeItem>,
    target: ChatResumeState,
    continuationGeneration: number,
  ): Promise<boolean> {
    if (
      this.disposed ||
      continuationGeneration !== this.continuationGeneration
    ) {
      return Promise.resolve(false)
    }
    // Auto-executed client tools resolve during the parent stream's
    // `pendingToolExecutions` wait — while `isLoading` is still true.
    // Defer the child continuation until that stream settles so we do not
    // race the parent cleanup or return a false "could not start" failure.
    if (this.isLoading) {
      return new Promise<boolean>((resolve, reject) => {
        this.queuePostStreamAction(
          async () => {
            if (this.lastResume?.runId !== target.runId) {
              resolve(false)
              return
            }
            try {
              resolve(
                await this.resumeInterruptsUnsafeForGeneration(
                  resume,
                  target,
                  continuationGeneration,
                ),
              )
            } catch (error) {
              reject(error)
            }
          },
          () => resolve(false),
        )
      })
    }
    this.pendingResumeThreadId = target.threadId
    this.pendingResumeParentRunId = target.runId
    this.pendingResumeItems = [...resume]
    return this.streamResponse()
  }

  private async submitInterruptBatch(
    submission: InterruptManagerSubmission,
  ): Promise<void> {
    // Staged before disposal, submitted after: never resume on a disposed
    // client, and never cancel the durable server run either.
    if (this.disposed) return
    const local = this.localApprovals
    if (local?.runId === submission.interruptedRunId) {
      // No server asked for these approvals, so no server run resumes.
      this.localApprovals = null
      this.interruptManager.reset()
      for (const resolution of submission.resolutions) {
        const call = local.calls.get(resolution.interruptId)
        if (call) this.answerLocalApproval(call, resolution.payload)
      }
      return
    }
    const continuationGeneration = this.continuationGeneration
    const detachGeneration = this.detachGeneration
    this.activeInterruptSubmission = submission
    this.interruptSubmissionFailure = undefined
    // Only this batch's ids: an earlier batch may still read its own.
    for (const resolution of submission.resolutions) {
      this.committedInterruptIds.delete(resolution.interruptId)
    }
    // Snapshot approval parts before mutating them so a failed continuation
    // reverts them to `approval-requested` instead of leaking stale approvals.
    const approvalIdsToUpdate = new Set<string>()
    for (const resolution of submission.resolutions) {
      if (readApprovalApproved(resolution.payload) !== undefined) {
        approvalIdsToUpdate.add(resolution.interruptId)
      }
    }
    const approvalSnapshots = collectApprovalSnapshots(
      this.processor.getMessages(),
      approvalIdsToUpdate,
    )
    // Reflect approval decisions in the local message tree immediately so a
    // follow-up turn does not re-serialize tool-calls still stuck in
    // `approval-requested` (issue #532).
    for (const resolution of submission.resolutions) {
      const approved = readApprovalApproved(resolution.payload)
      if (approved === undefined) continue
      const approvalId = resolution.interruptId
      this.processor.addToolApprovalResponse(approvalId, approved)
    }
    // Write the client-tool answers of this batch. A failed attempt takes them
    // off the tree below, so a retry must put them back.
    const answeredToolCallIds = new Set<string>()
    for (const descriptor of this.interruptManager.getDescriptors()) {
      const resolution = submission.resolutions.find(
        (item) => item.interruptId === descriptor.id,
      )
      if (
        descriptor.reason !== 'tanstack:client_tool_execution' ||
        !descriptor.toolCallId ||
        resolution?.status !== 'resolved'
      ) {
        continue
      }
      const payload = resolution.payload
      const errorText =
        tanstackMetadata(resolution)?.state === 'output-error' &&
        typeof payload === 'object' &&
        payload !== null &&
        'error' in payload &&
        typeof payload.error === 'string'
          ? payload.error
          : undefined
      answeredToolCallIds.add(descriptor.toolCallId)
      this.processor.addToolResult(
        descriptor.toolCallId,
        errorText === undefined ? payload : null,
        errorText,
      )
    }
    const resumed = await this.resumeInterruptsUnsafeForGeneration(
      [...submission.resolutions],
      {
        threadId: submission.threadId,
        runId: submission.interruptedRunId,
      },
      continuationGeneration,
    ).finally(() => {
      // Only clear if this resume still owns the client: `stop()` may have
      // invalidated it while the submission was settling.
      if (this.activeInterruptSubmission === submission) {
        this.activeInterruptSubmission = undefined
      }
    })
    if (continuationGeneration !== this.continuationGeneration) {
      return
    }
    const failure = this.takeInterruptSubmissionFailure()
    // The server used every answer before the continuation failed (or the view
    // detached). Reverting would show answered interrupts again, so clean up
    // as on success instead.
    const committed =
      failure === undefined &&
      submission.resolutions.length > 0 &&
      submission.resolutions.every((resolution) =>
        this.committedInterruptIds.has(resolution.interruptId),
      )
    for (const resolution of submission.resolutions) {
      this.committedInterruptIds.delete(resolution.interruptId)
    }
    if (
      !committed &&
      (failure !== undefined ||
        !resumed ||
        detachGeneration !== this.detachGeneration)
    ) {
      if (approvalSnapshots.length > 0) {
        const reverted = revertApprovalParts(
          this.processor.getMessages(),
          approvalSnapshots,
        )
        this.processor.setMessages(reverted)
      }
      if (answeredToolCallIds.size > 0) {
        this.processor.setMessages(
          removeToolAnswers(this.processor.getMessages(), answeredToolCallIds),
        )
      }
      if (
        this.lastResume &&
        this.interruptManager.getDescriptors().length > 0
      ) {
        this.persistResumeSnapshot(this.lastResume)
      }
      if (failure !== undefined) {
        // Another client answered first. Its run settles this batch, so take
        // the outcome from the server.
        if (
          !this.cachesMessages &&
          this.tailing &&
          failure.errors.some(
            (error) => error.code === 'conflict' && error.retryable,
          )
        ) {
          // The hydration that settles the conflict also drops its error.
          this.hydrationError = this.error
          this.hydrateFromServer({
            interruptedRunId: submission.interruptedRunId,
            attempt: 0,
          })
        }
        throw { errors: failure.errors }
      }
      // The server may have used the answers and lost the signal. With
      // server persistence, ask the server instead of trusting the revert.
      if (!this.cachesMessages && this.tailing) this.hydrateFromServer()
      throw new Error('Interrupt continuation could not be started.')
    }
    // Belt-and-suspenders: if the continuation stream finished successfully
    // but correlation failed to clear resume state, drop it now so the next
    // user turn is not blocked by a stale interrupt prompt.
    if (this.lastResume?.runId === submission.interruptedRunId) {
      this.lastResume = null
      this.rejoinRunId = null
      this.persistor?.persistResumeSnapshot(null)
      this.interruptManager.reset()
    }
  }

  private takeInterruptSubmissionFailure():
    | { errors: ReadonlyArray<InterruptSubmissionError> }
    | undefined {
    const failure = this.interruptSubmissionFailure
    this.interruptSubmissionFailure = undefined
    return failure
  }

  private interruptGeneration(
    interrupts: ReadonlyArray<ChatPendingInterrupt>,
  ): number {
    let generation: number | undefined
    for (const interrupt of interrupts) {
      const binding = readInterruptBinding(interrupt)
      if (!binding) continue
      if (generation !== undefined && generation !== binding.generation) {
        return 0
      }
      generation = binding.generation
    }
    return generation ?? 0
  }

  private generateUniqueId(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(7)}`
  }

  /** Frozen copies of unchanged messages and parts, keyed by the live object. */
  private readonly frozenMessages = new WeakMap<object, object>()
  private snapshotSubscriberCount = 0
  private snapshotMessagesDirty = false
  private pendingRawSnapshotMessages:
    | ReadonlyArray<UIMessage<TTools, unknown, undefined, TActivities>>
    | undefined = undefined
  private prevRawSnapshotMessages:
    | ReadonlyArray<UIMessage<TTools, unknown, undefined, TActivities>>
    | undefined = undefined
  private prevFrozenSnapshotMessages:
    | ReadonlyArray<UIMessage<TTools, unknown, undefined, TActivities>>
    | undefined = undefined
  private readonly devtoolsMessageCache = new WeakMap<UIMessage, UIMessage>()
  private processingNonSubagentDelta = false
  private readonly textPacer: TextPacer | undefined
  private processingTextEvent = false

  /** Give the UI the messages to render. */
  private showMessages(messages: Array<UIMessage>): void {
    const typedMessages = messages as Array<
      UIMessage<TTools, unknown, undefined, TActivities>
    >
    if (this.snapshotSubscriberCount > 0) {
      const frozen = freezeSnapshotMessages(
        this.frozenMessages,
        typedMessages,
        this.prevRawSnapshotMessages,
        this.prevFrozenSnapshotMessages,
      )
      this.prevRawSnapshotMessages = typedMessages
      this.prevFrozenSnapshotMessages = frozen
      this.pendingRawSnapshotMessages = undefined
      this.snapshotMessagesDirty = false
      patchAtom(this.snapshotAtom, { messages: frozen })
    } else {
      this.pendingRawSnapshotMessages = typedMessages
      this.snapshotMessagesDirty = true
    }
    this.callbacksRef.current.onMessagesChange(messages)
  }

  private flushSnapshotMessagesIfDirty(): void {
    if (!this.snapshotMessagesDirty) return
    this.snapshotMessagesDirty = false
    const raw = this.pendingRawSnapshotMessages
    this.pendingRawSnapshotMessages = undefined
    if (!raw) return
    const frozen = freezeSnapshotMessages(
      this.frozenMessages,
      raw,
      this.prevRawSnapshotMessages,
      this.prevFrozenSnapshotMessages,
    )
    this.prevRawSnapshotMessages = raw
    this.prevFrozenSnapshotMessages = frozen
    patchAtom(this.snapshotAtom, { messages: frozen })
  }

  private freezeSnapshotQueue(
    queue: Array<QueuedMessage>,
  ): ReadonlyArray<QueuedMessage> {
    return Object.freeze(
      queue.map((item) => {
        if (typeof item.content !== 'object') return Object.freeze({ ...item })
        const content = Array.isArray(item.content.content)
          ? Object.freeze(
              item.content.content.map((part) => freezeSnapshotPart(part)),
            )
          : item.content.content
        return Object.freeze({
          ...item,
          content: Object.freeze({ ...item.content, content }),
        })
      }),
    ) as ReadonlyArray<QueuedMessage>
  }

  /** The atom with messages, queue, and interrupt state read fresh. */
  private readSnapshot(
    isHydrating: boolean,
  ): ChatClientSnapshot<TTools, TInterrupts, TActivities> {
    const rawMessages = this.processor.getMessages() as Array<
      UIMessage<TTools, unknown, undefined, TActivities>
    >
    const frozenMessages = freezeSnapshotMessages(
      this.frozenMessages,
      rawMessages,
      this.prevRawSnapshotMessages,
      this.prevFrozenSnapshotMessages,
    )
    this.prevRawSnapshotMessages = rawMessages
    this.prevFrozenSnapshotMessages = frozenMessages
    this.snapshotMessagesDirty = false
    return Object.freeze({
      ...this.snapshotAtom.get(),
      messages: frozenMessages,
      queue: this.freezeSnapshotQueue(this.getQueue()),
      isHydrating,
      interruptState: this.interruptManager.getState(),
    })
  }

  /**
   * Subscribe to UI snapshot changes. Does not fire with the current value;
   * read {@link getSnapshot} first.
   *
   * Named separately from {@link subscribe} (the live connection loop).
   */
  subscribeSnapshot = (listener: () => void): (() => void) => {
    this.flushSnapshotMessagesIfDirty()
    this.snapshotSubscriberCount++
    const unsub = subscribeAtom(this.snapshotAtom, listener)
    let active = true
    return () => {
      if (!active) return
      active = false
      if (this.snapshotSubscriberCount > 0) this.snapshotSubscriberCount--
      unsub()
    }
  }

  /**
   * Current UI snapshot. The snapshot, `messages`, `queue`, and their entries
   * are frozen copies. `interruptState` is the interrupt manager's own state.
   */
  getSnapshot = (): ChatClientSnapshot<TTools, TInterrupts, TActivities> => {
    this.flushSnapshotMessagesIfDirty()
    return this.snapshotAtom.get()
  }

  private getWireClientTools() {
    if (this.cachedWireClientTools === null) {
      this.cachedWireClientTools = Array.from(
        this.clientToolsRef.current.values(),
      ).map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.inputSchema
          ? convertSchemaToJsonSchema(t.inputSchema)
          : { type: 'object' },
      }))
    }
    return this.cachedWireClientTools
  }

  private setIsLoading(isLoading: boolean): void {
    if (this.isLoading === isLoading) return
    if (!isLoading) this.textPacer?.finish()
    patchAtom(this.snapshotAtom, { isLoading })
    this.callbacksRef.current.onLoadingChange(isLoading)
    this.events.loadingChanged(isLoading)
    if (isLoading) this.supersedeHydration()
  }

  /**
   * A send or a clear now owns the transcript. A load that is still pending can
   * no longer paint it (the generation guards drop its result), so it no longer
   * counts as hydrating.
   */
  private supersedeHydration(): void {
    this.hydrationInFlight = undefined
    this.storeHydrating = false
    this.syncIsHydrating()
  }

  private setStatus(status: ChatClientState): void {
    if (this.status === status) return
    patchAtom(this.snapshotAtom, { status })
    this.callbacksRef.current.onStatusChange(status)
    this.devtoolsBridge.emitSnapshot()
  }

  private setIsSubscribed(isSubscribed: boolean): void {
    if (this.isSubscribed === isSubscribed) return
    patchAtom(this.snapshotAtom, { isSubscribed })
    this.callbacksRef.current.onSubscriptionChange(isSubscribed)
    this.devtoolsBridge.emitSnapshot()
  }

  private setConnectionStatus(status: ConnectionStatus): void {
    if (this.connectionStatus === status) return
    patchAtom(this.snapshotAtom, { connectionStatus: status })
    this.callbacksRef.current.onConnectionStatusChange(status)
    this.devtoolsBridge.emitSnapshot()
  }

  private syncIsHydrating(): void {
    const isHydrating =
      this.hydrationInFlight !== undefined || this.storeHydrating
    if (this.isHydrating === isHydrating) return
    patchAtom(this.snapshotAtom, { isHydrating })
    this.callbacksRef.current.onHydratingChange(isHydrating)
  }

  private setSessionGenerating(isGenerating: boolean): void {
    if (this.sessionGenerating === isGenerating) return
    patchAtom(this.snapshotAtom, { sessionGenerating: isGenerating })
    this.callbacksRef.current.onSessionGeneratingChange(isGenerating)
    this.devtoolsBridge.emitSnapshot()
  }

  private notifyResumeStateChange(source: InterruptManagerChangeSource): void {
    const resumeState = this.getResumeState()
    // Capture state before invoking callbacks so a synchronous nested change
    // cannot pair this publication's source with a later manager snapshot.
    const interruptState = this.interruptManager.getState()
    patchAtom(this.snapshotAtom, { interruptState })
    // Persist (or clear) the durable resume snapshot so a full page reload can
    // rehydrate pending interrupts and rejoin the run. Skip overwriting with
    // the superseded interrupted run while a resumable continuation is actively
    // submitting so a mid-continuation reload rejoins the new run instead.
    const skipPersistDuringResumableSubmit = Boolean(
      this.connection.joinRun &&
      (this.activeInterruptSubmission !== undefined ||
        this.interruptManager.isSubmitting()),
    )
    if (!skipPersistDuringResumableSubmit) {
      this.persistResumeSnapshot(resumeState)
    }
    this.callbacksRef.current.onResumeStateChange(
      resumeState,
      interruptState.interrupts,
    )
    this.callbacksRef.current.onInterruptStateChange(interruptState, { source })
  }

  /**
   * Build the durable resume snapshot from the current resume state + pending
   * interrupt descriptors and hand it to the persistor (null clears it).
   */
  private persistResumeSnapshot(
    resumeState: ChatResumeState | null,
    options?: { includeInterrupts?: boolean },
  ): void {
    if (!this.persistor) return
    if (!resumeState) {
      this.persistor.persistResumeSnapshot(null)
      return
    }
    const descriptors =
      options?.includeInterrupts === false
        ? []
        : this.interruptManager.getDescriptors()
    this.persistor.persistResumeSnapshot({
      resumeState,
      ...(descriptors.length > 0
        ? { pendingInterrupts: [...descriptors] }
        : {}),
    })
  }

  private resetSessionGenerating(options?: {
    preserveClearedStreamTracking?: boolean
  }): void {
    this.activeRunIds.clear()
    if (!options?.preserveClearedStreamTracking) {
      this.clearedStreamTracker.resetActiveRuns()
    }
    this.setSessionGenerating(false)
  }

  private setError(error: Error | undefined): void {
    if (this.error === error) return
    patchAtom(this.snapshotAtom, { error })
    this.callbacksRef.current.onErrorChange(error)
    this.events.errorChanged(error?.message || null)
  }

  private buildDevtoolsBridgeOptions(
    devtools: ChatClientOptions['devtools'],
  ): ChatDevtoolsBridgeOptions {
    return {
      hookId: this.threadId,
      clientId: this.threadId,
      threadId: this.threadId,
      metadata: {
        hookName: devtools?.hookName ?? 'useChat',
        outputKind: devtools?.outputKind ?? 'chat',
        ...(devtools?.framework ? { framework: devtools.framework } : {}),
        ...(devtools?.name ? { name: devtools.name } : {}),
      },
      getSnapshot: () => this.getDevtoolsSnapshot(),
      getTools: () => this.clientToolsRef.current.values(),
      getMessages: () => this.processor.getMessages(),
      setMessages: (messages: Array<UIMessage>) => {
        this.processor.setMessages(messages)
      },
      addToolResult: (toolCallId, output, errorText) => {
        this.processor.addToolResult(toolCallId, output, errorText)
      },
      generateId: (prefix) => this.generateUniqueId(prefix),
    }
  }

  private getDevtoolsSnapshot(): AIDevtoolsChatSnapshot {
    const raw = this.processor.getMessages()
    const copiedMessages = new Array<UIMessage>(raw.length)
    for (let i = 0; i < raw.length; i++) {
      const msg = raw[i]
      if (!msg) continue
      if (this.subagentHandles.size > 0 && messageHasSubagentPart(msg)) {
        copiedMessages[i] = copyForDevtools(msg)
      } else {
        let cached = this.devtoolsMessageCache.get(msg)
        if (!cached) {
          cached = copyForDevtools(msg)
          this.devtoolsMessageCache.set(msg, cached)
        }
        copiedMessages[i] = cached
      }
    }
    return {
      // The devtools store keeps the objects it gets, and a subagent handle
      // changes in place. A copy lets the panel see each new status and part.
      messages: copiedMessages,
      status: this.status,
      isLoading: this.isLoading,
      isSubscribed: this.isSubscribed,
      connectionStatus: this.connectionStatus,
      sessionGenerating: this.sessionGenerating,
      activeRunIds: Array.from(this.activeRunIds),
      queue: this.getQueue(),
      ...(this.error ? { error: this.error.message } : {}),
    }
  }

  private findMessageIdForToolCall(toolCallId: string): string | undefined {
    const messages = this.processor.getMessages()
    for (const message of messages) {
      const match = message.parts.find(
        (part: MessagePart): part is ToolCallPart =>
          part.type === 'tool-call' && part.id === toolCallId,
      )
      if (match) return message.id
    }
    return undefined
  }

  private abortSubscriptionLoop(): void {
    this.subscriptionAbortController?.abort()
    this.subscriptionAbortController = null
  }

  private resolveProcessing(): void {
    this.processingResolve?.()
    this.processingResolve = null
  }

  private cancelInFlightStream(options?: {
    setReadyStatus?: boolean
    abortSubscription?: boolean
  }): void {
    this.abortController?.abort()
    this.abortController = null
    if (options?.abortSubscription) {
      this.abortSubscriptionLoop()
    }
    this.resolveProcessing()
    this.textPacer?.cancel()
    this.setIsLoading(false)
    // Release deliver claim so an interrupting `deliverMessage` can append
    // after abort (the superseded deliver's finally also clears the claim).
    this.deliverClaim = false
    if (options?.setReadyStatus) {
      this.setStatus('ready')
    }
  }

  /**
   * Run `cleanup`, then publish a structured-output tail. The publish calls
   * onMessagesChange, which may throw. Cleanup still finishes.
   */
  private afterCancel(
    options: { setReadyStatus?: boolean; abortSubscription?: boolean },
    cleanup: () => void,
  ): void {
    this.cancelInFlightStream(options)
    try {
      cleanup()
    } finally {
      this.reportStreamingAnswers()
    }
  }

  /**
   * Structured output keeps a short tail until the next batch. A cancel never
   * fills that batch. Flush the tail and emit when its text grew.
   * `prependMessages([])` is the public emit, and it does not settle the turn.
   * The same text does not emit twice, so onMessagesChange can call stop().
   */
  private reportStreamingAnswers(): void {
    const messages = this.processor.getMessages()
    if (structuredOutputRaw(messages) === this.publishedStructuredRaw) return
    this.processor.prependMessages([])
  }

  private reportStreamError(error: Error): void {
    const alreadyReported =
      this.errorReportedGeneration === this.streamGeneration
    this.setError(error)
    // Preserve request-level error semantics even if a RUN_ERROR arrives
    // slightly after loading flips false during stream teardown.
    if (
      this.isLoading ||
      this.status === 'submitted' ||
      this.status === 'streaming'
    ) {
      this.setStatus('error')
    }
    if (!alreadyReported) {
      this.errorReportedGeneration = this.streamGeneration
      this.callbacksRef.current.onError(error)
    }
  }

  /**
   * Start the background subscription loop.
   */
  private startSubscription(): void {
    this.subscriptionAbortController = new AbortController()
    const signal = this.subscriptionAbortController.signal

    this.consumeSubscription(signal)
      .catch((err) => {
        if (err instanceof Error && err.name !== 'AbortError') {
          this.setConnectionStatus('error')
          this.resetSessionGenerating()
          this.setIsSubscribed(false)
          this.reportStreamError(err)
        }
        // Resolve pending processing so streamResponse doesn't hang
        this.resolveProcessing()
      })
      .finally(() => {
        // Ignore stale loops that were superseded by a restart.
        if (this.subscriptionAbortController?.signal !== signal) {
          return
        }
        this.subscriptionAbortController = null
        if (!signal.aborted && this.isSubscribed) {
          this.setIsSubscribed(false)
          if (this.connectionStatus !== 'error') {
            this.setConnectionStatus('disconnected')
          }
        }
      })
  }

  /**
   * Consume chunks from the connection subscription. Chunks are processed in
   * order; the loop yields to the host after each processing budget.
   */
  private async consumeSubscription(signal: AbortSignal): Promise<void> {
    const stream = this.connection.subscribe(signal)
    const iterator = stream[Symbol.asyncIterator]()
    let chunkProcessingTime = 0
    let lastNow = performance.now()
    this.persistor?.setStreaming(true)
    try {
      while (!signal.aborted) {
        const step = await iterator.next()
        if (step.done || signal.aborted) break
        const startedAt = performance.now()
        // If awaiting the next chunk already yielded to I/O or host tasks,
        // reset the accumulated sync processing budget.
        if (startedAt - lastNow >= 1) {
          chunkProcessingTime = 0
        }
        this.processIncomingChunk(step.value)
        lastNow = performance.now()
        chunkProcessingTime += lastNow - startedAt
        if (chunkProcessingTime < STREAM_PROCESSING_BUDGET_MS) continue
        chunkProcessingTime = 0
        // Skip the yield when the page is hidden. Browsers clamp timers there,
        // and that wait paces stream pull.
        if (typeof document !== 'undefined' && document.hidden) continue
        await yieldToHost()
        lastNow = performance.now()
      }
    } finally {
      if (this.subscriptionAbortController?.signal === signal) {
        this.textPacer?.finish()
      }
      this.persistor?.setStreaming(false)
      await iterator.return?.().catch(() => {})
    }
  }

  /**
   * Re-attach to an in-flight run after a full page reload, replaying its stream
   * from the server's delivery-durability log via `joinRun` (which returns the
   * whole run so far, then tails live to completion).
   *
   * The log is the single source of truth for the run, so we rebuild the
   * in-flight assistant bubble from it rather than trying to reconcile the
   * server-hydrated partial with the replay: on the first chunk that actually
   * (re)builds a message we drop the hydrated in-flight assistant, and the
   * replay reconstructs one clean bubble. Dropping only on real content (not on
   * `RUN_STARTED`) means a rejoin that connects but delivers nothing can never
   * leave an empty bubble behind.
   *
   * Bounded connect: a durable backend keeps a from-start join open waiting for
   * a producer, so a stale pointer to an unknown/evicted run would otherwise pin
   * the UI in a loading state for the backend's full first-chunk deadline. We
   * give up after {@link REJOIN_CONNECT_DEADLINE_MS} if no chunk arrives and
   * clear the dead pointer so it does not retry on the next load.
   *
   * Replay chunks are processed WITHOUT the time-slice yield the live path uses,
   * so the buffered prefix snaps in and only the genuinely-live tail streams at
   * network speed — a reload looks like the run continued, not like it re-typed.
   */
  /** The chat config that the connection gets for a run. */
  private runConfig(tools: Map<string, AnyClientTool>): ChatRunConfig {
    return {
      threadId: this.threadId,
      tools: [...tools.values()],
      ...(this.outputSchema !== undefined && {
        outputSchema: this.outputSchema,
      }),
    }
  }

  private resumeInFlightRun(
    runId: string,
    fallbackInterrupts?: NonNullable<ChatHydrationResult['interrupts']>,
  ): void {
    const joinRun = this.connection.joinRun
    if (!joinRun) return
    const controller = new AbortController()
    this.abortController = controller
    this.setCurrentRunId(runId)
    // Record the resume state in-memory BEFORE replaying. Otherwise the
    // replayed `RUN_STARTED` (which carries the PROVIDER run id, not the
    // client/durability-log run id the pointer is keyed by) trips the
    // `!this.lastResume` guard in `updateRunLifecycle` and rewrites the
    // persisted pointer with the provider id — so a SECOND reload would
    // `joinRun` an id the log isn't keyed by and never re-attach.
    this.lastResume = { threadId: this.threadId, runId }
    this.streamContinuationGeneration = this.continuationGeneration
    this.setIsLoading(true)
    this.setStatus('streaming')
    void (async () => {
      let rebuilt = false
      let attached = false
      let refused = false
      let sawInterrupt = false
      let sawRunError = false
      let streamCompletedNaturally = false
      const connectTimer = setTimeout(() => {
        if (!attached) controller.abort()
      }, REJOIN_CONNECT_DEADLINE_MS)
      // The replay starts the run over. Stream state from an earlier pass
      // over it would send chunks to rows that hydration or the drop removed.
      this.processor.prepareAssistantMessage()
      // Captured before the replay: chunks before the first rebuild trigger
      // (reasoning start with metadata) can already append the replay's own
      // assistant message, which must survive the drop.
      const hydrated = this.processor.getMessages().at(-1)
      const hydratedAssistantId =
        hydrated?.role === 'assistant' ? hydrated.id : undefined
      try {
        for await (const chunk of joinRun(
          runId,
          controller.signal,
          this.runConfig(this.clientToolsRef.current),
        )) {
          if (controller.signal.aborted) break
          if (!attached) {
            attached = true
            clearTimeout(connectTimer)
          }
          if (!rebuilt && rebuildsAssistantMessage(chunk)) {
            rebuilt = true
            if (hydratedAssistantId !== undefined) {
              this.dropHydratedAssistant(hydratedAssistantId, runId, chunk)
            }
          }
          if (chunk.type === 'RUN_ERROR') {
            sawRunError = true
          } else if (chunk.type === 'RUN_FINISHED') {
            if (chunk.outcome?.type === 'interrupt') {
              sawInterrupt = true
            }
          }
          this.processIncomingChunk(chunk)
        }
        streamCompletedNaturally = !controller.signal.aborted
        // Same contract as `streamResponse`: client tools may finish (and
        // queue a resume) while `isLoading` is still true. Wait for them
        // before teardown so `drainPostStreamActions` below sees the queue.
        if (this.pendingToolExecutions.size > 0) {
          await Promise.all(this.pendingToolExecutions.values())
        }
      } catch (error) {
        // Pre-attach failures (unknown/evicted run, connect deadline abort)
        // stay soft: keep the restored transcript. Post-attach transport/parser
        // failures are real stream errors and must surface so the UI is not
        // left truncated and silent.
        const isAbort =
          error instanceof Error &&
          (error.name === 'AbortError' || error.name === 'TimeoutError')
        if (!attached && !isAbort) refused = true
        if (attached && !isAbort) {
          this.reportStreamError(
            error instanceof Error ? error : new Error(String(error)),
          )
        }
      } finally {
        clearTimeout(connectTimer)
        if (this.tailing && !this.disposed) {
          const shouldRestoreFallback =
            fallbackInterrupts !== undefined &&
            fallbackInterrupts.pending.length > 0 &&
            (refused || sawRunError)
          if (shouldRestoreFallback) {
            this.rejoinRunId = null
            this.applyResumeSnapshot({
              resumeState: {
                threadId: this.threadId,
                runId: fallbackInterrupts.runId,
              },
              pendingInterrupts: fallbackInterrupts.pending,
            })
          } else if (!attached && refused) {
            this.lastResume = null
            this.rejoinRunId = null
            this.persistor?.persistResumeSnapshot(null)
          } else if (streamCompletedNaturally && !sawInterrupt) {
            if (this.rejoinRunId === runId) {
              this.rejoinRunId = null
            }
            if (this.lastResume?.runId === runId) {
              this.lastResume = null
              this.persistor?.persistResumeSnapshot(null)
            }
          }
        }
        if (this.abortController === controller) {
          this.abortController = null
          this.textPacer?.endReplay()
          this.setCurrentRunId(null)
          this.setIsLoading(false)
          if (this.status === 'streaming') this.setStatus('ready')
        }
        // stop() nulls abortController, so the identity check above can skip.
        // Still settle queued approval rollbacks without starting another run.
        await this.drainPostStreamActions()
        // Sends made while the seed or rejoin looked live were queued behind it.
        if (this.status === 'ready') await this.drainQueue()
      }
    })()
  }

  /**
   * Drop the hydrated, still-in-flight assistant turn so a resume replay can
   * rebuild it cleanly. `id` is the trailing assistant message from before the
   * replay (the shape a reload-mid-stream leaves); a thread whose last turn was
   * a user message (run never produced, or already settled) has none to drop.
   * Preserves a settled earlier turn (such as an interrupted turn with tool
   * calls when joining a continuation run).
   */
  private dropHydratedAssistant(
    id: string,
    joinedRunId: string,
    chunk: StreamChunk,
  ): void {
    const messages = this.processor.getMessages()
    const hydrated = messages.find((message) => message.id === id)
    if (
      hydrated &&
      !shouldPreserveTrailingAssistant(hydrated, joinedRunId, chunk)
    ) {
      this.textPacer?.expectReplay(
        hydrated,
        chunk.type === 'TEXT_MESSAGE_START' ||
          chunk.type === 'TEXT_MESSAGE_CONTENT' ||
          chunk.type === 'TEXT_MESSAGE_CHUNK'
          ? chunk.messageId
          : undefined,
      )
      this.processor.setMessages(
        messages.filter((message) => message !== hydrated),
      )
    }
  }

  private processIncomingChunk(chunk: StreamChunk): void {
    chunk = restoreInboundChunk(chunk)
    if (
      chunk.type === 'RUN_ERROR' &&
      this.isActiveInterruptSubmissionFailure(chunk)
    ) {
      const interruptErrors = tanstackMetadata(chunk)?.interruptErrors
      this.interruptSubmissionFailure = {
        errors: Array.isArray(interruptErrors) ? interruptErrors : [],
      }
    }
    if (this.connectionStatus === 'connecting') {
      this.setConnectionStatus('connected')
    }
    const shouldIgnore = this.clearedStreamTracker.shouldIgnoreChunk(chunk)
    if (shouldIgnore) {
      if (chunk.type === 'RUN_FINISHED' || chunk.type === 'RUN_ERROR') {
        if (getChunkRunId(chunk)) {
          this.updateRunLifecycle(chunk, { resolveProcessing: false })
        } else {
          this.drainIgnoredRunlessChunk(chunk)
        }
        this.retireIgnoredClearedTerminalChunk(chunk)
        this.resolveJoinedRun(chunk)
      }
      return
    }
    this.callbacksRef.current.onChunk(chunk)
    this.devtoolsBridge.observeChunk(chunk)
    const attributedId = readSubagentRunId(chunk)
    // A resumed child starts again under the same id, so its start lifts the stop.
    if (attributedId && chunk.type === EventType.SUBAGENT_STARTED) {
      this.stoppedSubagentIds.delete(attributedId)
    }
    if (attributedId && this.stoppedSubagentIds.has(attributedId)) {
      this.updateRunLifecycle(chunk)
      this.resolveJoinedRun(chunk)
      return
    }
    this.handingOverPendingToolCalls =
      chunk.type === 'RUN_FINISHED' && chunk.outcome?.type !== 'interrupt'
    const supersededInterruptReplay =
      chunk.type === 'RUN_FINISHED' &&
      chunk.outcome?.type === 'interrupt' &&
      Boolean(
        (this.currentRunId ?? getChunkRunId(chunk) ?? this.activeResumeRunId) &&
        this.supersededInterruptRunIds.has(
          this.currentRunId ??
            getChunkRunId(chunk) ??
            this.activeResumeRunId ??
            '',
        ),
      )
    const processorChunk = supersededInterruptReplay
      ? { ...chunk, outcome: undefined }
      : chunk
    this.processingNonSubagentDelta =
      this.subagentHandles.size === 0 &&
      (chunk.type === 'TEXT_MESSAGE_CONTENT' ||
        chunk.type === 'TEXT_MESSAGE_CHUNK' ||
        chunk.type === 'REASONING_MESSAGE_CONTENT' ||
        chunk.type === 'TOOL_CALL_ARGS')
    this.processingTextEvent =
      chunk.type === 'TEXT_MESSAGE_CONTENT' ||
      chunk.type === 'TEXT_MESSAGE_CHUNK'
    try {
      this.processor.processChunk(processorChunk)
      // A subagent has its own messages, and their text is not paced.
      if (!attributedId) this.textPacer?.afterChunk(chunk)
    } finally {
      this.processingNonSubagentDelta = false
      this.processingTextEvent = false
      this.handingOverPendingToolCalls = false
    }
    this.updateRunLifecycle(chunk)
    this.observeInterruptState(chunk)
    this.raiseLocalApprovals()
    this.resolveJoinedRun(chunk)
    if (chunk.type === 'RUN_FINISHED' || chunk.type === 'RUN_ERROR') {
      this.persistor?.flush()
    }
  }

  /**
   * Show the handed-over calls that need approval as tool-approval
   * interrupts. Runs after observeInterruptState(), which clears the
   * interrupts on the RUN_FINISHED that handed the calls over.
   */
  private raiseLocalApprovals(): void {
    if (this.pendingLocalApprovals.length === 0) return
    const runId = this.generateUniqueId('local-approval')
    const calls = new Map(
      this.pendingLocalApprovals.map((call) => [
        `local_approval_${call.toolCallId}`,
        call,
      ]),
    )
    this.pendingLocalApprovals = []
    this.localApprovals = { runId, calls }
    this.interruptManager.hydrate({
      threadId: this.threadId,
      interruptedRunId: runId,
      generation: 0,
      interrupts: Array.from(calls, ([id, call]) =>
        localApprovalInterrupt(id, runId, call),
      ),
    })
  }

  /** Run an approved local call, or add a denied result. */
  private answerLocalApproval(call: LocalApproval, payload: unknown): void {
    // The interrupt manager checked the payload: { approved, editedArgs?,
    // payload? }.
    const read = (key: string): unknown =>
      typeof payload === 'object' && payload !== null
        ? Reflect.get(payload, key)
        : undefined
    if (readApprovalApproved(payload) === true) {
      this.runClientTool(
        { ...call, input: read('editedArgs') ?? call.input },
        call.tool,
      )
      return
    }
    // The same result chat() sends for a denied call.
    void this.addToolResultForClientTool(
      {
        toolCallId: call.toolCallId,
        tool: call.toolName,
        output: read('payload') ?? { error: 'User declined tool execution' },
        state: 'output-error',
        errorText: 'User declined tool execution',
        outcome: 'denied',
      },
      call.tool,
      this.continuationGeneration,
    )
  }

  private isActiveInterruptSubmissionFailure(
    chunk: Extract<StreamChunk, { type: 'RUN_ERROR' }>,
  ): boolean {
    const submission = this.activeInterruptSubmission
    const errors = tanstackMetadata(chunk)?.interruptErrors
    if (!submission || !Array.isArray(errors) || errors.length === 0) {
      return false
    }
    if (
      typeof chunk.threadId === 'string' &&
      chunk.threadId !== submission.threadId
    ) {
      return false
    }
    return errors.every((error) => {
      if (
        error == null ||
        typeof error !== 'object' ||
        typeof error.threadId !== 'string' ||
        typeof error.interruptedRunId !== 'string' ||
        typeof error.generation !== 'number'
      ) {
        return false
      }
      return (
        error.threadId === submission.threadId &&
        error.interruptedRunId === submission.interruptedRunId &&
        error.generation === submission.generation
      )
    })
  }

  private resolveJoinedRun(chunk: StreamChunk): void {
    if (chunk.type !== 'RUN_FINISHED' && chunk.type !== 'RUN_ERROR') return
    const runId = getChunkRunId(chunk)
    if (runId === undefined) return
    const resolve = this.joinedRunWaiters.get(runId)
    if (resolve === undefined) return
    this.joinedRunWaiters.delete(runId)
    resolve()
  }

  /**
   * Ensure subscription loop is running, starting it if needed.
   */
  private ensureSubscription(): void {
    if (!this.isSubscribed) {
      this.subscribe()
      return
    }
    if (
      !this.subscriptionAbortController ||
      this.subscriptionAbortController.signal.aborted
    ) {
      this.subscribe({ restart: true })
    }
  }

  /**
   * Create a promise that resolves when onStreamEnd fires.
   * Used by streamResponse to await processing completion.
   */
  private waitForProcessing(): Promise<void> {
    // Resolve any stale promise (e.g., from a previous aborted request)
    this.resolveProcessing()
    return new Promise<void>((resolve) => {
      this.processingResolve = resolve
    })
  }

  /**
   * Send a message and stream the response.
   * Supports both simple string content and multimodal content (images, audio, video, documents).
   *
   * @param content - The message content. Can be:
   *   - A simple string for text-only messages
   *   - A MultimodalContent object with content array and optional custom ID
   * @param body - Optional body parameters to merge into this request's
   *               forwardedProps, over the forwardedProps option. Uses
   *               shallow merge with per-message body taking priority.
   * @param sendOptions - Per-call overrides. `{ whenBusy }` overrides the
   *                      queue policy for this one send. `{ body }`
   *                      shallow-merges with `body` and with the chat-level
   *                      `forwardedProps`. `sendOptions.body` wins
   *                      on key collisions. Framework hooks forward this
   *                      object as their second argument.
   *
   * @example
   * ```ts
   * // Simple text message
   * await client.sendMessage('Hello!')
   *
   * // Text message with custom body params
   * await client.sendMessage('Hello!', { temperature: 0.7 })
   *
   * // Per-call whenBusy override
   * await client.sendMessage('Urgent', undefined, { whenBusy: 'interrupt' })
   *
   * // Per-call body via options. Same effect as the positional arg.
   * // This is the shape the framework hooks (`useChat`, `injectChat`) forward.
   * await client.sendMessage('Hello!', undefined, { body: { temperature: 0.7 } })
   *
   * // Multimodal message with image
   * await client.sendMessage({
   *   content: [
   *     { type: 'text', content: 'What is in this image?' },
   *     { type: 'image', source: { type: 'url', value: 'https://example.com/photo.jpg' } }
   *   ]
   * })
   *
   * // Multimodal message with custom ID and body params
   * await client.sendMessage(
   *   {
   *     content: [
   *       { type: 'text', content: 'Describe this audio' },
   *       { type: 'audio', source: { type: 'data', value: 'base64...' } }
   *     ],
   *     id: 'custom-message-id'
   *   },
   *   { model: 'gpt-5.5' }
   * )
   * ```
   */
  async sendMessage(
    content: string | MultimodalContent,
    body?: Record<string, any>,
    sendOptions?: SendMessageOptions,
  ): Promise<void> {
    if (this.disposed) return
    this.mountDevtools()
    const emptyMessage = typeof content === 'string' && !content.trim()
    if (emptyMessage) {
      return
    }
    if (this.hasPendingInterrupts()) {
      throw new Error(
        'ChatClient: cannot send normal input while pending interrupts exist. Resolve the interrupts first.',
      )
    }

    const resolvedBody = { ...body, ...sendOptions?.body }

    if (this.isSendBusy()) {
      const { action, id } = this.decideWhenBusy(content, sendOptions)
      if (action === 'drop') {
        return
      }
      if (action === 'queue') {
        this.enqueueMessage(content, resolvedBody, id)
        return
      }
      // 'interrupt': abort the current stream, then send now.
      // Unlike stop(), does not flush already-queued messages — they drain
      // after this interrupting send settles successfully.
      // Claim sendInFlight *before* cancelling so a concurrent send cannot
      // slip in between cancel and the deliver below.
      this.stopMessageQueueDrain = true
      this.sendInFlight = true
      try {
        this.afterCancel({ setReadyStatus: true }, () => {
          this.resetSessionGenerating()
        })
        await this.deliverMessage(content, resolvedBody)
      } finally {
        this.sendInFlight = false
      }
      return
    }

    this.sendInFlight = true
    try {
      await this.deliverMessage(content, resolvedBody)
    } finally {
      this.sendInFlight = false
    }
  }

  /** True while client-owned resumable interrupts still own continuation. */
  private hasPendingInterrupts(): boolean {
    return this.interruptManager.hasResumableInterrupts()
  }

  /** True while a stream is active, a send is claiming the client, or the queue is draining. */
  private isSendBusy(): boolean {
    return this.isLoading || this.sendInFlight || this.messageQueueDraining
  }

  private resolveBusyReason(): QueueBusyReason {
    if (this.isLoading) return 'streaming'
    if (this.messageQueueDraining) return 'draining'
    return 'sendInFlight'
  }

  /**
   * Append a user message and run the stream. Used by both direct sends and
   * queue drains — callers are responsible for busy/queue policy.
   *
   * Claims delivery synchronously before appending so concurrent callers
   * cannot both add a user message when only one stream can run.
   */
  private async deliverMessage(
    content: string | MultimodalContent,
    body?: Record<string, any>,
  ): Promise<boolean> {
    if (this.isLoading || this.deliverClaim) {
      return false
    }
    this.deliverClaim = true
    this.persistor?.setStreaming(true)
    try {
      const normalizedContent = this.normalizeMessageInput(content)
      this.pendingMessageBody = body
      const userMessage = this.processor.addUserMessage(
        normalizedContent.content,
        normalizedContent.id,
        normalizedContent.metadata,
      )
      this.events.messageSent(userMessage.id, normalizedContent.content)
      return await this.streamResponse()
    } finally {
      this.deliverClaim = false
      if (!this.isLoading) {
        this.persistor?.setStreaming(false)
      }
    }
  }

  /**
   * Resolve the effective action for a send that arrives while busy.
   * The returned `id` is the id that will be stored if the action is `queue`.
   */
  private decideWhenBusy(
    content: string | MultimodalContent,
    sendOptions?: SendMessageOptions,
  ): { action: WhenBusy; id: string } {
    const id = this.generateUniqueId('queued')
    if (sendOptions?.whenBusy) {
      return { action: sendOptions.whenBusy, id }
    }
    const { strategy, whenBusy } = this.queueConfig
    if (strategy) {
      const { action } = strategy({
        pending: {
          id,
          content,
          createdAt: Date.now(),
        },
        busyReason: this.resolveBusyReason(),
        queued: this.getQueue(),
      })
      return { action, id }
    }
    return { action: whenBusy, id }
  }

  private enqueueMessage(
    content: string | MultimodalContent,
    body?: Record<string, any>,
    id?: string,
  ): void {
    const { maxSize, onOverflow } = this.queueConfig
    if (maxSize !== undefined && this.messageQueue.length >= maxSize) {
      // maxSize 0 is a hard cap (never queue). drop-oldest cannot make room.
      if (onOverflow === 'reject' || maxSize === 0) {
        return
      }
      this.messageQueue.shift() // drop-oldest
    }
    this.messageQueue.push({
      id: id ?? this.generateUniqueId('queued'),
      content,
      createdAt: Date.now(),
      ...(body !== undefined ? { body } : {}),
    })
    this.emitQueueChange()
  }

  /**
   * Normalize the message input to extract content, optional id, and
   * optional metadata. String form has no metadata. Trims string content.
   */
  private normalizeMessageInput(input: string | MultimodalContent): {
    content: string | Array<ContentPart>
    id?: string
    metadata?: Record<string, any>
  } {
    if (typeof input === 'string') {
      return { content: input.trim() }
    }
    return {
      content: input.content,
      id: input.id,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    }
  }

  /**
   * Append a message and stream the response
   */
  async append(message: UIMessage | ModelMessage): Promise<void> {
    if (this.disposed) return
    this.mountDevtools()
    if (this.hasPendingInterrupts()) {
      throw new Error(
        'ChatClient: cannot append normal input while pending interrupts exist. Resolve the interrupts first.',
      )
    }
    // Normalize the message to ensure it has id and createdAt
    const normalizedMessage = normalizeToUIMessage(message, generateMessageId)

    // Skip system messages - they're handled via systemPrompts, not UIMessages
    if (normalizedMessage.role === 'system') {
      return
    }

    // Activity is frontend-only. Keep it in the transcript; do not start a run.
    if (normalizedMessage.role === 'activity') {
      const uiMessage = normalizedMessage as UIMessage
      this.events.messageAppended(uiMessage)
      const messages = this.processor.getMessages()
      this.processor.setMessages([...messages, uiMessage])
      this.devtoolsBridge.emitSnapshot()
      return
    }

    const uiMessage = normalizedMessage as UIMessage

    // Emit message appended event
    this.events.messageAppended(uiMessage)

    // Add to messages
    const messages = this.processor.getMessages()
    this.processor.setMessages([...messages, uiMessage])
    this.devtoolsBridge.emitSnapshot()

    // If stream is in progress, queue the response for after it ends
    if (this.isLoading) {
      this.queuePostStreamAction(async () => {
        await this.streamResponse()
      })
      return
    }

    await this.streamResponse()
  }

  /**
   * Stream a response from the LLM.
   * Returns true if the stream completed successfully, false on abort or error.
   */
  private async streamResponse(): Promise<boolean> {
    if (this.disposed || this.isLoading) return false
    this.cancelledRunId = null

    // Track generation so a superseded stream's cleanup doesn't clobber the new one
    const generation = ++this.streamGeneration
    this.persistor?.setStreaming(true)
    this.streamContinuationGeneration = this.continuationGeneration
    // Native interrupt continuation is a fresh child run. The interrupted run
    // is carried as parentRunId and the complete resolution batch as resume.
    const resumeThreadId = this.pendingResumeThreadId
    const resumeParentRunId = this.pendingResumeParentRunId
    const resumeItems = this.pendingResumeItems
    this.pendingResumeThreadId = null
    this.pendingResumeParentRunId = null
    this.pendingResumeItems = null
    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    this.activeResumeThreadId = resumeThreadId ?? this.threadId
    this.activeResumeRunId = runId

    const prevRunId = this.currentRunId
    const prevIsLoading = this.isLoading
    const prevStatus = this.status
    const prevError = this.error
    const prevIsHydrating = this.isHydrating
    this.hydrationInFlight = undefined
    this.storeHydrating = false
    // Hand off from deliverClaim to isLoading so nested drain can call
    // deliverMessage after this stream settles (while the outer deliver
    // is still on the stack).
    this.deliverClaim = false
    // A listener can dispose the client as soon as we publish the new run.
    // Give teardown the controller before any startup callback can run.
    this.abortController = new AbortController()
    const signal = this.abortController.signal
    patchAtom(this.snapshotAtom, {
      runId,
      isLoading: true,
      status: 'submitted',
      error: undefined,
      isHydrating: false,
    })
    if (prevRunId !== runId) {
      this.callbacksRef.current.onRunIdChange(runId)
    }
    if (!prevIsLoading) {
      this.callbacksRef.current.onLoadingChange(true)
      this.events.loadingChanged(true)
    }
    if (prevIsHydrating) {
      this.callbacksRef.current.onHydratingChange(false)
    }
    if (prevStatus !== 'submitted') {
      this.callbacksRef.current.onStatusChange('submitted')
      this.devtoolsBridge.emitSnapshot()
    }
    if (prevError !== undefined) {
      this.callbacksRef.current.onErrorChange(undefined)
      this.events.errorChanged(null)
    }
    this.errorReportedGeneration = null
    // Reset pending tool executions for the new stream
    this.pendingToolExecutions.clear()
    this.interruptToolControllers.clear()
    let streamCompletedSuccessfully = false
    let activeDevtoolsRunId: string | null = null
    let runTerminalEventEmitted = false

    try {
      if (signal.aborted) return false
      // Get UIMessages with parts (preserves approval state and client tool results).
      // Activity is frontend-only — never send it as model input.
      const messages = this.messagesForSend(this.processor.getMessages())
      const runtimeContext = this.context

      // Call onResponse callback (only await when it returns a thenable)
      const onResponseResult = this.callbacksRef.current.onResponse()
      if (
        onResponseResult &&
        typeof (onResponseResult as PromiseLike<unknown>).then === 'function'
      ) {
        await onResponseResult
      }

      // If the stream was cancelled during the onResponse await (e.g. stop()
      // from a callback or unmount, or reload() superseding this stream),
      // bail out before allocating waitForProcessing() — otherwise the
      // resolveProcessing() that ran during cancellation is a no-op and the
      // await processingComplete below would deadlock.
      if (signal.aborted) {
        return false
      }

      // Merge sources for the wire `forwardedProps` field (later spreads win):
      //   1. The `forwardedProps` option.
      //   2. Per-call body (`pendingMessageBody`: positional + sendOptions.body).
      // The AG-UI standard `threadId` is sent at the wire's top level for
      // run/conversation correlation, so we no longer auto-emit a separate
      // `conversationId` here — `chat({ threadId })` server-side covers the
      // same role for devtools/observability.
      const mergedBody = {
        ...this.forwardedPropsOption,
        ...this.pendingMessageBody,
      }

      // Clear the pending message body after use
      this.pendingMessageBody = undefined

      // Generate stream ID — assistant message will be created by stream events
      this.currentStreamId = this.generateUniqueId('stream')
      this.devtoolsBridge.setCurrentStreamId(this.currentStreamId)
      this.currentMessageId = null
      this.activeContext = runtimeContext

      // Reset processor stream state for new response — prevents stale
      // messageStates entries (from a previous stream) from blocking
      // creation of a new assistant message (e.g. after reload).
      this.processor.prepareAssistantMessage()

      // Ensure subscription loop is running
      this.ensureSubscription()

      // Set up promise that resolves when onStreamEnd fires
      const processingComplete = this.waitForProcessing()

      // Build per-send run context for AG-UI compliance
      // Note: mergedBody already contains the merged this.body + pendingMessageBody
      // (pendingMessageBody was cleared above, so we use mergedBody as forwardedProps)
      // Convert each client tool's `inputSchema` (a Standard Schema:
      // Zod, ArkType, Valibot, etc.) to JSON Schema for the wire. Foreign
      // AG-UI servers consuming `RunAgentInput.tools[].parameters` expect
      // JSON Schema; sending a Standard Schema instance directly would
      // serialize to an unusable shape.
      let byokHeaders: Record<string, string> | undefined
      if (this.byok) {
        const provider = resolveByokProviderId(
          this.byokProvider,
          mergedBody.provider,
          byokFallbackProviderId(this.byok),
        )
        byokHeaders = await prepareResolvedByokHeaders(this.byok, provider)
      }

      // Snapshot after onResponse and BYOK. Both can await, and updateOptions
      // can replace tools during that wait. The wire list and the execution
      // map have to be the same set.
      const clientTools = new Map(this.clientToolsRef.current)
      this.activeClientTools = clientTools
      const runContext = {
        threadId: resumeThreadId ?? this.threadId,
        runId,
        ...(resumeParentRunId !== null
          ? { parentRunId: resumeParentRunId }
          : {}),
        clientTools: this.getWireClientTools(),
        forwardedProps: { ...mergedBody },
        ...(resumeItems ? { resume: resumeItems } : {}),
        ...(byokHeaders ? { headers: byokHeaders } : {}),
        config: this.runConfig(clientTools),
      }
      this.devtoolsBridge.beginRun(runContext.runId, runContext.threadId)
      activeDevtoolsRunId = runContext.runId
      this.devtoolsBridge.emitRunLifecycle(
        'run:created',
        runContext.runId,
        'created',
      )
      this.devtoolsBridge.emitRunLifecycle(
        'run:started',
        runContext.runId,
        'started',
      )
      this.devtoolsBridge.emitSnapshot()

      // Send through normalized connection (pushes chunks to subscription queue)
      if (this.streamReachedSend.size > 16) {
        const cutoff = generation - 16
        for (const gen of this.streamReachedSend) {
          if (gen < cutoff) this.streamReachedSend.delete(gen)
        }
      }
      if (signal.aborted) return false
      // Keep the pending interrupt across disposal during startup. Once we
      // send, a reload must join the child even before RUN_STARTED arrives.
      if (this.persistor && this.connection.joinRun && resumeItems?.length) {
        this.persistResumeSnapshot(
          { threadId: runContext.threadId, runId },
          { includeInterrupts: false },
        )
        if (signal.aborted) return false
      }
      this.streamReachedSend.add(generation)
      await this.connection.send(messages, mergedBody, signal, runContext)

      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- mutated asynchronously during await
      if (generation !== this.streamGeneration || signal.aborted) {
        return false
      }

      // connect() send() already waited until the subscribe queue was idle.
      // Kick the processing wait so a stream that ends on tool_calls (no
      // interrupt / stop) cannot hang. Subscribe/send sockets still wait for
      // a request-ending terminal below.
      if (this.connectionDrainsOnSend) {
        this.resolveProcessing()
      }

      // Wait for subscription loop to finish processing all chunks
      await processingComplete

      // If this stream was superseded (e.g. by reload()), bail out —
      // the new stream owns the processor and processingResolve now.
      if (generation !== this.streamGeneration) {
        return false
      }

      // A RUN_ERROR from the stream transitions status to error.
      // Do not treat this stream as a successful completion.
      if (this.status === 'error') {
        if (activeDevtoolsRunId) {
          this.devtoolsBridge.emitRunLifecycle(
            'run:errored',
            activeDevtoolsRunId,
            'errored',
            this.error ? { error: this.error.message } : {},
          )
          runTerminalEventEmitted = true
        }
        return false
      }

      // Wait for pending client tool executions
      if (this.pendingToolExecutions.size > 0) {
        await untilAborted(
          Promise.all(this.pendingToolExecutions.values()),
          signal,
        )
      }

      // Finalize (idempotent — may already be done by RUN_FINISHED handler).
      // It can hand over the calls of a run that ended with 'tool_calls', so
      // the approval check in onToolCall applies here too.
      this.handingOverPendingToolCalls = true
      try {
        this.processor.finalizeStream()
      } finally {
        this.handingOverPendingToolCalls = false
      }
      this.raiseLocalApprovals()
      // Wait for the tools that finalizeStream() started, as above.
      if (this.pendingToolExecutions.size > 0) {
        await untilAborted(
          Promise.all(this.pendingToolExecutions.values()),
          signal,
        )
      }
      streamCompletedSuccessfully = true
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      if (error.name === 'AbortError') {
        if (activeDevtoolsRunId) {
          this.devtoolsBridge.emitRunLifecycle(
            'run:cancelled',
            activeDevtoolsRunId,
            'cancelled',
          )
          runTerminalEventEmitted = true
        }
        // The abort came from the user's own `options.signal`, not from
        // stop(). End the same way stop() does.
        if (!signal.aborted && generation === this.streamGeneration) {
          this.stop()
        }
        return false
      }
      if (error instanceof ByokMissingError) {
        this.byok?.request(error.provider, 'missing')
      }
      if (error instanceof ByokBlockedError && error.reason === 'locked') {
        this.byok?.request(error.provider, 'locked')
      }
      if (generation === this.streamGeneration) {
        this.reportStreamError(error)
        if (activeDevtoolsRunId) {
          this.devtoolsBridge.emitRunLifecycle(
            'run:errored',
            activeDevtoolsRunId,
            'errored',
            { error: error.message },
          )
          runTerminalEventEmitted = true
        }
      }
      if (
        generation === this.streamGeneration &&
        (error instanceof ByokMissingError ||
          error instanceof ByokBlockedError ||
          error instanceof ByokUnresolvedProviderError)
      ) {
        throw error
      }
    } finally {
      // Only clean up if this is still the active stream.
      // A superseded stream (e.g. reload() started a new one) must not
      // clobber the new stream's abortController or isLoading state.
      if (generation === this.streamGeneration) {
        this.persistor?.setStreaming(false)
        this.currentStreamId = null
        this.devtoolsBridge.setCurrentStreamId(null)
        this.currentMessageId = null
        this.setCurrentRunId(null)
        this.activeClientTools = null
        this.activeContext = undefined
        this.abortController = null
        this.setIsLoading(false)
        this.pendingMessageBody = undefined // Ensure it's cleared even on error

        if (activeDevtoolsRunId && !runTerminalEventEmitted) {
          if (streamCompletedSuccessfully) {
            this.devtoolsBridge.emitRunLifecycle(
              'run:completed',
              activeDevtoolsRunId,
              'completed',
            )
          } else if (signal.aborted) {
            this.devtoolsBridge.emitRunLifecycle(
              'run:cancelled',
              activeDevtoolsRunId,
              'cancelled',
            )
          }
        }

        // Drain any actions that were queued while the stream was in progress
        await this.drainPostStreamActions()

        if (streamCompletedSuccessfully) {
          this.rememberProcessorMessageIds()
          if (this.status !== 'ready') {
            // Terminal run, but onStreamEnd never fired: the processor had
            // no assistant message to emit it for (e.g. a bare
            // RUN_FINISHED{stop}, #421). The normal path already set
            // 'ready', so this is a no-op.
            this.setStatus('ready')
          }
          // Auto-send queued messages once the run fully settles. Skip if a
          // drain loop is already walking the queue (avoids nested re-entry).
          if (!this.messageQueueDraining) {
            await this.drainQueue()
          } else if (
            this.stopMessageQueueDrain &&
            this.messageQueue.length > 0
          ) {
            this.resumeQueueDrainAfterInterrupt = true
          }
        } else {
          // Error/abort settle for the active generation: don't strand or
          // later mis-order queued messages. A failed turn flushes the queue
          // (consistent with stop()); it must NOT auto-drain into a likely
          // broken endpoint.
          this.flushQueue()
        }
      }
    }

    return streamCompletedSuccessfully
  }

  /**
   * Start the client subscription loop.
   * This controls the connection lifecycle independently from request lifecycle.
   */
  subscribe(options?: { restart?: boolean }): void {
    const restart = options?.restart === true
    if (this.isSubscribed && !restart) {
      return
    }

    if (this.isSubscribed && restart) {
      this.abortSubscriptionLoop()
    }

    this.setIsSubscribed(true)
    this.setConnectionStatus('connecting')
    this.startSubscription()
  }

  /**
   * Unsubscribe and fully tear down live behavior.
   * This aborts an in-flight request and the subscription loop.
   */
  unsubscribe(): void {
    this.afterCancel(
      {
        setReadyStatus: true,
        abortSubscription: true,
      },
      () => {
        this.discardPendingSends()
        this.resetSessionGenerating()
        this.setIsSubscribed(false)
        this.setConnectionStatus('disconnected')
      },
    )
  }

  /**
   * Reload the last assistant message
   */
  async reload(): Promise<void> {
    if (this.disposed) return
    const messages = this.processor.getMessages()
    if (messages.length === 0) return

    // Find the last user message
    const lastUserMessageIndex = messages.findLastIndex(
      (m) => m.role === 'user',
    )

    if (lastUserMessageIndex === -1) return

    // Cancel any active stream before reloading
    if (this.isLoading) {
      this.cancelInFlightStream()
    }
    this.continuationGeneration++
    this.clientToolAbortController.abort()
    this.clientToolAbortController = new AbortController()
    // Discard pending follow-ups so "regenerate last answer" does not also
    // auto-send messages that were typed during the previous stream.
    this.discardPendingSends()
    this.rejoinRunId = null
    this.localApprovals = null
    this.pendingLocalApprovals = []
    this.hydratedClientToolCallIds.clear()
    this.pendingResumeThreadId = null
    this.pendingResumeParentRunId = null
    this.pendingResumeItems = null
    this.activeInterruptSubmission = undefined
    if (
      this.lastResume !== null ||
      this.interruptManager.getDescriptors().length > 0
    ) {
      this.lastResume = null
      this.persistor?.persistResumeSnapshot(null)
      this.interruptManager.reset()
    }

    this.events.reloaded(lastUserMessageIndex)

    // Chunks the superseded run already queued must not restore the answer
    // being removed, the same way `clear()` suppresses late chunks. Suppress by
    // run id, not by message id: a replacement run may reuse the removed id.
    // After `stop()`, the stopped run id is only in `cancelledRunId`.
    this.clearedStreamTracker.snapshotClear({
      messages: [],
      activeRunIds: this.activeRunIds,
      currentRunId: this.currentRunId ?? this.cancelledRunId,
    })

    // Publish the tail before deleting it. A throwing listener still deletes it.
    try {
      this.reportStreamingAnswers()
    } finally {
      this.processor.removeMessagesAfter(lastUserMessageIndex)
      this.devtoolsBridge.emitSnapshot()
    }

    // Resend
    await this.streamResponse()
  }

  /**
   * Stop the current stream
   */
  stop(): void {
    // Invalidate deferred work from the stopped continuation.
    // This aborts the local request. A durable server run keeps going.
    this.continuationGeneration++
    const hadLocalStream = this.abortController !== null
    // `isLoading` without a stream is a seeded run that `attach()` has not
    // joined yet. It is still the run the user stops.
    const stoppedRunId =
      hadLocalStream || this.isLoading ? this.currentRunId : null
    if (stoppedRunId) {
      this.cancelledRunId = stoppedRunId
      // Opt-in server cancel (`cancelUrl`). Best effort: the local stop is done.
      const run = { runId: stoppedRunId, threadId: this.threadId }
      void (async () => this.connection.cancelRun?.(run))().catch(() => {})
    }
    this.setCurrentRunId(null)
    this.afterCancel({ setReadyStatus: true }, () => {
      this.clientToolAbortController.abort()
      this.clientToolAbortController = new AbortController()
      this.discardPendingSends()
      this.lastResume = null
      // RUN_STARTED writes a durable run pointer while lastResume is still
      // null. reset() does not publish when the manager is already empty, so
      // clear the pointer here or a reload rejoins the stopped run.
      this.persistResumeSnapshot(null)
      this.rejoinRunId = null
      this.localApprovals = null
      this.pendingLocalApprovals = []
      this.hydratedClientToolCallIds.clear()
      this.pendingResumeThreadId = null
      this.pendingResumeParentRunId = null
      this.pendingResumeItems = null
      this.activeInterruptSubmission = undefined
      this.interruptManager.reset()
      if (hadLocalStream) {
        this.resetSessionGenerating()
      }
      // Settle queued approval rollbacks even when a rejoin never drains.
      void this.drainPostStreamActions()
      this.events.stopped()
      this.persistor?.setStreaming(false)
    })
  }

  /**
   * Clear all messages
   */
  clear(): void {
    // Abort listeners can synchronously update tools and replay pending calls.
    if (this.clearing) return
    this.clearing = true
    try {
      this.clearConversation()
    } finally {
      this.clearing = false
    }
  }

  private clearConversation(): void {
    // Invalidate deferred continuations queued before this clear.
    this.continuationGeneration++
    this.clearGeneration++
    this.clientToolAbortController.abort()
    this.clientToolAbortController = new AbortController()
    const hadLocalStream = this.abortController !== null
    this.clearedStreamTracker.snapshotClear({
      messages: this.processor.getMessages(),
      activeRunIds: this.activeRunIds,
      currentRunId: this.currentRunId,
    })
    // Always cancel in-flight work so clear works without message persistence.
    if (this.isLoading || hadLocalStream) {
      this.cancelInFlightStream({ setReadyStatus: true })
      this.resetSessionGenerating({ preserveClearedStreamTracking: true })
    } else if (this.activeRunIds.size > 0) {
      this.resetSessionGenerating({ preserveClearedStreamTracking: true })
    }
    // Publish the tail first. A throwing listener still clears the chat.
    try {
      this.reportStreamingAnswers()
    } finally {
      this.finishClear()
    }
  }

  /** Drop the transcript after a clear. Runs even if publishing the tail throws. */
  private finishClear(): void {
    // Suppress persisting the empty snapshot that clearMessages emits, then
    // remove the stored conversation outright.
    this.persistor?.beginClear()
    this.processor.clearMessages()
    this.resetHistoryPaging()
    this.supersedeHydration()
    this.discardPendingSends()
    this.persistor?.remove()
    this.stoppedSubagentIds.clear()
    this.pendingToolExecutions.clear()
    this.runParents.clear()
    this.supersededInterruptRunIds.clear()
    this.streamReachedSend.clear()
    this.lastResume = null
    this.rejoinRunId = null
    this.localApprovals = null
    this.pendingLocalApprovals = []
    this.hydratedClientToolCallIds.clear()
    this.activeInterruptSubmission = undefined
    this.interruptManager.reset()
    this.pendingResumeThreadId = null
    this.pendingResumeParentRunId = null
    this.pendingResumeItems = null
    this.setError(undefined)
    this.events.messagesCleared()
  }

  /**
   * Add the result of a client-side tool execution
   */
  async addToolResult(result: ClientToolResult): Promise<void> {
    // A late result must not mutate state or resolve an interrupt into a
    // continuation on a disposed client.
    if (this.disposed) return
    const clientTool = this.clientToolsRef.current.get(result.tool)
    const generation = this.interruptManager.hasClientToolInterrupt(
      result.toolCallId,
    )
      ? this.continuationGeneration
      : this.streamContinuationGeneration
    await this.addToolResultForClientTool(result, clientTool, generation)
  }

  /**
   * Answer a sandbox approval. A harness adapter (Claude Code, OpenCode, ACP)
   * stops an action that needs a decision. It sends a `sandbox.approval`
   * activity row with the status `pending`.
   *
   * This sets the status of the row to `granted` or `denied` and starts a new
   * run. The request of the new run carries the row, so the adapter does or
   * skips the action. If a run is in progress, the new run starts after it
   * ends. If an interrupt waits for an answer, no new run starts. The
   * decision stays on the row.
   *
   * It does nothing if no row has this `approvalId`, or if the row already
   * has a decision.
   *
   * @param approvalId - The `content.approvalId` of the row.
   * @param granted - `true` allows the action. `false` denies it.
   *
   * @example
   * ```ts
   * // The user clicks "Allow" on a pending `sandbox.approval` row.
   * if (part.type === 'activity' && part.activityType === 'sandbox.approval') {
   *   await client.respondToSandboxApproval(part.content.approvalId, true)
   * }
   * ```
   */
  async respondToSandboxApproval(approvalId: string, granted: boolean) {
    const messages = this.processor.getMessages()
    const row = messages.find((message) =>
      message.parts.some(
        (part) =>
          sandboxApprovalActivity.is(part) &&
          part.content.approvalId === approvalId &&
          part.content.status === 'pending',
      ),
    )
    if (!row) return
    const status = granted ? 'granted' : 'denied'
    const decided = {
      ...row,
      parts: row.parts.map((part) =>
        sandboxApprovalActivity.is(part)
          ? { ...part, content: { ...part.content, status } }
          : part,
      ),
    }
    this.processor.setMessages(
      messages.map((message) => (message === row ? decided : message)),
    )

    const restorePending = () => {
      this.processor.setMessages(
        this.processor
          .getMessages()
          .map((message) => (message.id === row.id ? row : message)),
      )
    }

    // The same rules as for a client tool result: a run in progress ends
    // first, and a pending interrupt owns the next send.
    // Restore pending when this request never reached connection.send, so
    // the same call can retry. streamResponse reports most errors and returns
    // false, so check both paths. After the send, the server may already have
    // the decision, so the row stays decided.
    const continueRun = async () => {
      if (this.hasPendingInterrupts()) return
      const expectedGeneration = this.streamGeneration + 1
      const restoreUnsent = () => {
        if (!this.streamReachedSend.has(expectedGeneration)) restorePending()
      }
      try {
        if (!(await this.streamResponse())) restoreUnsent()
      } catch (error) {
        restoreUnsent()
        throw error
      }
    }
    if (this.isLoading) {
      this.queuePostStreamAction(async () => {
        try {
          await continueRun()
        } catch {
          // streamResponse already reported it. A rethrow here would reject
          // the previous run and stop the other queued actions.
        }
      }, restorePending)
      return
    }
    await continueRun()
  }

  /** Run a client tool, then add its result and continue the loop. */
  private runClientTool(
    args: { toolCallId: string; toolName: string; input: any },
    clientTool: AnyClientTool,
  ): void {
    const executeFunc = clientTool.execute
    if (!executeFunc || this.clearing) return
    // Hydration and the live stream can both ask for the same call. Run it once.
    if (this.interruptToolControllers.has(args.toolCallId)) return
    const continuationGeneration = this.continuationGeneration
    const clearGeneration = this.clearGeneration
    // Capture the run context at execution-start so a tool whose
    // result lands AFTER the originating run finishes still reports
    // back against the originating run, not whatever run is
    // current when the result emits.
    const runEventContext = this.devtoolsBridge.getCurrentRunEventContext()
    const controller = new AbortController()
    const { signal, dispose } = anySignal(
      controller.signal,
      this.clientToolAbortController.signal,
    )
    const cancelled = () =>
      controller.signal.aborted || clearGeneration !== this.clearGeneration
    this.interruptToolControllers.set(args.toolCallId, controller)
    // Create and track the execution promise
    const executionPromise = (async () => {
      try {
        const context =
          this.activeClientTools === null ? this.context : this.activeContext
        const output = await executeFunc(args.input, {
          toolCallId: args.toolCallId,
          threadId: this.threadId,
          context: context as TContext,
          abortSignal: signal,
          emitCustomEvent: () => {},
          setResultMetadata: rejectClientResultMetadata,
        })
        if (cancelled()) return
        await this.addToolResultForClientTool(
          {
            toolCallId: args.toolCallId,
            tool: args.toolName,
            output,
            state: 'output-available',
          },
          clientTool,
          continuationGeneration,
          runEventContext,
          controller.signal,
        )
      } catch (error: any) {
        // A sync throw (for example setResultMetadata) runs before
        // observeInterruptState hydrates a client_tool interrupt. Yield so
        // the chunk handler can register it first.
        await Promise.resolve()
        if (cancelled()) return
        await this.addToolResultForClientTool(
          {
            toolCallId: args.toolCallId,
            tool: args.toolName,
            output: null,
            state: 'output-error',
            errorText: error.message,
          },
          clientTool,
          continuationGeneration,
          runEventContext,
        )
      }
    })()

    // stop() signals the tool, but it can keep running. Track it across
    // reattachment so hydration cannot start the same call twice.
    const wait = untilAborted(executionPromise, controller.signal)
      .catch((error) => {
        if (!controller.signal.aborted) throw error
      })
      .finally(() => {
        dispose?.()
        if (this.interruptToolControllers.get(args.toolCallId) === controller) {
          this.interruptToolControllers.delete(args.toolCallId)
          this.pendingToolExecutions.delete(args.toolCallId)
        }
      })
    if (clearGeneration === this.clearGeneration) {
      this.pendingToolExecutions.set(args.toolCallId, wait)
    }
  }

  private async addToolResultForClientTool(
    result: ClientToolResult & { outcome?: ToolResultOutcome },
    clientTool: AnyClientTool | undefined,
    continuationGeneration: number,
    context?: ChatClientRunEventContext,
    interruptSignal?: AbortSignal,
  ): Promise<void> {
    const clearGeneration = this.clearGeneration
    if (result.state !== 'output-error') {
      try {
        let output =
          clientTool?.outputSchema && isStandardSchema(clientTool.outputSchema)
            ? await this.validateClientToolOutput(clientTool, result.output)
            : result.output
        // Only an interrupt resume needs JSON output. The message-based
        // continuation keeps the raw value.
        if (
          this.interruptManager
            .getDescriptors()
            .some((interrupt) => interrupt.toolCallId === result.toolCallId)
        ) {
          output = cloneAndDeepFreezeJson(output)
        }
        result = { ...result, output }
      } catch (error: any) {
        result = {
          ...result,
          output: null,
          state: 'output-error',
          errorText: error.message,
        }
      }
    }

    // Cancellation can arrive while the output schema validates.
    if (interruptSignal?.aborted || clearGeneration !== this.clearGeneration) {
      return
    }
    this.events.toolResultAdded(
      result.toolCallId,
      result.tool,
      result.output,
      result.state || 'output-available',
      context,
    )

    if (continuationGeneration !== this.continuationGeneration) return

    // Always update local message state so the tool-call part is terminal in
    // the UI even when the AG-UI interrupt path owns server continuation.
    this.processor.addToolResult(
      result.toolCallId,
      result.output,
      result.state === 'output-error'
        ? result.errorText || 'Tool execution failed'
        : undefined,
      result.outcome,
    )
    this.toolResultRevision++
    this.devtoolsBridge.emitSnapshot()

    const resolvedViaInterrupt =
      result.state === 'output-error'
        ? this.interruptManager.resolveClientToolError(
            result.toolCallId,
            result.errorText || 'Tool execution failed',
          )
        : this.interruptManager.resolveClientToolOutput(
            result.toolCallId,
            result.output,
          )
    if (resolvedViaInterrupt) {
      // Interrupt manager stages/submits the resume batch (deferred until the
      // parent stream settles when still loading). Skip the message-based
      // continuation.
      return
    }

    // If stream is in progress, queue continuation check for after it ends
    if (this.isLoading) {
      this.queuePostStreamAction(() =>
        continuationGeneration === this.continuationGeneration
          ? this.checkForContinuation()
          : Promise.resolve(),
      )
      return
    }

    await this.checkForContinuation()
  }

  private async validateClientToolOutput(
    clientTool: AnyClientTool,
    output: unknown,
  ): Promise<unknown> {
    const validation = await validateWithStandardSchema<unknown>(
      clientTool.outputSchema,
      output,
    )
    if (!validation.success) {
      throw new Error(
        validation.issues.map((issue) => issue.message).join(', '),
      )
    }
    return validation.data
  }

  /**
   * Queue an action to be executed after the current stream ends
   */
  private queuePostStreamAction(
    action: () => Promise<void>,
    onSkip?: () => void,
  ): void {
    const continuationGeneration = this.continuationGeneration
    this.postStreamActions.push({
      run: async () => {
        if (continuationGeneration !== this.continuationGeneration) {
          onSkip?.()
          return
        }
        await action()
      },
      ...(onSkip ? { onSkip } : {}),
    })
  }

  /**
   * Drain and execute all queued post-stream actions
   */
  private async drainPostStreamActions(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      let entry: { run: () => Promise<void>; onSkip?: () => void } | undefined
      while ((entry = this.postStreamActions.shift()) !== undefined) {
        await entry.run()
      }
    } finally {
      this.draining = false
    }
  }

  /**
   * Check if we should continue the flow and do so if needed
   */
  private async checkForContinuation(): Promise<void> {
    // stop() bumps continuationGeneration without opening a new stream.
    if (this.streamContinuationGeneration !== this.continuationGeneration) {
      return
    }
    if (this.hasPendingInterrupts()) return

    // Prevent duplicate continuation attempts
    if (this.continuationPending || this.isLoading) {
      this.continuationSkipped = true
      return
    }

    if (this.shouldAutoSend()) {
      // One continuation carries the tool results of one round. A run that
      // ends with a bare `RUN_FINISHED {finishReason: 'stop'}` adds no
      // assistant message, so the last assistant message stays the completed
      // tool-call turn and `shouldAutoSend` stays true. Without this guard the
      // next queued check resends the same messages (#2464).
      if (this.toolResultRevision === this.continuedToolResultRevision) return
      const continuedRevision = this.toolResultRevision
      this.continuationPending = true
      this.continuationSkipped = false
      let succeeded = false
      try {
        succeeded = await this.streamResponse()
      } finally {
        this.continuationPending = false
      }
      // Only a delivered continuation counts as done, so a failed request can
      // still be retried by the next queued check.
      if (succeeded) this.continuedToolResultRevision = continuedRevision
      // If a queued check was skipped while continuationPending was true
      // (e.g. a chained approval responded to during the stream), re-evaluate
      // now that the flag is cleared. Only replay after a successful stream —
      // aborted or errored streams should not trigger further continuation.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- mutated asynchronously during await
      if (this.continuationSkipped && succeeded) {
        this.continuationSkipped = false
        await this.checkForContinuation()
      }
    }
  }

  /**
   * Check if all tool calls are complete and we should auto-send.
   * Requires that there is at least one tool call in the last assistant message;
   * a text-only response has nothing to auto-send.
   */
  private shouldAutoSend(): boolean {
    // A pending interrupt owns the next send. Auto-continuing after a
    // completed server tool would start a sibling run and hide the card.
    if (this.lastResume) return false
    // Ownership follows the descriptors, not the submission handle. Generic
    // interrupts settle the resume stream through a post-stream action that
    // runs before `submitInterruptBatch`'s `finally` clears the handle, so
    // gating on the handle alone would strand a frontend tool call that the
    // native resume itself emitted (#1106).
    if (this.activeInterruptSubmission && this.hasPendingInterrupts()) {
      return false
    }
    if (this.interruptManager.getInterrupts().length > 0) return false
    const messages = this.processor.getMessages()
    const lastAssistant = messages.findLast(
      (m: UIMessage) => m.role === 'assistant',
    )
    if (!lastAssistant) return false
    const hasToolCalls = lastAssistant.parts.some(
      (p: MessagePart) => p.type === 'tool-call',
    )
    if (!hasToolCalls) return false
    return this.processor.areAllToolsComplete()
  }

  /**
   * Get current messages
   */
  getMessages(): Array<UIMessage<TTools, unknown, undefined, TActivities>> {
    // StreamProcessor is untyped over client tools, output schema, and
    // activity types.
    return this.processor.getMessages() as Array<
      UIMessage<TTools, unknown, undefined, TActivities>
    >
  }

  getSubagents() {
    return [...this.subagentHandles.values()]
  }

  private syncSubagentHandles(): void {
    // Every card, nested ones included, gets a handle.
    const cards = collectSubagentParts(this.processor.getMessages())
    if (cards.length === 0 && this.subagentHandles.size === 0) {
      return
    }
    const present = new Set<string>()
    for (const part of cards) present.add(part.subagent.id)
    // A card that left the messages (clear, reload) loses its handle.
    for (const id of this.subagentHandles.keys()) {
      if (!present.has(id)) this.subagentHandles.delete(id)
    }
    for (const part of cards) {
      const id = part.subagent.id
      const existing = this.subagentHandles.get(id)
      if (existing) {
        if (part.subagent === existing) continue
        // Keep the same live object, with exactly the card's fields. The
        // wire reads this object, so a field the card dropped goes too.
        const { stop } = existing
        for (const key of Object.keys(existing)) {
          Reflect.deleteProperty(existing, key)
        }
        Object.assign(existing, subagentCardFields(part.subagent), { stop })
        part.subagent = existing
        continue
      }
      const handle: SubagentHandle = {
        ...subagentCardFields(part.subagent),
        stop: () => {
          this.stopSubagent(id)
        },
      }
      this.subagentHandles.set(id, handle)
      part.subagent = handle
    }
  }

  private stopSubagent(id: string): void {
    const handle = this.subagentHandles.get(id)
    if (!handle || handle.status !== 'running') return
    this.stoppedSubagentIds.add(id)
    this.processor.processChunk({
      type: EventType.SUBAGENT_ERROR,
      subagentRunId: id,
      message: 'Stopped',
      timestamp: Date.now(),
    })
    this.syncSubagentHandles()
    handle.status = 'error'
    handle.error = { message: 'Stopped' }
    this.abortController?.abort()
  }

  /**
   * True when the last hydrate or older-page response said more messages exist.
   */
  getHasOlderMessages() {
    return this.hasOlderMessages
  }

  /**
   * Fetch the next older window and put it in front of the painted messages.
   *
   * No-op when there is no older page, no cursor, or a page load is already
   * running. A network failure rejects and leaves the painted messages as they
   * are; {@link getHasOlderMessages} stays true.
   */
  async loadOlderMessages() {
    const hydrate = this.connection.hydrate
    if (hydrate === undefined) return
    if (this.disposed) return
    if (!this.hasOlderMessages) return
    const cursor = this.olderMessagesCursor
    if (cursor === undefined) return
    if (this.loadOlderMessagesInFlight) return

    const hydrateOptions: ChatHydrateOptions = { before: cursor }
    if (this.historyPageSize !== undefined) {
      hydrateOptions.limit = this.historyPageSize
    }

    this.loadOlderMessagesInFlight = true
    const generation = this.historyGeneration
    try {
      const result = await hydrate(this.threadId, hydrateOptions)
      if (this.disposed) return
      if (generation !== this.historyGeneration) return
      const olderMessages = normalizeMessagesDates(result.messages)
      if (olderMessages.length === 0) {
        throw new Error('Older page was empty')
      }
      this.applyHydrationPage(result.page)
      this.processor.prependMessages(olderMessages)
      this.rememberServerMessageIds(olderMessages)
    } finally {
      this.loadOlderMessagesInFlight = false
    }
  }

  private setHasOlderMessages(hasOlderMessages: boolean) {
    patchAtom(this.snapshotAtom, { hasOlderMessages })
  }

  private resetHistoryPaging() {
    this.setHasOlderMessages(false)
    this.olderMessagesCursor = undefined
    this.knownServerMessageIds.clear()
    this.historyGeneration++
  }

  private applyHydrationPage(page: ChatHydrationResult['page']) {
    if (page?.truncated === true) {
      this.setHasOlderMessages(true)
      this.olderMessagesCursor = page.cursor
      return
    }
    this.setHasOlderMessages(false)
    this.olderMessagesCursor = undefined
  }

  private rememberServerMessageIds(messages: Array<UIMessage>) {
    const ids = messages.map((message) => message.id)
    for (const id of ids) {
      this.knownServerMessageIds.add(id)
    }
  }

  private rememberProcessorMessageIds() {
    if (this.historyPageSize === undefined) return
    this.rememberServerMessageIds(this.processor.getMessages())
  }

  private messagesForSend(messages: Array<UIMessage>) {
    // Activity is frontend-only, so it stays local. Two exceptions: a decided
    // `sandbox.approval` row (the server reads the user's decision from it),
    // and the activity types a GenUI adapter asked for (`genUi`).
    const isDecidedApproval = (message: UIMessage) =>
      message.parts.some(
        (part) =>
          sandboxApprovalActivity.is(part) && part.content.status !== 'pending',
      )
    const isSentActivity = (message: UIMessage) =>
      message.parts.some(
        (part) =>
          part.type === 'activity' &&
          this.sentActivityTypes.has(part.activityType),
      )
    const forModel = messages.filter(
      (message) =>
        message.role !== 'activity' ||
        isDecidedApproval(message) ||
        isSentActivity(message),
    )
    if (this.historyPageSize === undefined) {
      return forModel
    }
    const unknownMessages: Array<UIMessage> = []
    for (const message of forModel) {
      const isKnown = this.knownServerMessageIds.has(message.id)
      if (isKnown && !isDecidedApproval(message)) {
        continue
      }
      unknownMessages.push(message)
    }
    if (unknownMessages.length > 0) {
      return unknownMessages
    }
    // No new ids: reload has already dropped the old assistant, so this is
    // `[lastUser]`. Resume/continue still has the assistant, so the cutoff is
    // that assistant and the stored tool-call stays.
    const lastUserIndex = forModel.findLastIndex(
      (message) => message.role === 'user',
    )
    if (lastUserIndex === -1) {
      return []
    }
    return forModel.slice(lastUserIndex)
  }

  /**
   * True when an interrupt (or another direct send) claimed the client during
   * a drain. Read via a method so cross-await mutations are not constant-folded
   * by control-flow analysis.
   */
  private shouldAbortMessageQueueDrain(): boolean {
    return (
      this.isLoading || this.stopMessageQueueDrain || this.hasOpenInterrupts()
    )
  }

  // A paused run waits for its interrupts. A queued message sent now would
  // start a new run with the paused tool calls unanswered. The run that
  // answers them drains the queue when it ends.
  private hasOpenInterrupts(): boolean {
    return this.interruptManager.hasResumableInterrupts()
  }

  /**
   * Deliver queued messages after a successful settle.
   * - `batch`: merge everything currently queued into one send, looping so
   *   messages enqueued during that batch stream are not stranded.
   * - `fifo`: walk the queue in a loop, one stream at a time, until empty
   *   (or until another send claims the client via interrupt).
   *
   * Uses `deliverMessage` directly so drains do not re-enter `sendMessage`'s
   * busy/queue policy (which would re-queue items and strand the rest).
   */
  private async drainQueue(): Promise<void> {
    // Note: do not gate on `sendInFlight`. Normal sends still hold
    // `sendInFlight` while `streamResponse`'s finally invokes drain; blocking
    // on it would permanently strand the queue.
    if (
      this.messageQueueDraining ||
      this.isLoading ||
      this.hasOpenInterrupts() ||
      this.messageQueue.length === 0
    ) {
      return
    }

    this.messageQueueDraining = true
    this.stopMessageQueueDrain = false
    try {
      if (this.queueConfig.drain === 'batch') {
        while (this.messageQueue.length > 0) {
          if (this.shouldAbortMessageQueueDrain()) {
            return
          }
          const items = this.messageQueue.splice(0)
          this.emitQueueChange()
          const merged = mergeQueuedMessages(items)
          const completed = await this.deliverMessage(
            merged.content,
            merged.body,
          )
          // Failed/aborted deliver flushes the rest of the queue in streamResponse.
          if (!completed || this.shouldAbortMessageQueueDrain()) {
            return
          }
        }
        return
      }

      while (this.messageQueue.length > 0) {
        // Interrupt (or a new direct send) claimed the client — stop draining;
        // remaining items stay queued and will drain after that send settles.
        if (this.shouldAbortMessageQueueDrain()) {
          return
        }
        const next = this.messageQueue.shift()
        if (next === undefined) {
          return
        }
        this.emitQueueChange()
        const completed = await this.deliverMessage(next.content, next.body)
        // Failed/aborted deliver flushes the rest of the queue in streamResponse.
        if (!completed || this.shouldAbortMessageQueueDrain()) {
          return
        }
      }
    } finally {
      const shouldResume = this.resumeQueueDrainAfterInterrupt
      this.resumeQueueDrainAfterInterrupt = false
      this.messageQueueDraining = false
      this.stopMessageQueueDrain = false
      // If an interrupting send already settled before this aborted drain
      // finished unwinding, resume draining any remaining queued items.
      if (
        shouldResume &&
        !this.isLoading &&
        !this.hasOpenInterrupts() &&
        this.messageQueue.length > 0
      ) {
        await this.drainQueue()
      }
    }
  }

  /**
   * Drop any in-flight send claim and discard pending queued messages
   * (stop / error / clear / unsubscribe / reload).
   */
  private discardPendingSends(): void {
    this.sendInFlight = false
    this.flushQueue()
    const skipped = this.postStreamActions.splice(0)
    for (const entry of skipped) {
      entry.onSkip?.()
    }
  }

  /**
   * Get the current send queue (messages held while a stream was in flight).
   */
  getQueue(): Array<QueuedMessage> {
    return this.messageQueue.map(({ id, content, createdAt }) => ({
      id,
      content,
      createdAt,
    }))
  }

  private emitQueueChange(): void {
    const queue = this.getQueue()
    patchAtom(this.snapshotAtom, { queue: this.freezeSnapshotQueue(queue) })
    this.callbacksRef.current.onQueueChange(queue)
    this.devtoolsBridge.emitSnapshot()
  }

  /**
   * Remove a queued message by id before it drains.
   */
  cancelQueued(id: string): void {
    const index = this.messageQueue.findIndex((m) => m.id === id)
    if (index === -1) return
    this.messageQueue.splice(index, 1)
    this.emitQueueChange()
  }

  /**
   * Discard all pending queued messages (stop / error / clear / unsubscribe /
   * reload). Does not send them. Emits `onQueueChange([])` when anything was
   * removed.
   */
  private flushQueue(): void {
    this.resumeQueueDrainAfterInterrupt = false
    if (this.messageQueue.length === 0) return
    this.messageQueue = []
    this.emitQueueChange()
  }

  /**
   * Get loading state
   */
  getIsLoading(): boolean {
    return this.isLoading
  }

  /**
   * Get current status
   */
  getStatus(): ChatClientState {
    return this.status
  }

  /**
   * Get whether the subscription loop is active
   */
  getIsSubscribed(): boolean {
    return this.isSubscribed
  }

  /**
   * Get current connection lifecycle status
   */
  getConnectionStatus(): ConnectionStatus {
    return this.connectionStatus
  }

  /**
   * Whether the shared session is actively generating.
   * Derived from stream run events (RUN_STARTED / RUN_FINISHED / RUN_ERROR).
   * Unlike `isLoading` (request-local), this reflects shared generation
   * activity visible to all subscribers (e.g. across tabs/devices).
   */
  getSessionGenerating(): boolean {
    return this.sessionGenerating
  }

  /**
   * Whether the client is rebuilding the chat from persistence: the server
   * hydrate (`persistence: true`) or an async storage adapter. Turns false once
   * the transcript is applied and any in-flight run is re-joined (from then on
   * `isLoading` covers the stream), or when the load fails.
   */
  getIsHydrating(): boolean {
    return this.isHydrating
  }

  /**
   * Get current error
   */
  getError(): Error | undefined {
    return this.error
  }

  /**
   * Manually set messages
   */
  setMessagesManually(messages: ReadonlyArray<UIMessage<TTools>>): void {
    const hadResume =
      this.lastResume !== null ||
      this.rejoinRunId !== null ||
      this.localApprovals !== null ||
      this.interruptManager.getDescriptors().length > 0
    this.rejoinRunId = null
    this.localApprovals = null
    this.pendingLocalApprovals = []
    this.hydratedClientToolCallIds.clear()
    const nextMessages = thawMessages(messages)
    this.processor.setMessages(
      this.textPacer?.restoreFullText(nextMessages) ?? nextMessages,
    )
    if (hadResume) {
      this.lastResume = null
      this.persistor?.persistResumeSnapshot(null)
      this.interruptManager.reset()
    }
    this.devtoolsBridge.emitSnapshot()
  }

  /**
   * Update options refs (for use in React hooks to avoid recreating client)
   */
  updateOptions(
    options: ChatClientUpdateOptionsWithoutContext<TTools, TInterrupts>,
  ): void
  updateOptions(
    options: ChatClientUpdateOptionsWithoutContext<TTools, TInterrupts> &
      Pick<ChatClientOptions<TTools, TContext, TInterrupts>, 'context'>,
  ): void
  updateOptions(
    options: ChatClientUpdateOptionsWithoutContext<TTools, TInterrupts> & {
      context?: TContext | undefined
    },
  ): void {
    if (options.connection !== undefined || options.fetcher !== undefined) {
      const wasSubscribed = this.isSubscribed
      const cancelStream = this.isLoading

      if (cancelStream) {
        this.cancelInFlightStream({
          setReadyStatus: true,
          abortSubscription: true,
        })
      } else if (wasSubscribed) {
        this.abortSubscriptionLoop()
      }

      try {
        this.resetSessionGenerating()
        this.setIsSubscribed(false)
        this.setConnectionStatus('disconnected')
        const transport = resolveTransport({
          connection: options.connection,
          fetcher: options.fetcher,
        })
        this.connectionDrainsOnSend = connectionDrainsOnSend(transport)
        this.connection = normalizeConnectionAdapter(transport)

        if (wasSubscribed) {
          this.subscribe()
        }
      } finally {
        if (cancelStream) this.reportStreamingAnswers()
      }
    }
    // Passing `undefined` for `forwardedProps` leaves it unchanged; context
    // is cleared when the key is present with an `undefined` value.
    if (options.forwardedProps !== undefined) {
      this.forwardedPropsOption = options.forwardedProps
    }
    if (options.byok !== undefined) {
      this.byok = options.byok
    }
    if (options.byokProvider !== undefined) {
      this.byokProvider = options.byokProvider
    }
    if ('context' in options) {
      this.context = options.context
    }
    if (options.tools !== undefined) {
      const prev = this.prevToolsOption
      let sameTools = prev !== undefined && prev.length === options.tools.length
      if (sameTools && prev) {
        for (let i = 0; i < options.tools.length; i++) {
          if (prev[i] !== options.tools[i]) {
            sameTools = false
            break
          }
        }
      }
      if (!sameTools) {
        this.prevToolsOption = [...options.tools]
        this.clientToolsRef.current = new Map()
        for (const tool of options.tools) {
          this.clientToolsRef.current.set(tool.name, tool)
        }
        this.cachedWireClientTools = null
        this.interruptManager.updateTools(options.tools)
        if (this.tailing) {
          this.reconcileHydratedClientTools()
        }
        this.devtoolsBridge.notifyToolsChanged()
      }
    }
    if (options.interrupts !== undefined) {
      this.interruptManager.updateInterrupts(options.interrupts)
    }
    if (options.genUi !== undefined) {
      this.sentActivityTypes = new Set(
        options.genUi.flatMap(
          (adapter) => adapter.client?.sendActivityTypes ?? [],
        ),
      )
    }
    if (options.queue !== undefined) {
      this.queueConfig = normalizeQueueOption(options.queue)
    }
    if (options.onResponse !== undefined) {
      this.callbacksRef.current.onResponse = options.onResponse
    }
    if (options.onChunk !== undefined) {
      this.callbacksRef.current.onChunk = options.onChunk
    }
    if (options.onFinish !== undefined) {
      this.callbacksRef.current.onFinish = options.onFinish
    }
    if (options.onError !== undefined) {
      this.callbacksRef.current.onError = options.onError
    }
    if (options.onSubscriptionChange !== undefined) {
      this.callbacksRef.current.onSubscriptionChange =
        options.onSubscriptionChange
    }
    if (options.onConnectionStatusChange !== undefined) {
      this.callbacksRef.current.onConnectionStatusChange =
        options.onConnectionStatusChange
    }
    if (options.onSessionGeneratingChange !== undefined) {
      this.callbacksRef.current.onSessionGeneratingChange =
        options.onSessionGeneratingChange
    }
    if (options.onHydratingChange !== undefined) {
      this.callbacksRef.current.onHydratingChange = options.onHydratingChange
    }
    if (options.onQueueChange !== undefined) {
      this.callbacksRef.current.onQueueChange = options.onQueueChange
    }
    if (options.onResumeStateChange !== undefined) {
      this.callbacksRef.current.onResumeStateChange =
        options.onResumeStateChange
    }
    if (options.onRunIdChange !== undefined) {
      this.callbacksRef.current.onRunIdChange = options.onRunIdChange
    }
    if (options.onInterruptStateChange !== undefined) {
      this.callbacksRef.current.onInterruptStateChange =
        options.onInterruptStateChange
    }
    if (options.onCustomEvent !== undefined) {
      this.callbacksRef.current.onCustomEvent = options.onCustomEvent
    }
  }

  dispose(): void {
    // FIRST, and latched: everything below is teardown, and an async callback that
    // lands mid-teardown must not start new work. In particular a hydration fetch
    // that resolves after this point must not open a tail — see `hydrateFromServer`.
    this.disposed = true
    // Invalidate late client-tool results and abort running client tools, so
    // nothing resumes or streams on a disposed client. Unlike `stop()`, keep
    // the resume state: the pending interrupts must survive a remount.
    this.continuationGeneration++
    this.clientToolAbortController.abort()
    // `unsubscribe()` below already aborts the in-flight stream (it calls
    // `cancelInFlightStream({ abortSubscription: true })`), so disposal does drop
    // an open tail. Verified by mutation: removing an extra abort here changes
    // nothing, because unsubscribe covers it.
    try {
      this.unsubscribe()
    } finally {
      // A throwing listener must not skip the final persistor flush.
      this.persistor?.dispose()
      this.devtoolsBridge.dispose()
      this.devtoolsMounted = false
      this.runParents.clear()
      this.supersededInterruptRunIds.clear()
      this.streamReachedSend.clear()
    }
  }
}
