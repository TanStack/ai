import type {
  ChatMiddleware,
  ChatMiddlewareContext,
} from '../activities/chat/middleware/types'
import type { StreamChunk } from '../types'
import type { AdapterYieldChunk } from '../utilities/adapter-yield-chunk'

/**
 * A content guard rule — either a regex pattern with replacement, or a transform function.
 */
export type ContentGuardRule =
  | { pattern: RegExp; replacement: string }
  | { fn: (text: string) => string }

/**
 * Information passed to the onFiltered callback.
 */
export interface ContentFilteredInfo {
  /** The message ID being filtered */
  messageId: string
  /** The original text before filtering */
  original: string
  /** The filtered text after rules applied */
  filtered: string
  /** Which strategy was used */
  strategy: 'delta' | 'buffered'
}

/**
 * Options for the content guard middleware.
 */
export interface ContentGuardMiddlewareOptions {
  /**
   * Rules to apply to text content. Each rule is either a regex pattern
   * with a replacement string, or a custom transform function.
   * Rules are applied in order. Each rule receives the output of the previous.
   */
  rules: Array<ContentGuardRule>

  /**
   * Matching strategy:
   * - 'delta': Apply rules to each delta as it arrives. Fast, real-time,
   *   but patterns spanning chunk boundaries may be missed.
   * - 'buffered': Accumulate content and apply rules to settled portions,
   *   holding back a look-behind buffer to catch cross-boundary patterns.
   *
   * @default 'buffered'
   */
  strategy?: 'delta' | 'buffered'

  /**
   * Number of characters to hold back before emitting (buffered strategy only).
   * Should be at least as long as the longest pattern you expect to match.
   * Buffer is flushed when the stream ends.
   *
   * @default 50
   */
  bufferSize?: number

  /**
   * If true, drop the entire chunk when any rule changes the content.
   * @default false
   */
  blockOnMatch?: boolean

  /**
   * Callback when content is filtered by any rule.
   */
  onFiltered?: (info: ContentFilteredInfo) => void
}

/**
 * Apply all rules to a string, returning the transformed result.
 */
function applyRules(text: string, rules: Array<ContentGuardRule>): string {
  let result = text
  for (const rule of rules) {
    if ('pattern' in rule) {
      result = result.replace(rule.pattern, rule.replacement)
    } else {
      result = rule.fn(result)
    }
  }
  return result
}

/**
 * Creates a middleware that filters or transforms streamed text content.
 *
 * @example
 * ```ts
 * import { contentGuardMiddleware } from '@tanstack/ai/middlewares'
 *
 * const guard = contentGuardMiddleware({
 *   rules: [
 *     { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[SSN REDACTED]' },
 *   ],
 *   strategy: 'buffered',
 * })
 * ```
 */
export function contentGuardMiddleware(
  options: ContentGuardMiddlewareOptions,
): ChatMiddleware {
  const {
    rules,
    strategy = 'buffered',
    bufferSize = 50,
    blockOnMatch = false,
    onFiltered,
  } = options

  if (strategy === 'delta') {
    return createDeltaStrategy(rules, blockOnMatch, onFiltered)
  }
  return createBufferedStrategy(rules, bufferSize, blockOnMatch, onFiltered)
}

function createDeltaStrategy(
  rules: Array<ContentGuardRule>,
  blockOnMatch: boolean,
  onFiltered?: (info: ContentFilteredInfo) => void,
): ChatMiddleware {
  return {
    name: 'content-guard',

    onChunk(_ctx: ChatMiddlewareContext, chunk: StreamChunk) {
      if (chunk.type !== 'TEXT_MESSAGE_CONTENT') return

      const original = chunk.delta
      const filtered = applyRules(original, rules)

      if (filtered === original) {
        if (!('content' in chunk)) return // unchanged, pass through

        // Drop the adapter-era content field so redacted or blocked text from
        // earlier chunks cannot leak through unchanged chunks.
        const { content: _strippedContent, ...rest } = chunk as Extract<
          AdapterYieldChunk,
          { type: 'TEXT_MESSAGE_CONTENT' }
        >
        void _strippedContent
        return rest
      }

      if (onFiltered) {
        onFiltered({
          messageId: chunk.messageId,
          original,
          filtered,
          strategy: 'delta',
        })
      }

      if (blockOnMatch) return null // drop chunk

      // Drop the adapter-era content field; the replacement event carries only
      // the filtered delta.
      const { content: _strippedContent, ...rest } = chunk as Extract<
        AdapterYieldChunk,
        { type: 'TEXT_MESSAGE_CONTENT' }
      >
      void _strippedContent
      return {
        ...rest,
        delta: filtered,
      }
    },
  }
}

