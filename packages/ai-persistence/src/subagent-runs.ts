import {
  InterruptResumeValidationError,
  StreamProcessor,
  convertMessagesToModelMessages,
  modelMessagesToUIMessages,
  subagentHostMessageId,
  subagentInputOf,
  wireSubagentInfo,
  withTanstackMetadata,
} from '@tanstack/ai'
import type {
  Interrupt,
  ModelMessage,
  RunAgentResumeItem,
  RunRecord,
  RunStore,
  StreamChunk,
  SubagentPart,
  SubagentStatus,
  SubagentWireInfo,
  TokenUsage,
  UIMessage,
} from '@tanstack/ai'
import { isChatOwnedPendingInterrupt } from './interrupt-ownership'
import { mergeStoredMessages } from './merge-stored'
import type {
  ChatTranscriptStores,
  InterruptRecord,
  InterruptStore,
  MessageStore,
  SessionIndexStore,
} from './types'

function withSubagentInfo(
  metadata: ModelMessage['metadata'],
  info: SubagentWireInfo,
): Record<string, unknown> {
  const source =
    metadata != null && typeof metadata === 'object'
      ? (metadata as Record<string, unknown>)
      : {}
  const tanstack =
    source.tanstack != null && typeof source.tanstack === 'object'
      ? (source.tanstack as Record<string, unknown>)
      : {}
  return { ...source, tanstack: { ...tanstack, subagent: info } }
}

function childStoreId(subagentRunId: string) {
  return `subagent:${subagentRunId}`
}

/**
 * Head metadata key for what a later call of the child needs:
 * - `base`: how many stored messages came before the current call. A resume
 *   of that call keeps the number.
 * - `parentThreadId`: the thread that started the child. Only that thread can
 *   continue it.
 * - `prompt`: the task of the first call, the first user message of the child.
 */
const CHILD_KEY = 'tanstack:subagentChild'

function storedMarker(messages: ReadonlyArray<ModelMessage>) {
  const marker: unknown = messages[0]?.metadata?.[CHILD_KEY]
  const read = (key: string) =>
    marker !== null && typeof marker === 'object'
      ? Reflect.get(marker, key)
      : undefined
  const base = read('base')
  const parentThreadId = read('parentThreadId')
  const prompt = read('prompt')
  return {
    ...(typeof base === 'number' && { base }),
    ...(typeof parentThreadId === 'string' && { parentThreadId }),
    ...(typeof prompt === 'string' && { prompt }),
  }
}

/** The thread a chat writes its children under: its own child thread, if any. */
function ownerThread(caller: { threadId: string; subagentRunId?: string }) {
  return caller.subagentRunId === undefined
    ? caller.threadId
    : childStoreId(caller.subagentRunId)
}

/** The task of a child's first call, as its first user message. */
function taskOf(
  subagentRunId: string,
  prompt: string | undefined,
): Array<ModelMessage> {
  if (prompt === undefined) return []
  return [
    {
      id: `${childStoreId(subagentRunId)}:prompt`,
      role: 'user',
      content: prompt,
    },
  ]
}

/**
 * The stored transcript of a child agent run of `threadId`, for a UI. It
 * starts with the task of the first call as a user message. Each message
 * keeps its card in `metadata.tanstack.subagent`. A nested child
 * belongs to `threadId` when its parents do. `undefined` for an unknown id
 * and for a child of another thread.
 */
export async function loadChildTranscript(
  messages: MessageStore,
  subagentRunId: string,
  threadId: string,
): Promise<Array<ModelMessage> | undefined> {
  const stored = await messages.loadThread(childStoreId(subagentRunId))
  const marker = storedMarker(stored)
  // The id can come from a prompt injection. Walk up to the thread, and stop
  // at the depth cap of `lineage`, so a loop in stored data ends.
  let parent = marker.parentThreadId
  for (let depth = 0; parent !== threadId; depth++) {
    if (parent === undefined || depth >= 64) return undefined
    if (!parent.startsWith('subagent:')) return undefined
    parent = storedMarker(await messages.loadThread(parent)).parentThreadId
  }
  // A child with no messages keeps its card-only head, so a UI can read how
  // it ended. The head has no content.
  return [...taskOf(subagentRunId, marker.prompt), ...stored]
}

/** The `prompt` of an agent tool call, if any. */
function promptOf(call: { args: string } | undefined) {
  if (call === undefined) return undefined
  let args: unknown
  try {
    args = JSON.parse(call.args)
  } catch {
    return undefined
  }
  const prompt =
    args !== null && typeof args === 'object'
      ? Reflect.get(args, 'prompt')
      : undefined
  return typeof prompt === 'string' ? prompt : undefined
}

function readSubagentRunId(chunk: StreamChunk) {
  if (!('subagentRunId' in chunk)) return
  const id = chunk.subagentRunId
  return typeof id === 'string' && id !== '' ? id : undefined
}

function assistantId(runId: string) {
  return subagentHostMessageId(runId)
}

function messageText(message: ModelMessage) {
  return typeof message.content === 'string' ? message.content : ''
}

