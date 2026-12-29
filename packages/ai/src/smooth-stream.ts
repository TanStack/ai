import { publishRunDetachedSignal, wasRunDetached } from './delivery-detach'
import {
  notifyRunDisconnected,
  publishRunDisconnectHandler,
} from './delivery-disconnect'
import { mergeMetadata } from './utilities/merge-metadata'
import type { StreamChunk, TextMessageContentEvent } from './types'

const DEFAULT_DELAY_MS = 10

/** Longest delay `setTimeout` accepts. It fires at once on a longer one. */
const MAX_DELAY_MS = 2_147_483_647

/** Sticky, so a large delta without a space or a line break is scanned once. */
const COMPLETE_PIECES = {
  word: /\s*\S+\s+/gy,
  line: /[^\n]*\n+/gy,
}

const DONE: IteratorReturnResult<undefined> = { done: true, value: undefined }

/**
 * The part of `Intl.Segmenter` that `smoothStream` uses. Spelled out because
 * `Intl.Segmenter` is missing from the types of a `lib` below ES2022.
 */
export interface TextSegmenter {
  segment: (text: string) => Iterable<{ segment: string }>
}

export interface SmoothStreamOptions {
  /**
   * How to cut the text. `'word'` and `'line'` cut after white space and after
   * line breaks. Pass an `Intl.Segmenter` for a language that puts no spaces
   * between words, such as Japanese, Chinese or Thai.
   *
   * @default 'word'
   */
  chunking?: 'word' | 'line' | TextSegmenter
  /**
   * Pause after each piece of text, in milliseconds. `0` cuts the text and does
   * not pause.
   *
   * @default 10
   */
  delayMs?: number
}

/**
 * Even out the text of a stream: large or irregular deltas become words or
 * lines, with a short pause after each one. Every other event passes through
 * unchanged and in order.
 *
 * Do not wrap a sandbox run that another process can take over. A takeover
 * compares the durable log with the original deltas.
 *
 * @example
 * ```ts
 * const stream = chat({ adapter, messages, threadId })
 * return toServerSentEventsResponse(smoothStream(stream, { delayMs: 20 }))
 * ```
 */
export function smoothStream(
  stream: AsyncIterable<StreamChunk>,
  options: SmoothStreamOptions = {},
): AsyncIterable<StreamChunk> {
  const chunking = options.chunking ?? 'word'
  const delayMs = resolveDelayMs(options.delayMs)
  const smoothed: AsyncIterable<StreamChunk> = {
    [Symbol.asyncIterator]: () =>
      smoothIterator(stream[Symbol.asyncIterator](), chunking, delayMs),
  }
  // A durable response asks the run about a disconnect through the stream object.
  publishRunDetachedSignal(smoothed, () => wasRunDetached(stream))
  publishRunDisconnectHandler(smoothed, () => notifyRunDisconnected(stream))
  return smoothed
}

function resolveDelayMs(delayMs = DEFAULT_DELAY_MS): number {
  if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS) {
    throw new Error(
      `Invalid delayMs: ${delayMs}. Must be a number from 0 to ${MAX_DELAY_MS}.`,
    )
  }
  return delayMs
}

/**
 * Wrap the generator so that `return()` works during a pause. A generator alone
 * runs `return()` only after the pause.
 */
function smoothIterator(
  source: AsyncIterator<StreamChunk>,
  chunking: NonNullable<SmoothStreamOptions['chunking']>,
  delayMs: number,
): AsyncIterator<StreamChunk> {
  const pause = createPause(delayMs)
  const chunks = smoothChunks(source, chunking, pause.wait)
  let stopped = false

  return {
    async next() {
      const result = stopped ? DONE : await chunks.next()
      return stopped ? DONE : result
    },
    async return() {
      stopped = true
      pause.end()
      await source.return?.()
      return DONE
    },
  }
}

function createPause(delayMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let resume: (() => void) | undefined
  let ended = false

  return {
    async wait() {
      if (ended || delayMs === 0) return
      await new Promise<void>((resolve) => {
        resume = resolve
        timer = setTimeout(resolve, delayMs)
      })
    },
    end() {
      ended = true
      clearTimeout(timer)
      resume?.()
    },
  }
}

async function* smoothChunks(
  source: AsyncIterator<StreamChunk>,
  chunking: NonNullable<SmoothStreamOptions['chunking']>,
  pause: () => Promise<void>,
): AsyncGenerator<StreamChunk> {
  // The end of the text so far, which can be half a word.
  let rest: TextMessageContentEvent | undefined

  try {
    for (;;) {
      const { done, value: chunk } = await source.next()
      if (done) break

      if (rest && !continuesText(rest, chunk)) {
        yield rest
        rest = undefined
      }
      if (!hasText(chunk)) {
        yield chunk
        continue
      }

      const text = rest ? joinText(rest, chunk) : chunk
      let sentLength = 0
      for (const piece of completePieces(text.delta, chunking)) {
        yield { ...text, delta: piece }
        sentLength += piece.length
        await pause()
      }
      rest =
        sentLength < text.delta.length
          ? { ...text, delta: text.delta.slice(sentLength) }
          : undefined
    }
  } catch (error) {
    if (rest) yield rest
    throw error
  }
  if (rest) yield rest
}

function hasText(chunk: StreamChunk): chunk is TextMessageContentEvent {
  return chunk.type === 'TEXT_MESSAGE_CONTENT' && chunk.delta !== ''
}

function continuesText(
  rest: TextMessageContentEvent,
  chunk: StreamChunk,
): boolean {
  return hasText(chunk) && chunk.messageId === rest.messageId
}

function joinText(
  rest: TextMessageContentEvent,
  chunk: TextMessageContentEvent,
): TextMessageContentEvent {
  const metadata = mergeMetadata(rest.metadata, chunk.metadata)
  return {
    ...rest,
    ...chunk,
    delta: rest.delta + chunk.delta,
    ...(metadata && { metadata }),
  }
}

/** Cut `text`. The end that more text can still change is left out. */
function completePieces(
  text: string,
  chunking: NonNullable<SmoothStreamOptions['chunking']>,
): Array<string> {
  if (typeof chunking === 'string') {
    return text.match(COMPLETE_PIECES[chunking]) ?? []
  }
  return Array.from(chunking.segment(text), ({ segment }) => segment).slice(
    0,
    -1,
  )
}