interface BufferedGuardState {
  /** Original text still in this message. Replacements are not written back. */
  pendingRaw: string
  /** How much of the filtered text has already been sent. */
  emitted: number
  lastMessageId: string
  blocked: boolean
}

function createBufferedStrategy(
  rules: Array<ContentGuardRule>,
  bufferSize: number,
  blockOnMatch: boolean,
  onFiltered?: (info: ContentFilteredInfo) => void,
): ChatMiddleware {
  const states = new WeakMap<ChatMiddlewareContext, BufferedGuardState>()

  function getState(ctx: ChatMiddlewareContext): BufferedGuardState {
    let state = states.get(ctx)
    if (!state) {
      state = { pendingRaw: '', emitted: 0, lastMessageId: '', blocked: false }
      states.set(ctx, state)
    }
    return state
  }

  function resetState(state: BufferedGuardState) {
    state.pendingRaw = ''
    state.emitted = 0
    state.lastMessageId = ''
    state.blocked = false
  }

  function flushBuffer(state: BufferedGuardState): StreamChunk | null {
    if (state.blocked) {
      resetState(state)
      return null
    }
    if (state.pendingRaw.length === 0) return null

    const filtered = applyRules(state.pendingRaw, rules)

    if (blockOnMatch && filtered !== state.pendingRaw) {
      if (onFiltered) {
        onFiltered({
          messageId: state.lastMessageId,
          original: state.pendingRaw,
          filtered,
          strategy: 'buffered',
        })
      }
      resetState(state)
      return null
    }

    const remaining = filtered.slice(state.emitted)
    if (remaining.length > 0) {
      if (filtered !== state.pendingRaw && onFiltered) {
        onFiltered({
          messageId: state.lastMessageId,
          original: state.pendingRaw,
          filtered,
          strategy: 'buffered',
        })
      }

      const flushed = {
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: state.lastMessageId,
        delta: remaining,
        timestamp: Date.now(),
      } as StreamChunk

      resetState(state)
      return flushed
    }

    resetState(state)
    return null
  }

  return {
    name: 'content-guard',

    onStart(ctx: ChatMiddlewareContext) {
      resetState(getState(ctx))
    },

    onChunk(ctx: ChatMiddlewareContext, chunk: StreamChunk) {
      const state = getState(ctx)

      // Flush buffer on stream end events
      if (chunk.type === 'TEXT_MESSAGE_END' || chunk.type === 'RUN_FINISHED') {
        const flushed = flushBuffer(state)
        if (flushed) return [flushed, chunk]
        return // pass through end event
      }

      if (chunk.type !== 'TEXT_MESSAGE_CONTENT') return // pass through

      // Flush buffer on message boundary change
      const pending: Array<StreamChunk> = []
      if (state.lastMessageId && chunk.messageId !== state.lastMessageId) {
        const flushed = flushBuffer(state)
        if (flushed) pending.push(flushed)
      }

      if (state.blocked) {
        return pending.length > 0 ? pending : null
      }

      state.pendingRaw += chunk.delta
      state.lastMessageId = chunk.messageId

      // Rules see the original text. `emitted` is the filtered prefix already sent.
      const filtered = applyRules(state.pendingRaw, rules)

      if (blockOnMatch && filtered !== state.pendingRaw) {
        if (onFiltered) {
          onFiltered({
            messageId: chunk.messageId,
            original: state.pendingRaw,
            filtered,
            strategy: 'buffered',
          })
        }
        state.blocked = true
        state.pendingRaw = ''
        state.emitted = 0
        return pending.length > 0 ? pending : null
      }

      const safeEnd = Math.max(0, filtered.length - bufferSize)
      if (safeEnd <= state.emitted) {
        return pending.length > 0 ? pending : null
      }

      const newDelta = filtered.slice(state.emitted, safeEnd)
      if (filtered !== state.pendingRaw && onFiltered) {
        onFiltered({
          messageId: chunk.messageId,
          original: state.pendingRaw,
          filtered,
          strategy: 'buffered',
        })
      }

      state.emitted = safeEnd

      const { content: _strippedContent, ...rest } = chunk as Extract<
        AdapterYieldChunk,
        { type: 'TEXT_MESSAGE_CONTENT' }
      >
      void _strippedContent
      const emitChunk = {
        ...rest,
        delta: newDelta,
      } as StreamChunk

      const wasEmpty = pending.length === 0
      pending.push(emitChunk)
      return wasEmpty ? emitChunk : pending
    },
  }
}