function readModelRunId(message: ModelMessage) {
  const metadata = message.metadata
  if (metadata == null || typeof metadata !== 'object') return
  if (!('tanstack' in metadata)) return
  const tanstack = metadata.tanstack
  if (tanstack == null || typeof tanstack !== 'object') return
  if (!('runId' in tanstack)) return
  const runId = tanstack.runId
  return typeof runId === 'string' && runId !== '' ? runId : undefined
}

function withRunId(message: ModelMessage, runId: string): ModelMessage {
  const metadata = message.metadata
  const tanstack =
    metadata != null &&
    typeof metadata === 'object' &&
    'tanstack' in metadata &&
    metadata.tanstack != null &&
    typeof metadata.tanstack === 'object'
      ? metadata.tanstack
      : {}
  return {
    ...message,
    metadata: {
      ...metadata,
      tanstack: { ...tanstack, runId },
    },
  }
}

function sameChildText(stored: string, incoming: string) {
  if (stored === '' || incoming === '') return false
  if (stored === incoming) return true
  const blocks = stored.split('\n\n').filter((block) => block.includes(':\n'))
  if (blocks.length === 0) return false
  return blocks.every((block) => incoming.includes(block))
}

/** A tool result, or an assistant message that calls tools. */
function isToolStep(message: ModelMessage) {
  return message.role === 'tool' || (message.toolCalls?.length ?? 0) > 0
}

// A live client mints its own assistant id. The stored row uses
// `assistant:${runId}`. When the client sends the turn again, copy `runId`
// onto the new row so the cards still rebuild.
function keepSubagentRunIds(
  stored: ReadonlyArray<ModelMessage>,
  merged: Array<ModelMessage>,
) {
  const dropped = stored.filter((message) => {
    const runId = readModelRunId(message)
    if (runId === undefined) return false
    return !merged.some(
      (item) => item.id !== undefined && item.id === message.id,
    )
  })
  // The user message before a message, as the turn it answers.
  const turnOf = (list: ReadonlyArray<ModelMessage>, index: number) =>
    list.slice(0, index).findLast((message) => message.role === 'user')?.id
  const used = new Set<number>()
  for (const previous of dropped) {
    const runId = readModelRunId(previous)
    if (runId === undefined) continue
    if (merged.some((message) => readModelRunId(message) === runId)) continue
    const previousText = messageText(previous)
    const previousTurn = turnOf(stored, stored.indexOf(previous))
    const index = merged.findIndex((message, messageIndex) => {
      if (used.has(messageIndex)) return false
      if (message.role !== 'assistant') return false
      if (readModelRunId(message) !== undefined) return false
      // No child text yet (a child waits for approval): match the first
      // assistant reply to the same user message. A finished tool call
      // before it (a handoff) is not that reply.
      if (previousText === '') {
        const before = merged
          .slice(0, messageIndex)
          .findLast((item) => !isToolStep(item))
        return (
          previousTurn !== undefined &&
          turnOf(merged, messageIndex) === previousTurn &&
          !isToolStep(message) &&
          before?.role === 'user'
        )
      }
      return sameChildText(previousText, messageText(message))
    })
    if (index === -1) continue
    const host = merged[index]
    if (!host) continue
    used.add(index)
    merged[index] = withRunId(host, runId)
  }
  return merged
}
function childText(messages: ReadonlyArray<UIMessage>) {
  return messages
    .flatMap((message) =>
      message.role === 'assistant'
        ? message.parts.flatMap((part) =>
            part.type === 'text' && part.content.trim() !== ''
              ? [part.content.trim()]
              : [],
          )
        : [],
    )
    .join('\n\n')
}

// Nested children have their own run and transcript. Leave their cards out
// of this child's transcript, so a rebuilt card does not show them twice.
function withoutCards(messages: ReadonlyArray<UIMessage>): Array<UIMessage> {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.filter((part) => part.type !== 'subagent'),
  }))
}

/**
 * Card data for a stored child transcript. It rides on the first message, in
 * `metadata.tanstack.subagent`, the same shape the wire uses.
 */
export function storedSubagentInfo(
  messages: ReadonlyArray<ModelMessage>,
): SubagentWireInfo | undefined {
  // Same validation as the wire path. Malformed stored data reads as absent.
  return wireSubagentInfo(messages[0])
}

export function messageRunId(message: UIMessage) {
  const metadata = message.metadata
  if (!metadata || typeof metadata !== 'object') return
  const tanstack = metadata.tanstack
  if (!tanstack || typeof tanstack !== 'object') return
  const runId = (tanstack as { runId?: unknown }).runId
  return typeof runId === 'string' && runId !== '' ? runId : undefined
}

type Runs = NonNullable<ChatTranscriptStores['runs']>

/**
 * A child message as the live card shows it: without the card data and the
 * marker that the stored head message keeps.
 */
function withoutStoredCard(message: UIMessage): UIMessage {
  if (!message.metadata) return message
  const { [CHILD_KEY]: _marker, ...metadata } = message.metadata
  const tanstack: unknown = metadata.tanstack
  if (tanstack !== null && typeof tanstack === 'object') {
    const { subagent: _card, ...rest } = tanstack as Record<string, unknown>
    if (Object.keys(rest).length > 0) metadata.tanstack = rest
    else delete metadata.tanstack
  }
  const { metadata: _old, ...plain } = message
  return Object.keys(metadata).length > 0 ? { ...plain, metadata } : plain
}

