/**
 * Built-in Chunk Strategies
 *
 * Strategies for controlling when text updates are emitted to the UI
 */

import type { ChunkStrategy } from './types'

/**
 * Immediate Strategy - emit on every chunk (default behavior)
 */
export class ImmediateStrategy implements ChunkStrategy {
  shouldEmit(_chunk: string, _accumulated: string): boolean {
    return true
  }
}

/**
 * Punctuation Strategy - emit when chunk contains punctuation
 * Useful for natural text flow in UI
 */
export class PunctuationStrategy implements ChunkStrategy {
  private readonly punctuation = /[.,!?;:\n]/

  shouldEmit(chunk: string, _accumulated: string): boolean {
    return this.punctuation.test(chunk)
  }
}

/**
 * Batch Strategy - emit every N chunks
 * Useful for reducing UI update frequency
 */
export class BatchStrategy implements ChunkStrategy {
  private chunkCount = 0

  constructor(private readonly batchSize: number = 5) {}

  shouldEmit(_chunk: string, _accumulated: string): boolean {
    this.chunkCount++
    if (this.chunkCount >= this.batchSize) {
      this.chunkCount = 0
      return true
    }
    return false
  }

  reset(): void {
    this.chunkCount = 0
  }
}

/**
 * Word Boundary Strategy - emit at word boundaries
 * Prevents cutting words in half
 */
export class WordBoundaryStrategy implements ChunkStrategy {
  shouldEmit(chunk: string, _accumulated: string): boolean {
    // Emit if chunk ends with whitespace
    return /\s$/.test(chunk)
  }
}

const COMPLETE_PIECE = {
  word: /^\s*\S+\s+/,
  line: /^[^\n]*\n+/,
}

/**
 * The part of `Intl.Segmenter` that `SmoothStrategy` uses. Spelled out because
 * `Intl.Segmenter` is missing from the types of a `lib` below ES2022.
 */
export interface TextSegmenter {
  segment: (text: string) => Iterable<{ segment: string }>
}

export interface SmoothStrategyOptions {
  /**
   * How to cut the text. `'word'` and `'line'` cut after white space and after
   * line breaks. Pass an `Intl.Segmenter` for a language that puts no spaces
   * between words, such as Japanese, Chinese or Thai.
   *
   * @default 'word'
   */
  chunking?: 'word' | 'line' | TextSegmenter
  /**
   * Time between two pieces of text, in milliseconds.
   *
   * @default 10
   */
  delayMs?: number
}

/**
 * Smooth Strategy - show text word by word or line by line at a steady pace
 * Useful when a provider sends large or irregular deltas
 */
export class SmoothStrategy implements ChunkStrategy {
  private readonly chunking: 'word' | 'line' | TextSegmenter
  private readonly delayMs: number

  constructor({ chunking = 'word', delayMs = 10 }: SmoothStrategyOptions = {}) {
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new Error(`Invalid delayMs: ${delayMs}. Must be 0 or more.`)
    }
    this.chunking = chunking
    this.delayMs = delayMs
  }

  shouldEmit(_chunk: string, _accumulated: string): boolean {
    return true
  }

  createScheduler(
    emitDelta: (delta: string) => void,
  ): ReturnType<NonNullable<ChunkStrategy['createScheduler']>> {
    let waiting = ''
    let finished = false
    let nextAt = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    const nextPiece = () =>
      this.completePiece(waiting) || (finished ? waiting : '')

    // A late timer (a background tab, a slow render) shows all pieces due by now.
    const emitDuePieces = () => {
      timer = undefined
      let due = ''
      let piece = nextPiece()
      for (const now = performance.now(); piece && nextAt <= now;) {
        due += piece
        waiting = waiting.slice(piece.length)
        nextAt += this.delayMs
        piece = nextPiece()
      }
      scheduleNextPiece()
      if (due) emitDelta(due)
    }

    const scheduleNextPiece = () => {
      if (timer !== undefined || !nextPiece()) return
      timer = setTimeout(emitDuePieces, nextAt - performance.now())
    }

    return {
      push: (delta) => {
        waiting += delta
        if (timer !== undefined) return
        nextAt = Math.max(nextAt, performance.now())
        emitDuePieces()
      },
      finish: () => {
        finished = true
        scheduleNextPiece()
      },
      cancel: () => {
        clearTimeout(timer)
        timer = undefined
        waiting = ''
      },
    }
  }

  /** The first piece of `text` that more text cannot change, or `''`. */
  private completePiece(text: string): string {
    if (typeof this.chunking === 'string') {
      return COMPLETE_PIECE[this.chunking].exec(text)?.[0] ?? ''
    }
    let first = ''
    for (const { segment } of this.chunking.segment(text)) {
      if (first) return first
      first = segment
    }
    return ''
  }
}

/**
 * Composite Strategy - combine multiple strategies (OR logic)
 * Emits if ANY strategy says to emit
 */
export class CompositeStrategy implements ChunkStrategy {
  constructor(private readonly strategies: Array<ChunkStrategy>) {}

  shouldEmit(chunk: string, accumulated: string): boolean {
    return this.strategies.some((s) => s.shouldEmit(chunk, accumulated))
  }

  reset(): void {
    this.strategies.forEach((s) => s.reset?.())
  }
}
