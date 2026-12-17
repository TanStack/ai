import { getChunkRunId } from './connection-adapters'
import type { StreamChunk } from '@tanstack/ai/client'
import type { UIMessage } from './types'

function getChunkToolCallId(chunk: StreamChunk): string | undefined {
  return 'toolCallId' in chunk && typeof chunk.toolCallId === 'string'
    ? chunk.toolCallId
    : undefined
}

function getChunkMessageId(chunk: StreamChunk): string | undefined {
  return 'messageId' in chunk && typeof chunk.messageId === 'string'
    ? chunk.messageId
    : undefined
}

function getChunkParentMessageId(chunk: StreamChunk): string | undefined {
  return 'parentMessageId' in chunk && typeof chunk.parentMessageId === 'string'
    ? chunk.parentMessageId
    : undefined
}

const MAX_CLEARED_IDS = 4096

function boundedSetAdd(set: Set<string>, value: string): void {
  if (set.size >= MAX_CLEARED_IDS && !set.has(value)) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
  set.add(value)
}

/** Tracks stream chunks that must be ignored after the owning chat is cleared. */
export class ClearedStreamTracker {
  private readonly clearedMessageIds = new Set<string>()
  private readonly clearedRunIds = new Set<string>()
  private readonly ignoredActiveRunIds = new Set<string>()
  private readonly clearedToolCallIds = new Set<string>()
  private readonly messageIdsByRun = new Map<string, Set<string>>()
  private readonly toolCallIdsByRun = new Map<string, Set<string>>()
  // Runs that started after the last clear. Their chunks always apply.
  private readonly liveRunIds = new Set<string>()
  private currentRunlessRunId: string | null = null

  snapshotClear(context: {
    messages: Array<UIMessage>
    activeRunIds: Set<string>
    currentRunId: string | null
  }): void {
    this.liveRunIds.clear()
    for (const message of context.messages) {
      boundedSetAdd(this.clearedMessageIds, message.id)
    }
    for (const runId of context.activeRunIds) {
      boundedSetAdd(this.clearedRunIds, runId)
      this.ignoredActiveRunIds.add(runId)
    }
    if (context.currentRunId) {
      boundedSetAdd(this.clearedRunIds, context.currentRunId)
      this.ignoredActiveRunIds.add(context.currentRunId)
    }
  }

  shouldIgnoreChunk(chunk: StreamChunk): boolean {
    if (
      this.clearedRunIds.size === 0 &&
      this.ignoredActiveRunIds.size === 0 &&
      this.currentRunlessRunId === null &&
      this.clearedToolCallIds.size === 0 &&
      this.clearedMessageIds.size === 0
    ) {
      return false
    }

    const runId = getChunkRunId(chunk)
    if (runId && this.clearedRunIds.has(runId)) {
      if (chunk.type === 'RUN_STARTED') {
        this.ignoredActiveRunIds.add(runId)
        this.currentRunlessRunId = runId
      }
      this.markIgnoredChunkIds(chunk, runId)
      return true
    }

    if (runId && this.ignoredActiveRunIds.has(runId)) {
      this.markIgnoredChunkIds(chunk, runId)
      return true
    }

    if (this.isRunlessChunkFromIgnoredRun(chunk)) {
      this.markIgnoredChunkIds(chunk, this.currentRunlessRunId ?? undefined)
      return true
    }

    // A live run can reuse a message or tool call id of an ignored run.
    if (runId && this.liveRunIds.has(runId)) {
      return false
    }

    const toolCallId = getChunkToolCallId(chunk)
    if (toolCallId && this.clearedToolCallIds.has(toolCallId)) {
      return true
    }

    const parentMessageId = getChunkParentMessageId(chunk)
    if (parentMessageId && this.clearedMessageIds.has(parentMessageId)) {
      if (toolCallId) {
        boundedSetAdd(this.clearedToolCallIds, toolCallId)
      }
      return true
    }

    const messageId = getChunkMessageId(chunk)
    return Boolean(messageId && this.clearedMessageIds.has(messageId))
  }

  onRunStarted(runId: string): void {
    this.liveRunIds.add(runId)
    this.currentRunlessRunId = runId
  }

  onRunSettled(runId: string): void {
    this.liveRunIds.delete(runId)
    this.ignoredActiveRunIds.delete(runId)
    this.clearedRunIds.delete(runId)
    const runMsgIds = this.messageIdsByRun.get(runId)
    if (runMsgIds) {
      this.messageIdsByRun.delete(runId)
      for (const msgId of runMsgIds) {
        this.clearedMessageIds.delete(msgId)
      }
    }
    const runToolIds = this.toolCallIdsByRun.get(runId)
    if (runToolIds) {
      this.toolCallIdsByRun.delete(runId)
      for (const tcId of runToolIds) {
        this.clearedToolCallIds.delete(tcId)
      }
    }
    if (this.currentRunlessRunId === runId) {
      this.currentRunlessRunId =
        this.ignoredActiveRunIds.values().next().value ?? null
    }
  }

  onSessionRunError(): void {
    this.ignoredActiveRunIds.clear()
    this.currentRunlessRunId = null
    this.messageIdsByRun.clear()
    this.toolCallIdsByRun.clear()
  }

  resetActiveRuns(): void {
    this.ignoredActiveRunIds.clear()
    this.currentRunlessRunId = null
  }

  takeRunlessRunId(): string | null {
    const runId = this.currentRunlessRunId
    if (!runId) return null
    this.ignoredActiveRunIds.delete(runId)
    this.clearedRunIds.delete(runId)
    this.messageIdsByRun.delete(runId)
    this.toolCallIdsByRun.delete(runId)
    this.currentRunlessRunId =
      this.ignoredActiveRunIds.values().next().value ?? null
    return runId
  }

  private markIgnoredChunkIds(chunk: StreamChunk, runId?: string): void {
    const messageId = getChunkMessageId(chunk)
    if (messageId) {
      boundedSetAdd(this.clearedMessageIds, messageId)
      if (runId) {
        let bucket = this.messageIdsByRun.get(runId)
        if (!bucket) {
          bucket = new Set()
          this.messageIdsByRun.set(runId, bucket)
        }
        bucket.add(messageId)
      }
    }
    const toolCallId = getChunkToolCallId(chunk)
    if (toolCallId) {
      boundedSetAdd(this.clearedToolCallIds, toolCallId)
      if (runId) {
        let bucket = this.toolCallIdsByRun.get(runId)
        if (!bucket) {
          bucket = new Set()
          this.toolCallIdsByRun.set(runId, bucket)
        }
        bucket.add(toolCallId)
      }
    }
  }

  private isRunlessChunkFromIgnoredRun(chunk: StreamChunk): boolean {
    const runId = getChunkRunId(chunk)
    if (runId || !this.currentRunlessRunId) return false
    if (
      !this.ignoredActiveRunIds.has(this.currentRunlessRunId) &&
      !this.clearedRunIds.has(this.currentRunlessRunId)
    ) {
      return false
    }
    return (
      chunk.type === 'TEXT_MESSAGE_START' ||
      chunk.type === 'TEXT_MESSAGE_CONTENT' ||
      chunk.type === 'TEXT_MESSAGE_CHUNK' ||
      chunk.type === 'TOOL_CALL_START' ||
      chunk.type === 'TOOL_CALL_ARGS' ||
      chunk.type === 'TOOL_CALL_END' ||
      chunk.type === 'TOOL_CALL_RESULT' ||
      chunk.type === 'TOOL_CALL_CHUNK' ||
      chunk.type === 'MESSAGES_SNAPSHOT' ||
      chunk.type === 'RUN_ERROR'
    )
  }
}