/**
 * `messages` with each tool call that waits for the user's approval as the
 * live chat shows it: `approval-requested`, with its approval. The flow
 * names an approval after its call.
 */
export function withPendingApprovals(
  messages: Array<UIMessage>,
  interruptIds: ReadonlyArray<string>,
) {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) =>
      part.type === 'tool-call' && interruptIds.includes(`approval_${part.id}`)
        ? {
            ...part,
            state: 'approval-requested' as const,
            approval: { id: `approval_${part.id}`, needsApproval: true },
          }
        : part,
    ),
  }))
}

async function childCard(
  child: RunRecord,
  runs: Runs,
  messageStore: MessageStore,
  pending: ReadonlyArray<InterruptRecord>,
  depth: number,
): Promise<SubagentPart> {
  const subagentRunId = child.subagentRunId ?? child.runId
  const stored = await messageStore.loadThread(child.threadId)
  const info = storedSubagentInfo(stored)
  const interruptIds = pending
    .filter((record) => record.payload.subagentRunId === subagentRunId)
    .map((record) => record.interruptId)
  const messages = withPendingApprovals(
    modelMessagesToUIMessages(withoutPlaceholder(stored)).map(
      withoutStoredCard,
    ),
    interruptIds,
  )
  const nested =
    runs.listByParentRun && depth < 8
      ? await runs.listByParentRun(subagentRunId)
      : []
  if (nested.length > 0) {
    const cards = await Promise.all(
      nested.map((run) =>
        childCard(run, runs, messageStore, pending, depth + 1),
      ),
    )
    const last = messages.findLastIndex((m) => m.role === 'assistant')
    if (last === -1) {
      messages.push({
        id: `child-cards:${subagentRunId}`,
        role: 'assistant',
        parts: cards,
      })
    } else {
      const host = messages[last]
      if (host) messages[last] = { ...host, parts: [...host.parts, ...cards] }
    }
  }
  const failed = child.status === 'failed' || child.status === 'aborted'
  const error = info?.error ?? child.error
  return {
    type: 'subagent',
    subagent: {
      id: subagentRunId,
      name: child.name ?? info?.name ?? 'subagent',
      status: failed
        ? 'error'
        : child.status === 'running'
          ? 'running'
          : child.status === 'interrupted'
            ? 'suspended'
            : 'finished',
      ...(info?.description !== undefined && {
        description: info.description,
      }),
      ...(child.parentRunId !== undefined && {
        parentRunId: child.parentRunId,
      }),
      ...(info?.parentSubagentRunId !== undefined && {
        parentSubagentRunId: info.parentSubagentRunId,
      }),
      ...(info?.parentToolCallId !== undefined && {
        parentToolCallId: info.parentToolCallId,
      }),
      ...(interruptIds.length > 0 && { interruptIds }),
      ...(info?.metadata !== undefined && { metadata: info.metadata }),
      messages,
      ...(failed && error ? { error } : {}),
    },
  }
}

/**
 * Put stored subagent cards back on the transcript. A routed child sits on
 * the parent assistant message of its run. A child that a tool call started
 * sits on the message that holds that tool call, before the tool results, in
 * start order, as the live chat shows it.
 */
export async function attachSubagentCards(
  messages: Array<UIMessage>,
  runs: ChatTranscriptStores['runs'],
  messageStore: MessageStore,
  threadId: string,
  pending: ReadonlyArray<InterruptRecord>,
) {
  if (!runs?.listByParentRun) return messages
  const parentRunIds = new Set<string>()
  for (const message of messages) {
    const runId = messageRunId(message)
    if (runId) parentRunIds.add(runId)
  }
  const hasToolCalls = messages.some((message) =>
    message.parts.some((part) => part.type === 'tool-call'),
  )
  if (hasToolCalls && runs.listByThread && threadId !== '') {
    for (const run of await runs.listByThread(threadId)) {
      parentRunIds.add(run.runId)
    }
  }

  // A routed child's card goes on its run's host message. A child that a
  // tool call started goes on that call's message, in start order: the order
  // the store lists a run's children in, oldest first.
  const cardsByRun = new Map<string | undefined, Array<SubagentPart>>()
  const started: Array<{ toolCallId: string; card: SubagentPart }> = []
  for (const runId of parentRunIds) {
    for (const child of await runs.listByParentRun(runId)) {
      const card = await childCard(child, runs, messageStore, pending, 0)
      const toolCallId = card.subagent.parentToolCallId
      if (toolCallId === undefined)
        cardsByRun.set(runId, [...(cardsByRun.get(runId) ?? []), card])
      else started.push({ toolCallId, card })
    }
  }

  // After a handoff, main answers in the same run. Live, the run's first
  // message takes the cards' message over, so the cards go on it and the
  // host row goes.
  const answerOf = new Map<UIMessage, string | undefined>()
  for (const runId of cardsByRun.keys()) {
    const answer = messages.find(
      (message) => message.metadata?.tanstack?.run?.id === runId,
    )
    if (answer) answerOf.set(answer, runId)
  }
  const answered = new Set(answerOf.values())

  return messages.flatMap((message) => {
    const hostRunId = messageRunId(message)
    if (answered.has(hostRunId)) return []
    const routed = cardsByRun.get(answerOf.get(message) ?? hostRunId)
    const cards = started.flatMap(({ toolCallId, card }) =>
      message.parts.some(
        (part) => part.type === 'tool-call' && part.id === toolCallId,
      )
        ? [card]
        : [],
    )
    // The host row's text is the children's text, for the model. The cards
    // show it, so the text and its mark (metadata.tanstack.subagentText) go.
    // A handoff answer keeps its own text.
    const showsCards = routed !== undefined && !answerOf.has(message)
    const parts = showsCards
      ? message.parts.filter((part) => part.type !== 'text')
      : message.parts
    // A child starts before its tool call has a result.
    const firstResult = parts.findIndex((part) => part.type === 'tool-result')
    const cut = firstResult === -1 ? parts.length : firstResult
    return [
      {
        ...(showsCards ? withoutFoldedMark(message) : message),
        parts: [
          ...(routed ?? []),
          ...parts.slice(0, cut),
          ...cards,
          ...parts.slice(cut),
        ],
      },
    ]
  })
}

