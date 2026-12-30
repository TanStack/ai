import { CHUNK_PASS_THROUGH } from '@tanstack/ai/client'
import type { ChunkStrategy, StreamChunk } from '@tanstack/ai/client'
import type { UIMessage } from './types'

type CreateScheduler = NonNullable<ChunkStrategy['createScheduler']>

/** A text part that is not fully on screen yet. */
class PacedSegment {
  finished = false
  readonly scheduler: ReturnType<CreateScheduler>

  constructor(
    readonly messageId: string,
    /** Place among the text parts of the message. */
    readonly index: number,
    public full: string,
    public shown: string,
    createScheduler: CreateScheduler,
    onShow: () => void,
    /** The length of each text that was on screen. */
    readonly shownLengths = new Set<number>(),
  ) {
    this.scheduler = createScheduler((delta) => {
      this.shown += delta
      onShow()
    })
  }

  finish(): void {
    if (this.finished) return
    this.finished = true
    this.scheduler.finish()
  }

  wasOnScreen(text: string): boolean {
    return this.shownLengths.has(text.length) && startsWith(this.full, text)
  }
}

/**
 * Shows streamed text at the pace of a strategy's schedulers. It holds copies
 * for the screen only. The processor keeps the full text.
 */
export class TextPacer {
  private segments: Array<PacedSegment> = []
  private replay?: { messageId?: string; texts: Array<string> }
  private shorthandId?: string
  private updating = false

  constructor(
    private readonly createScheduler: CreateScheduler,
    private messages: Array<UIMessage>,
    private readonly onShow: (shown: Array<UIMessage>) => void,
  ) {}

  /**
   * Take the full messages, and return the ones to show now. Only text that a
   * text event adds is paced. Any other change shows at once.
   */
  update(messages: Array<UIMessage>, isTextEvent: boolean): Array<UIMessage> {
    const previous = this.messages
    this.messages = messages
    this.updating = true
    if (isTextEvent) this.pushNewText(previous)
    this.dropReplacedSegments()
    this.finishFollowedSegments()
    this.updating = false
    return this.getShown()
  }

  /**
   * Put the full text back into messages that the UI copied from the screen.
   * Text that the UI changed stays as it is.
   */
  restoreFullText(messages: Array<UIMessage>): Array<UIMessage> {
    return messages.map((message) =>
      withTexts(message, (text, index) => {
        const segment = this.findSegment(message.id, index)
        return segment?.wasOnScreen(text) ? segment.full : text
      }),
    )
  }

  /** A replay sends `message` again. Do not pace what was on screen before. */
  expectReplay(message: UIMessage, messageId?: string): void {
    this.replay = { messageId, texts: textsOf(message) }
  }

  /** The replay is over. Text that comes now is new. */
  endReplay(): void {
    this.replay = undefined
  }

  /** The processor expands shorthand ends internally, before the next event. */
  afterChunk(chunk: StreamChunk): void {
    if (chunk.type === 'TEXT_MESSAGE_CHUNK') {
      if (chunk.messageId === undefined || chunk.messageId === this.shorthandId)
        return
      if (this.shorthandId !== undefined) this.finish(this.shorthandId)
      this.shorthandId = chunk.messageId
      return
    }
    if (this.shorthandId !== undefined && !CHUNK_PASS_THROUGH.has(chunk.type)) {
      this.finish(this.shorthandId)
      this.shorthandId = undefined
    }
    if (chunk.type === 'TEXT_MESSAGE_END') this.finish(chunk.messageId)
    if (chunk.type === 'RUN_FINISHED' || chunk.type === 'RUN_ERROR')
      this.finish()
  }

  /**
   * No more text comes, for one message or for all. Let the schedulers show
   * what is left.
   */
  finish(messageId?: string): void {
    if (messageId === undefined) this.shorthandId = undefined
    for (const segment of this.segments) {
      if (messageId === undefined || segment.messageId === messageId) {
        segment.finish()
      }
    }
  }

