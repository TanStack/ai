/**
 * Stream Processor Types
 *
 * Unified types for stream processing used by both server and client.
 * The canonical chunk format is StreamChunk from @tanstack/ai types.
 */

import type {
  StreamChunk,
  ToolCall,
  ToolCallState,
  ToolResultState,
} from '../../../types'

// Re-export for backwards compatibility
export type { ToolCallState, ToolResultState }

/**
 * Internal state for a tool call being tracked
 */
export interface InternalToolCallState {
  id: string
  name: string
  arguments: string
  state: ToolCallState
  parsedArguments?: any
  index: number
  /** Provider-specific metadata that round-trips with the tool call
   * (e.g. Gemini's `thoughtSignature`). Untyped at this layer because
   * the stream processor is provider-agnostic; adapters narrow it
   * via their `TToolCallMetadata` generic. */
  metadata?: Record<string, unknown>
}

/**
 * Strategy for determining when to emit text updates
 */
export interface ChunkStrategy {
  /**
   * Called for each text chunk received
   * @param chunk - The new chunk of text (delta)
   * @param accumulated - All text accumulated so far
   * @returns true if an update should be emitted now
   */
  shouldEmit: (chunk: string, accumulated: string) => boolean

  /**
   * Optional: Reset strategy state (called when streaming starts)
   */
  reset?: () => void

  /**
   * Optional: Pace the text that `ChatClient` shows. The client then ignores
   * `shouldEmit` and `reset`, and creates one scheduler per text segment of a
   * message. Tool calls, requests, and persistence do not wait for it.
   * `StreamProcessor` on its own uses `shouldEmit`.
   * @param emitDelta - Adds text to the segment on screen
   */
  createScheduler?: (emitDelta: (delta: string) => void) => {
    /** Called with each new part of the segment. */
    push: (delta: string) => void
    /** The segment is complete. Emit the text that is left. */
    finish: () => void
    /** Clear timers and emit nothing more. */
    cancel: () => void
  }
}

/**
 * Per-message streaming state.
 * Tracks the accumulation of text, tool calls, and thinking content
 * for a single message in the stream.
 */
export interface MessageStreamState {
  id: string
  role: 'user' | 'assistant' | 'system'
  totalTextContent: string
  currentSegmentText: string
  lastEmittedText: string
  thinkingSteps: Map<string, string>
  thinkingStepSignatures: Map<string, string>
  thinkingStepOrder: Array<string>
  currentThinkingStepId: string | null
  toolCalls: Map<string, InternalToolCallState>
  toolCallOrder: Array<string>
  hasToolCallsSinceTextStart: boolean
  isComplete: boolean
}

/**
 * Result from processing a stream
 */
export interface ProcessorResult {
  content: string
  thinking?: string
  toolCalls?: Array<ToolCall>
  finishReason?: string | null
}

/**
 * Current state of the processor
 */
export interface ProcessorState {
  content: string
  thinking: string
  toolCalls: Map<string, InternalToolCallState>
  toolCallOrder: Array<string>
  finishReason: string | null
  done: boolean
}

/**
 * Recording format for replay testing
 */
export interface ChunkRecording {
  version: '1.0'
  timestamp: number
  model?: string
  provider?: string
  chunks: Array<{
    chunk: StreamChunk
    timestamp: number
    index: number
  }>
  result?: ProcessorResult
}