/**
 * A host message without the folded-text mark (metadata.tanstack.subagentText).
 * A host message has `metadata.tanstack.runId` (see messageRunId), so
 * `tanstack` is there and stays.
 */
function withoutFoldedMark(message: UIMessage): UIMessage {
  const { tanstack, ...others } = message.metadata ?? {}
  const { subagentText: _folded, ...rest } = tanstack
  return { ...message, metadata: { ...others, tanstack: rest } }
}

/** A stored child transcript without its card-only placeholder. */
function withoutPlaceholder(messages: ReadonlyArray<ModelMessage>) {
  return messages.filter(
    (message) => storedSubagentInfo([message])?.placeholder !== true,
  )
}

type ChildNote = {
  name: string
  description?: string
  /** The thread and run that feed this note now. */
  threadId: string
  runId: string
  /** Last transcript write, for the write interval. */
  savedAt: number
  /** The run that started this child. A resume keeps it. */
  parentRunId: string
  parentSubagentRunId?: string
  parentToolCallId?: string
  processor: StreamProcessor
  status: SubagentStatus
  interruptIds?: Array<string>
  error?: { message: string; code?: string }
  metadata?: Record<string, unknown>
  /** Stored messages from before the current call. A resume keeps it. */
  base: number
  /** The thread that started this child. */
  parentThreadId: string
  /** The task of the first call. */
  prompt?: string
}