  /** Stop pacing, and show the full text. */
  cancel(): void {
    this.shorthandId = undefined
    this.endReplay()
    if (this.segments.length === 0) return
    for (const segment of this.segments) segment.scheduler.cancel()
    this.segments = []
    this.onShow(this.messages)
  }

  private pushNewText(previous: Array<UIMessage>): void {
    const message = this.messages.findLast((m, i) => m !== previous[i])
    if (message?.parts.at(-1)?.type !== 'text') return

    const texts = textsOf(message)
    const index = texts.length - 1
    const full = texts[index] ?? ''
    const before = textAt(previous, message.id, index) ?? ''
    if (full === before || !startsWith(full, before)) return

    const current = this.findSegment(message.id, index)
    if (current && !current.finished) {
      current.full = full
      current.scheduler.push(full.slice(before.length))
      return
    }
    // A replay can use a new id and start with reasoning before the first text.
    if (this.replay) this.replay.messageId ??= message.id
    const replayed =
      this.replay?.messageId === message.id
        ? this.replay.texts[index]
        : undefined
    if (!current && replayed && startsWith(replayed, full)) return

    // More text can come after the end. A new scheduler takes over the rest.
    const shown =
      current?.shown ??
      (replayed && replayed.length > before.length && startsWith(full, replayed)
        ? replayed
        : before)
    current?.scheduler.cancel()
    const segment = new PacedSegment(
      message.id,
      index,
      full,
      shown,
      this.createScheduler,
      () => {
        if (!this.updating) this.onShow(this.getShown())
      },
      current?.shownLengths,
    )
    this.segments = [...this.segments.filter((s) => s !== current), segment]
    segment.scheduler.push(full.slice(shown.length))
  }

  private findSegment(
    messageId: string,
    index: number,
  ): PacedSegment | undefined {
    return this.segments.find(
      (s) => s.messageId === messageId && s.index === index,
    )
  }

  /** A snapshot, an edit, or a clear replaced the text. */
  private dropReplacedSegments(): void {
    this.segments = this.segments.filter((segment) => {
      const { messageId, index, full } = segment
      const isCurrent = textAt(this.messages, messageId, index) === full
      if (!isCurrent) segment.scheduler.cancel()
      return isCurrent
    })
  }

  /** A part after the text, such as a tool call, ends the segment. */
  private finishFollowedSegments(): void {
    for (const segment of this.segments) {
      const message = this.messages.find((m) => m.id === segment.messageId)
      if (message?.parts.at(-1)?.type !== 'text') segment.finish()
    }
  }

  private getShown(): Array<UIMessage> {
    this.segments = this.segments.filter(
      (s) => !s.finished || s.shown.length < s.full.length,
    )
    for (const s of this.segments) s.shownLengths.add(s.shown.length)
    return this.messages.map((message) =>
      withTexts(
        message,
        (text, index) => this.findSegment(message.id, index)?.shown ?? text,
      ),
    )
  }
}

/** `text.startsWith(prefix)` is about 15 times slower on a long answer. */
function startsWith(text: string, prefix: string): boolean {
  return text.slice(0, prefix.length) === prefix
}

function textsOf(message: UIMessage): Array<string> {
  return message.parts.flatMap((part) =>
    part.type === 'text' ? [part.content] : [],
  )
}

function textAt(
  messages: Array<UIMessage>,
  messageId: string,
  index: number,
): string | undefined {
  const message = messages.find((m) => m.id === messageId)
  return message && textsOf(message)[index]
}

/** The same object when no text changes, so the UI can skip it. */
function withTexts(
  message: UIMessage,
  textFor: (text: string, index: number) => string,
): UIMessage {
  let index = -1
  let changed = false
  const parts = message.parts.map((part) => {
    if (part.type !== 'text') return part
    index++
    const content = textFor(part.content, index)
    if (content === part.content) return part
    changed = true
    return { ...part, content }
  })
  return changed ? { ...message, parts } : message
}