export function createSubagentRunRecorder(stores: {
  messages: MessageStore
  /** Adds the usage of two calls of one run. */
  addUsage?: (current: TokenUsage | undefined, next: TokenUsage) => TokenUsage
  runs?: RunStore
  interrupts?: InterruptStore
  /** When present, each child gets a session index entry. */
  sessions?: SessionIndexStore
  /**
   * The tenant of the threads, for the session index. The parent entry is
   * read from it and each child entry is written in it. Without it, the
   * default tenant.
   */
  tenantId?: string
  /** Minimum milliseconds between writes while a child streams. */
  intervalMs?: number
}) {
  // One recorder serves every run of a middleware instance. Notes leave the
  // map when their child or their run ends.
  const children = new Map<string, ChildNote>()
  const intervalMs = stores.intervalMs ?? 1000
  // Resume entries each run answers. Committed when the run finishes or
  // suspends. Dropped on abort.
  const answered = new Map<string, Array<RunAgentResumeItem>>()
  const parentSavedAt = new Map<string, number>()
  // Name and arguments of each open tool call, by id. A child that a call
  // starts reads its task from here. The run's end drops the calls that are
  // still open.
  const calls = new Map<string, { name: string; args: string; runId: string }>()

  /** Drop the open tool calls of a run that ended. */
  function dropCalls(runId: string) {
    for (const [id, call] of calls) if (call.runId === runId) calls.delete(id)
  }

  async function loadMessages(threadId: string) {
    return stores.messages.loadThread(threadId)
  }

  // The child and its ancestors, nearest first. Each keeps its own stream.
  function lineage(subagentRunId: string) {
    const notes: Array<ChildNote> = []
    let id: string | undefined = subagentRunId
    for (let depth = 0; id !== undefined && depth < 64; depth++) {
      const note = children.get(id)
      if (!note) break
      notes.push(note)
      id = note.parentSubagentRunId
    }
    return notes
  }

  async function saveChild(subagentRunId: string) {
    const note = children.get(subagentRunId)
    if (!note) return
    note.savedAt = Date.now()
    const info: SubagentWireInfo = {
      name: note.name,
      ...(note.description !== undefined && { description: note.description }),
      status: note.status,
      ...(note.parentSubagentRunId !== undefined && {
        parentSubagentRunId: note.parentSubagentRunId,
      }),
      ...(note.parentToolCallId !== undefined && {
        parentToolCallId: note.parentToolCallId,
      }),
      ...(note.interruptIds !== undefined && {
        interruptIds: note.interruptIds,
      }),
      ...(note.error !== undefined && { error: note.error }),
      ...(note.metadata !== undefined && { metadata: note.metadata }),
    }
    const transcript = convertMessagesToModelMessages(
      withoutCards(note.processor.getMessages()),
    )
    const marker = {
      [CHILD_KEY]: {
        base: note.base,
        parentThreadId: note.parentThreadId,
        ...(note.prompt !== undefined && { prompt: note.prompt }),
      },
    }
    const [first, ...rest] = transcript
    const head: ModelMessage = first
      ? {
          ...first,
          metadata: { ...withSubagentInfo(first.metadata, info), ...marker },
        }
      : {
          id: `child:${subagentRunId}`,
          role: 'assistant',
          content: '',
          metadata: {
            ...withSubagentInfo(undefined, { ...info, placeholder: true }),
            ...marker,
          },
        }
    await stores.messages.saveThread(childStoreId(subagentRunId), [
      head,
      ...rest,
    ])
  }

  // The parent message for a routed run holds the children's text. It exists
  // even before any child writes text, so a reload can show a waiting card.
  // A run that a child failed marks the message, as the live chat does.
  async function saveParent(
    threadId: string,
    runId: string,
    stopReason?: 'error',
  ) {
    const notes = [...children.values()].filter(
      (note) =>
        note.parentRunId === runId &&
        note.parentSubagentRunId === undefined &&
        note.parentToolCallId === undefined,
    )
    if (notes.length === 0) return
    const content = notes
      .map((note) => {
        const text = childText(note.processor.getMessages())
        return text === '' ? '' : `${note.name}:\n${text}`
      })
      .filter((block) => block !== '')
      .join('\n\n')
    const stored = await loadMessages(threadId)
    // A resume updates the message of the run that started the child.
    const index = stored.findIndex(
      (message) => readModelRunId(message) === runId,
    )
    const host = stored[index]
    const marked = (row: ModelMessage) =>
      stopReason === undefined ? row : withTanstackMetadata(row, { stopReason })
    if (host) {
      const next = [...stored]
      next[index] = marked({ ...host, content })
      await stores.messages.saveThread(threadId, next)
      return
    }
    const assistant = marked({
      id: assistantId(runId),
      role: 'assistant',
      content,
      metadata: { tanstack: { runId } },
    })
    await stores.messages.saveThread(threadId, [...stored, assistant])
  }

  async function startChild(
    input: { threadId: string; runId: string; subagentRunId?: string },
    chunk: Extract<StreamChunk, { type: 'SUBAGENT_STARTED' }>,
  ) {
    const id = chunk.subagentRunId
    const call =
      chunk.parentToolCallId === undefined
        ? undefined
        : calls.get(chunk.parentToolCallId)
    if (chunk.parentToolCallId !== undefined) {
      calls.delete(chunk.parentToolCallId)
    }
    const record = await stores.runs?.createOrResume({
      runId: id,
      threadId: childStoreId(id),
      startedAt: Date.now(),
      parentRunId: chunk.parentSubagentRunId ?? input.runId,
      subagentRunId: id,
      name: chunk.name,
    })
    const existing = children.get(id)
    if (existing) {
      existing.threadId = input.threadId
      existing.runId = input.runId
      existing.status = 'running'
      delete existing.interruptIds
      if (chunk.metadata !== undefined) existing.metadata = chunk.metadata
    } else {
      // A resume or a continue goes on from the stored transcript.
      const raw = await loadMessages(childStoreId(id))
      const stored = withoutPlaceholder(raw)
      const marker = storedMarker(raw)
      // A resume keeps the base of the call it resumes. A new call starts
      // after the whole stored transcript.
      const resumes = storedSubagentInfo(raw)?.status === 'suspended'
      // An agent with `inputSchema` has its checked input on the card. An
      // agent without one gets the `prompt` of the call as a user message.
      const checked = subagentInputOf(chunk.metadata)
      // Only the first call gives the task. A later call keeps it.
      const prompt =
        raw.length > 0
          ? marker.prompt
          : checked === undefined
            ? promptOf(call)
            : JSON.stringify(checked)
      // Core does not stream that user message, so store it here.
      const followUp =
        raw.length > 0 && !resumes && checked === undefined
          ? promptOf(call)
          : undefined
      const initial: Array<ModelMessage> =
        followUp === undefined
          ? stored
          : [
              ...stored,
              {
                id: `${childStoreId(id)}:prompt:${stored.length}`,
                role: 'user',
                content: followUp,
              },
            ]
      children.set(id, {
        name: chunk.name,
        ...(chunk.description !== undefined && {
          description: chunk.description,
        }),
        threadId: input.threadId,
        runId: input.runId,
        savedAt: 0,
        parentRunId:
          record?.parentRunId ?? chunk.parentSubagentRunId ?? input.runId,
        ...(chunk.parentSubagentRunId !== undefined && {
          parentSubagentRunId: chunk.parentSubagentRunId,
        }),
        ...(chunk.parentToolCallId !== undefined && {
          parentToolCallId: chunk.parentToolCallId,
        }),
        ...(chunk.metadata !== undefined && { metadata: chunk.metadata }),
        processor: new StreamProcessor({
          subagentRunId: id,
          initialMessages: modelMessagesToUIMessages(initial),
        }),
        status: 'running',
        // No stored base means the cut point is unknown. Keep every message
        // that is already stored. `0` would drop them on the next continue.
        base:
          resumes && marker.base !== undefined ? marker.base : stored.length,
        // A nested child belongs to the thread of the child that started it.
        parentThreadId: ownerThread({
          threadId: input.threadId,
          subagentRunId: chunk.parentSubagentRunId ?? input.subagentRunId,
        }),
        ...(prompt !== undefined && { prompt }),
      })
    }
    if (
      record &&
      (record.status === 'interrupted' || record.status === 'failed')
    ) {
      await stores.runs?.update(id, { status: 'running' })
    }
    // The parent child shows this one as a nested card.
    if (chunk.parentSubagentRunId !== undefined) {
      children.get(chunk.parentSubagentRunId)?.processor.processChunk(chunk)
    }
    await saveChild(id)
    const note = children.get(id)
    if (stores.sessions && note) await indexChild(stores.sessions, id, note)
  }

  // One index entry per child, in the tenant of the recorder. A write
  // replaces the whole entry, so keep the fields that other writers set, like
  // a title. `upsertIf` writes only over the entry that was read, and a
  // conflict reads again, so a change from another host is not lost. The
  // child has the `harness` name of its parent entry, so a list filtered by
  // it shows it. It has no members: access to a child goes
  // through its top-level thread. Best-effort: the index is a side store, so
  // a failed write never fails the run.
  async function indexChild(
    sessions: SessionIndexStore,
    subagentRunId: string,
    note: ChildNote,
  ) {
    const tenant =
      stores.tenantId === undefined ? {} : { tenantId: stores.tenantId }
    const threadId = childStoreId(subagentRunId)
    try {
      const parent = await sessions.get({
        ...tenant,
        threadId: note.parentThreadId,
      })
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const current = await sessions.getVersioned({ ...tenant, threadId })
        const now = Date.now()
        const written = await sessions.upsertIf({
          entry: {
            members: [],
            ...current?.entry,
            ...tenant,
            threadId,
            parentThreadId: note.parentThreadId,
            ...(note.parentToolCallId !== undefined && {
              parentToolCallId: note.parentToolCallId,
            }),
            ...(parent?.harness !== undefined && { harness: parent.harness }),
            createdAt: current?.entry.createdAt ?? now,
            updatedAt: now,
          },
          revision: current?.revision ?? null,
        })
        if (written.ok) return
      }
      console.warn(
        `[ai-persistence] session index entry '${threadId}' changed on another host 5 times in a row`,
      )
    } catch (error) {
      console.warn(
        `[ai-persistence] session index write failed for '${threadId}'`,
        error,
      )
    }
  }

  /**
   * The stored transcript of a child, for a call that continues it by
   * `sessionId`. It starts with the task of the first call as a user message.
   * `undefined` when `caller` did not start a child with this id. While the
   * child waits on an interrupt, it is the transcript from before that call:
   * the resume adds the newer messages of the child itself.
   */
  async function loadChild(
    subagentRunId: string,
    caller: { threadId: string; subagentRunId?: string },
  ) {
    const stored = await loadMessages(childStoreId(subagentRunId))
    const marker = storedMarker(stored)
    // The id can come from a prompt injection. Never load the child of an
    // other thread.
    if (marker.parentThreadId !== ownerThread(caller)) return undefined
    const messages = withoutPlaceholder(stored)
    const info = storedSubagentInfo(stored)
    const waits = info?.status === 'suspended'
    const transcript =
      waits && marker.base !== undefined
        ? messages.slice(0, marker.base)
        : messages
    // The agent the child ran under. Only that agent can continue it.
    return {
      messages: [...taskOf(subagentRunId, marker.prompt), ...transcript],
      ...(info !== undefined && { agent: info.name }),
      // A resume reads the waiting call from here, not from the client card.
      ...(waits && {
        pending: messages.slice(marker.base ?? 0),
        interruptIds: info.interruptIds ?? [],
      }),
      ...(info?.parentToolCallId !== undefined && {
        parentToolCallId: info.parentToolCallId,
      }),
    }
  }

  async function settleChild(
    chunk: Extract<
      StreamChunk,
      { type: 'SUBAGENT_FINISHED' | 'SUBAGENT_ERROR' }
    >,
  ) {
    const id = chunk.subagentRunId
    const note = children.get(id)
    if (!note) return
    try {
      await writeSettled(note, id, chunk)
    } finally {
      // A routed child stays until its run ends: the parent message reads its
      // text. Nested children and children started by a tool call go now.
      if (
        note.parentSubagentRunId !== undefined ||
        note.parentToolCallId !== undefined
      ) {
        children.delete(id)
      }
    }
  }

  async function writeSettled(
    note: ChildNote,
    id: string,
    chunk: Extract<
      StreamChunk,
      { type: 'SUBAGENT_FINISHED' | 'SUBAGENT_ERROR' }
    >,
  ) {
    note.processor.finalizeStream()
    if (note.parentSubagentRunId !== undefined) {
      children.get(note.parentSubagentRunId)?.processor.processChunk(chunk)
    }
    if (chunk.type === 'SUBAGENT_ERROR') {
      const stopped = chunk.message === 'Stopped'
      note.status = 'error'
      note.error = {
        message: chunk.message,
        ...(chunk.code !== undefined && { code: chunk.code }),
      }
      await saveChild(id)
      await stores.runs?.update(id, {
        status: stopped ? 'aborted' : 'failed',
        finishedAt: Date.now(),
        ...(!stopped ? { error: { message: chunk.message } } : {}),
      })
      return
    }
    if (chunk.outcome?.type === 'suspended') {
      note.status = 'suspended'
      note.interruptIds = chunk.outcome.interruptIds ?? []
      await saveChild(id)
      await stores.runs?.update(id, { status: 'interrupted' })
      return
    }
    note.status = 'finished'
    await saveChild(id)
    await stores.runs?.update(id, {
      status: 'completed',
      finishedAt: Date.now(),
    })
  }

  /**
   * The usage patch for a run record. A resumed run keeps what its earlier
   * calls spent.
   */
  async function usagePatch(runId: string, usage: TokenUsage | undefined) {
    if (!usage || !stores.addUsage) return {}
    const current = await stores.runs?.get(runId)
    return { usage: stores.addUsage(current?.usage, usage) }
  }

  async function commitAnswers(
    runId: string,
    interruptIds?: ReadonlyArray<string>,
  ) {
    const entries = answered.get(runId) ?? []
    if (interruptIds === undefined) {
      answered.delete(runId)
    } else {
      const filter = new Set(interruptIds)
      const remaining = entries.filter(
        (entry) => !filter.has(entry.interruptId),
      )
      if (remaining.length > 0) answered.set(runId, remaining)
      else answered.delete(runId)
    }
    const targetEntries =
      interruptIds === undefined
        ? entries
        : entries.filter((entry) => interruptIds.includes(entry.interruptId))
    for (const entry of targetEntries) {
      if (entry.status === 'cancelled') {
        await stores.interrupts?.cancel(entry.interruptId)
      } else {
        await stores.interrupts?.resolve(entry.interruptId, entry.payload)
      }
    }
  }

  /** The notes a run fed. */
  function notesOf(runId: string) {
    return [...children].filter(([, note]) => note.runId === runId)
  }

  function forget(runId: string) {
    for (const [id] of notesOf(runId)) children.delete(id)
    parentSavedAt.delete(runId)
  }

  async function settleOpenChildren(
    runId: string,
    status: 'completed' | 'failed' | 'aborted',
    error?: { message: string },
  ) {
    for (const [subagentRunId] of notesOf(runId)) {
      await saveChild(subagentRunId)
      const current = await stores.runs?.get(subagentRunId)
      if (current && current.status !== 'running') continue
      await stores.runs?.update(subagentRunId, {
        status,
        finishedAt: Date.now(),
        ...(error ? { error } : {}),
      })
    }
  }

  /** Write the parent messages of this thread's routed children. */
  async function saveParents(threadId: string, stopReason?: 'error') {
    const runIds = new Set(
      [...children.values()]
        .filter((note) => note.threadId === threadId)
        .map((note) => note.parentRunId),
    )
    for (const runId of runIds) await saveParent(threadId, runId, stopReason)
  }

  return {
    loadChild,

    async start(input: {
      threadId: string
      runId: string
      messages: ReadonlyArray<UIMessage | ModelMessage>
      resume?: ReadonlyArray<RunAgentResumeItem>
    }) {
      // Gate routed turns on pending chat-owned interrupts just like main chat().
      if (stores.interrupts) {
        const ownedPending = (
          await stores.interrupts.listPending(input.threadId)
        ).filter(isChatOwnedPendingInterrupt)
        const first = ownedPending[0]
        if (first && !input.resume?.length) {
          throw new InterruptResumeValidationError([
            {
              scope: 'item',
              threadId: input.threadId,
              interruptedRunId: first.runId || input.runId,
              generation: 0,
              interruptId: first.interruptId,
              code: 'unknown-interrupt',
              message:
                'Thread has pending interrupts; resume is required before accepting new input.',
              source: 'client',
              retryable: false,
            },
            {
              scope: 'batch',
              threadId: input.threadId,
              interruptedRunId: first.runId || input.runId,
              generation: 0,
              interruptIds: ownedPending.map((record) => record.interruptId),
              code: 'incomplete-batch',
              message:
                'Resume entries must resolve or cancel the complete interrupt batch.',
              source: 'client',
              retryable: false,
            },
          ])
        }
      }
      const run = await stores.runs?.createOrResume({
        runId: input.runId,
        threadId: input.threadId,
        startedAt: Date.now(),
      })
      if (run && (run.status === 'interrupted' || run.status === 'failed')) {
        await stores.runs?.update(input.runId, { status: 'running' })
      }
      if (input.resume?.length) answered.set(input.runId, [...input.resume])
      const incoming = convertMessagesToModelMessages([...input.messages])
      const stored = await loadMessages(input.threadId)
      const merged = mergeStoredMessages(stored, incoming)
      await stores.messages.saveThread(
        input.threadId,
        keepSubagentRunIds(stored, merged),
      )
    },

    async loadMessages(input: { threadId: string }) {
      const stored = await loadMessages(input.threadId)
      const pending = stores.interrupts
        ? (await stores.interrupts.listPending(input.threadId)).filter(
            isChatOwnedPendingInterrupt,
          )
        : []
      const messages = await attachSubagentCards(
        modelMessagesToUIMessages(stored),
        stores.runs,
        stores.messages,
        input.threadId,
        pending,
      )
      const interruptedRunId = pending[0]?.runId
      return {
        messages,
        ...(interruptedRunId !== undefined && { interruptedRunId }),
      }
    },

    async chunk(input: {
      threadId: string
      runId: string
      /** Set when the chat that streams this chunk is a child itself. */
      subagentRunId?: string
      chunk: StreamChunk
    }) {
      const chunk = input.chunk
      if (chunk.type === 'TOOL_CALL_START') {
        calls.set(chunk.toolCallId, {
          name: chunk.toolCallName,
          args: '',
          runId: input.runId,
        })
      }
      if (chunk.type === 'TOOL_CALL_ARGS') {
        const call = calls.get(chunk.toolCallId)
        if (call) call.args += chunk.delta
      }
      if (chunk.type === 'TOOL_CALL_RESULT') calls.delete(chunk.toolCallId)
      if (chunk.type === 'SUBAGENT_STARTED') {
        await startChild(input, chunk)
        return
      }
      if (
        chunk.type === 'SUBAGENT_FINISHED' ||
        chunk.type === 'SUBAGENT_ERROR'
      ) {
        await settleChild(chunk)
        await saveParents(input.threadId)
        return
      }
      const subagentRunId = readSubagentRunId(chunk)
      if (!subagentRunId) return
      const notes = lineage(subagentRunId)
      if (notes.length === 0) return
      for (const note of notes) note.processor.processChunk(chunk)
      // A streaming child writes at most once per interval. Its terminal
      // event and the run's end always write.
      const now = Date.now()
      const note = notes[0]
      if (note && now - note.savedAt >= intervalMs) {
        await saveChild(subagentRunId)
      }
      if (
        chunk.type === 'TEXT_MESSAGE_CONTENT' &&
        now - (parentSavedAt.get(input.runId) ?? 0) >= intervalMs
      ) {
        parentSavedAt.set(input.runId, now)
        await saveParents(input.threadId)
      }
    },

    async suspend(input: {
      threadId: string
      runId: string
      interrupts: ReadonlyArray<Interrupt>
      interruptIds?: ReadonlyArray<string>
      usage?: TokenUsage
    }) {
      await commitAnswers(input.runId, input.interruptIds)
      await saveParents(input.threadId)
      for (const [subagentRunId] of notesOf(input.runId)) {
        await saveChild(subagentRunId)
      }
      for (const interrupt of input.interrupts) {
        await stores.interrupts?.create({
          interruptId: interrupt.id,
          runId: input.runId,
          threadId: input.threadId,
          requestedAt: Date.now(),
          payload: { ...interrupt },
        })
      }
      await stores.runs?.update(input.runId, {
        status: 'interrupted',
        ...(await usagePatch(input.runId, input.usage)),
      })
      forget(input.runId)
    },

    async finish(input: {
      threadId: string
      runId: string
      interruptIds?: ReadonlyArray<string>
      handoffToMain?: boolean
      usage?: TokenUsage
    }) {
      dropCalls(input.runId)
      await commitAnswers(input.runId, input.interruptIds)
      await saveParents(input.threadId)
      await settleOpenChildren(input.runId, 'completed')
      const usage = await usagePatch(input.runId, input.usage)
      if (!input.handoffToMain) {
        await stores.runs?.update(input.runId, {
          status: 'completed',
          finishedAt: Date.now(),
          ...usage,
        })
      } else if (usage.usage) {
        // Main chat() loads this and adds its own usage to it.
        await stores.runs?.update(input.runId, usage)
      }
      forget(input.runId)
    },

    async abort(input: {
      threadId: string
      runId: string
      error?: unknown
      usage?: TokenUsage
    }) {
      dropCalls(input.runId)
      const aborted =
        input.error instanceof Error && input.error.name === 'AbortError'
      const message =
        input.error instanceof Error ? input.error.message : 'Run failed'
      await settleOpenChildren(
        input.runId,
        aborted ? 'aborted' : 'failed',
        aborted ? undefined : { message },
      )
      await saveParents(input.threadId, aborted ? undefined : 'error')
      await stores.runs?.update(input.runId, {
        status: aborted ? 'aborted' : 'failed',
        finishedAt: Date.now(),
        ...(!aborted ? { error: { message } } : {}),
        ...(await usagePatch(input.runId, input.usage)),
      })
      answered.delete(input.runId)
      forget(input.runId)
    },
  }
}
