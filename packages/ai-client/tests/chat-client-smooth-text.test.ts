import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventType, SmoothStrategy } from '@tanstack/ai/client'
import { ChatClient } from '../src/chat-client'
import {
  createPushableSubscribeConnection,
  runFinishedChunk,
} from './test-utils'
import type { StreamChunk } from '@tanstack/ai/client'
import type { ChatClientOptions, UIMessage } from '../src/types'

const run = { runId: 'run-1', threadId: 'thread-1' }

const started: StreamChunk = { type: EventType.RUN_STARTED, ...run }
const finished = runFinishedChunk({ ...run, finishReason: 'stop' })
const text = (delta: string, messageId = 'msg-1'): StreamChunk => ({
  type: EventType.TEXT_MESSAGE_CONTENT,
  messageId,
  delta,
})
const textEnd: StreamChunk = {
  type: EventType.TEXT_MESSAGE_END,
  messageId: 'msg-1',
}
const toolCall: Array<StreamChunk> = [
  {
    type: EventType.TOOL_CALL_START,
    toolCallId: 'call-1',
    toolCallName: 'getWeather',
    parentMessageId: 'msg-1',
  },
  { type: EventType.TOOL_CALL_ARGS, toolCallId: 'call-1', delta: '{}' },
  { type: EventType.TOOL_CALL_END, toolCallId: 'call-1' },
]

/** The parts of the last message, in short form. */
function partsOf(messages: ReadonlyArray<UIMessage>): Array<string> {
  return (messages.at(-1)?.parts ?? []).map((part) =>
    part.type === 'text' ? part.content : `<${part.type}>`,
  )
}

async function startChat(options: Partial<ChatClientOptions> = {}) {
  const { connection, push } = createPushableSubscribeConnection()
  const screens: Array<string> = []
  const client = new ChatClient({
    ...run,
    streamProcessor: { chunkStrategy: new SmoothStrategy() },
    onMessagesChange: (messages) => screens.push(partsOf(messages).join('|')),
    ...options,
    connection,
  } as ChatClientOptions)
  const sent = client.sendMessage('Hi')
  const receive = async (...chunks: Array<StreamChunk>) => {
    push(...chunks)
    await vi.advanceTimersByTimeAsync(0)
  }
  await receive(started)
  screens.length = 0
  return {
    client,
    receive,
    screens,
    sent,
    onScreen: () => partsOf(client.getSnapshot().messages),
    full: () => partsOf(client.getMessages()),
  }
}

describe('ChatClient with SmoothStrategy', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows one delta word by word and keeps the full text in getMessages()', async () => {
    const { onScreen, full, receive, screens } = await startChat()

    await receive(text('one two three'))
    expect(onScreen()).toEqual(['one '])
    expect(full()).toEqual(['one two three'])
    // The new message, then one update for the text.
    expect(screens).toEqual(['', 'one '])

    await vi.advanceTimersByTimeAsync(10)
    expect(onScreen()).toEqual(['one two '])

    await receive(finished)
    await vi.advanceTimersByTimeAsync(10)
    expect(onScreen()).toEqual(['one two three'])
    expect(screens.filter((s, i) => s !== screens[i - 1])).toEqual([
      '',
      'one ',
      'one two ',
      'one two three',
    ])
  })

  it('finishes the display after the answer has ended', async () => {
    const onFinish = vi.fn()
    const { client, onScreen, receive, sent } = await startChat({ onFinish })

    await receive(text('one two three'), textEnd, finished)
    await sent

    expect(client.getSnapshot().status).toBe('ready')
    expect(partsOf([onFinish.mock.calls[0]?.[0]])).toEqual(['one two three'])
    expect(onScreen()).toEqual(['one '])
    await vi.runAllTimersAsync()
    expect(onScreen()).toEqual(['one two three'])
  })

  it('shows the last word at the end of the message, before the run ends', async () => {
    const { onScreen, receive } = await startChat()

    await receive(text('one two'))
    await vi.advanceTimersByTimeAsync(50)
    expect(onScreen()).toEqual(['one '])
    await receive(textEnd)
    await vi.advanceTimersByTimeAsync(10)
    expect(onScreen()).toEqual(['one two'])
  })

  it('finishes only the message that ended', async () => {
    const { client, receive } = await startChat()

    await receive(text('unfinishe', 'msg-1'), text('one two', 'msg-2'))
    await receive({ type: EventType.TEXT_MESSAGE_END, messageId: 'msg-2' })
    await vi.advanceTimersByTimeAsync(50)
    const [, first, second] = client.getSnapshot().messages
    expect(partsOf([first!])).toEqual([''])
    expect(partsOf([second!])).toEqual(['one two'])
  })

  it('finishes the previous shorthand message and leaves other text open', async () => {
    const { client, receive } = await startChat()
    await receive(
      text('open', 'other'),
      { type: EventType.TEXT_MESSAGE_CHUNK, messageId: 'a', delta: 'un' },
      { type: EventType.RAW, event: {} },
    )
    await vi.advanceTimersByTimeAsync(50)
    expect(partsOf(client.getSnapshot().messages)).toEqual([''])
    await receive(
      { type: EventType.TEXT_MESSAGE_CHUNK, delta: 'finished' },
      {
        type: EventType.TEXT_MESSAGE_CHUNK,
        messageId: 'b',
        delta: 'next word',
      },
    )
    await vi.advanceTimersByTimeAsync(50)
    expect(
      client
        .getSnapshot()
        .messages.slice(1)
        .map((m) => partsOf([m])),
    ).toEqual([[''], ['unfinished'], ['next ']])
  })

  it('ignores a late disconnect after a subscription restart', async () => {
    const replacement = createPushableSubscribeConnection()
    let endOld!: () => void
    const old = new Promise<void>((resolve) => {
      endOld = resolve
    })
    const client = new ChatClient({
      threadId: run.threadId,
      streamProcessor: { chunkStrategy: new SmoothStrategy() },
      connection: {
        ...replacement.connection,
        subscribe: vi
          .fn(replacement.connection.subscribe)
          .mockImplementationOnce(async function* () {
            await old
          }),
      },
    } as ChatClientOptions)
    client.subscribe()
    client.subscribe({ restart: true })
    replacement.push(text('unfinishe'))
    await vi.advanceTimersByTimeAsync(0)
    endOld()
    await vi.advanceTimersByTimeAsync(50)
    expect(partsOf(client.getSnapshot().messages)).toEqual([''])
    replacement.push(text('d word'))
    await vi.advanceTimersByTimeAsync(0)
    expect(partsOf(client.getSnapshot().messages)).toEqual(['unfinished '])
    client.unsubscribe()
  })

  it('does not finish a message when a subagent ends one with the same id', async () => {
    const { onScreen, receive } = await startChat()

    await receive(text('unfinishe'), {
      ...textEnd,
      metadata: { tanstack: { subagentRunId: 'child-1' } },
    } as StreamChunk)
    await vi.advanceTimersByTimeAsync(50)
    expect(onScreen()).toEqual([''])
  })

  it('waits for a complete word', async () => {
    const { onScreen, receive } = await startChat()

    await receive(text('unfinishe'))
    expect(onScreen()).toEqual([''])
    await receive(text('d word'))
    expect(onScreen()).toEqual(['unfinished '])
  })

  it('runs a tool call at once while the text before it still shows', async () => {
    const onChunk = vi.fn()
    const { onScreen, receive } = await startChat({ onChunk })

    await receive(text('one two three'), ...toolCall, text('four five'))
    expect(onChunk).toHaveBeenCalledTimes(6)
    expect(onScreen()).toEqual(['one ', '<tool-call>', 'four '])

    await vi.advanceTimersByTimeAsync(20)
    expect(onScreen()).toEqual(['one two three', '<tool-call>', 'four '])
    await receive(finished)
    await vi.runAllTimersAsync()
    expect(onScreen()).toEqual(['one two three', '<tool-call>', 'four five'])
  })

  it('shows the full text on stop and sends no later update', async () => {
    const { client, onScreen, receive, screens } = await startChat()

    await receive(text('one two three'))
    client.stop()
    expect(onScreen()).toEqual(['one two three'])

    screens.length = 0
    await vi.runAllTimersAsync()
    expect(screens).toEqual([])
  })

  it('stops the display when the messages are cleared', async () => {
    const { client, onScreen, receive, screens } = await startChat()

    await receive(text('one two three'), finished)
    client.clear()
    expect(onScreen()).toEqual([])

    screens.length = 0
    await vi.runAllTimersAsync()
    expect(screens).toEqual([])
  })

  it('shows the full text when the messages are replaced', async () => {
    const { client, onScreen, receive } = await startChat()

    await receive(text('one two three'), finished)
    client.setMessagesManually(
      client.getMessages().map((message) => ({
        ...message,
        parts: message.parts.map((part) =>
          part.type === 'text' ? { ...part, content: 'edited text' } : part,
        ),
      })),
    )
    expect(onScreen()).toEqual(['edited text'])
    await vi.runAllTimersAsync()
    expect(onScreen()).toEqual(['edited text'])
  })

  it('continues text that comes after its end event', async () => {
    const { onScreen, receive, screens } = await startChat()

    await receive(text('one two thr'), textEnd, text('ee four'), finished)
    await vi.runAllTimersAsync()
    expect(onScreen()).toEqual(['one two three four'])
    expect(new Set(screens)).toEqual(
      new Set(['', 'one ', 'one two ', 'one two three ', 'one two three four']),
    )
  })

  it('paces only the new text of a message that was on screen before', async () => {
    const { client, receive } = await startChat({
      initialMessages: [
        {
          id: 'msg-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'old text here' }],
        },
      ],
    })

    await receive(text(' and more'))
    expect(partsOf(client.getSnapshot().messages.slice(0, 1))).toEqual([
      'old text here and ',
    ])
  })

  it('saves the full text, not the text on screen', async () => {
    const setItem = vi.fn()
    const { receive } = await startChat({
      persistence: { getItem: () => null, setItem, removeItem: vi.fn() },
    } as Partial<ChatClientOptions>)

    await receive(text('one two three'), finished)
    const saved = JSON.stringify(setItem.mock.lastCall)
    expect(saved).toContain('one two three')
  })

  it('keeps the full text when the UI sets the messages it has on screen', async () => {
    const { client, full, onScreen, receive } = await startChat()

    await receive(text('one two three four'), textEnd, finished)
    client.setMessagesManually(client.getSnapshot().messages.slice(1))
    expect(client.getMessages()).toHaveLength(1)
    expect(full()).toEqual(['one two three four'])
    await vi.runAllTimersAsync()
    expect(onScreen()).toEqual(['one two three four'])
  })

  it.each(['one', ''])(
    'keeps the text when the UI shortens it to "%s" while it shows',
    async (content) => {
      const { client, full, receive } = await startChat()

      await receive(text('one two three'))
      client.setMessagesManually([
        { id: 'msg-1', role: 'assistant', parts: [{ type: 'text', content }] },
      ])
      expect(full()).toEqual([content])
    },
  )

  it('keeps the full text when the UI sets an older copy of the screen', async () => {
    const { client, full, receive } = await startChat()

    await receive(text('one two three'))
    const older = client.getSnapshot().messages
    await vi.advanceTimersByTimeAsync(10)
    client.setMessagesManually(older)
    expect(full()).toEqual(['one two three'])
  })

  it('keeps the full text when the UI sets a copy from before the end event', async () => {
    const { client, full, receive } = await startChat()

    await receive(text('one two three'))
    const older = client.getSnapshot().messages
    await receive(textEnd, text(' four five'))
    client.setMessagesManually(older)
    expect(full()).toEqual(['one two three four five'])
  })

  it('keeps a shorter text that the UI sets after the reply is complete', async () => {
    const { client, onScreen, receive } = await startChat()
    const shorten = (messages: ReadonlyArray<UIMessage>) =>
      messages.map((message) => ({
        ...message,
        parts: message.parts.map((part) =>
          part.type === 'text' ? { ...part, content: 'one' } : part,
        ),
      }))

    await receive(text('one two three'), textEnd, finished)
    await vi.runAllTimersAsync()
    client.setMessagesManually(shorten(client.getSnapshot().messages))
    expect(onScreen()).toEqual(['one'])
  })

  it('paces only the new text for a viewer, and completes it when the connection closes', async () => {
    const screens: Array<string> = []
    const client = new ChatClient({
      threadId: 'thread-1',
      streamProcessor: { chunkStrategy: new SmoothStrategy() },
      initialMessages: [
        {
          id: 'msg-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'one two' }],
        },
      ],
      onMessagesChange: (messages) => screens.push(partsOf(messages).join()),
      connection: {
        async *subscribe() {
          yield text(' three four')
        },
        send: async () => {},
      },
    } as ChatClientOptions)
    client.subscribe()

    await vi.runAllTimersAsync()
    expect(screens).toEqual(['one two three ', 'one two three four'])
  })

  it('shows the last word when a run ends without an end event', async () => {
    const { client, receive } = await startChat()
    client.stop()

    await receive(
      { type: EventType.RUN_STARTED, runId: 'run-2', threadId: 'thread-1' },
      { type: EventType.RUN_STARTED, runId: 'run-3', threadId: 'thread-1' },
      {
        type: EventType.TEXT_MESSAGE_CHUNK,
        messageId: 'msg-2',
        delta: 'one two',
      },
      runFinishedChunk({
        runId: 'run-2',
        threadId: 'thread-1',
        finishReason: 'stop',
      }),
    )
    await vi.runAllTimersAsync()
    expect(partsOf(client.getSnapshot().messages)).toEqual(['one two'])
  })

  it('does not pace a message that the app adds during an update', async () => {
    let added = false
    const { client, onScreen, receive } = await startChat({
      onMessagesChange: (messages) => {
        if (added || partsOf(messages)[0] !== 'one ') return
        added = true
        client.setMessagesManually([
          ...client.getMessages(),
          {
            id: 'note',
            role: 'user',
            parts: [{ type: 'text', content: 'a note' }],
          },
        ])
      },
    })

    await receive(text('one two three'))
    expect(onScreen()).toEqual(['a note'])
  })

  it('does not type the text again that a rejoin replays', async () => {
    const onScreen: Array<string> = []
    const answer = (content: string): UIMessage => ({
      id: 'msg-1',
      role: 'assistant',
      parts: [{ type: 'text', content }],
    })
    const client = new ChatClient({
      threadId: 'thread-1',
      streamProcessor: { chunkStrategy: new SmoothStrategy() },
      initialMessages: [answer('one two three')],
      initialResumeSnapshot: { resumeState: run },
      onMessagesChange: (messages) => {
        const shown = partsOf(messages)[0]
        if (shown !== undefined) onScreen.push(shown)
      },
      connection: {
        connect: async function* () {},
        async *joinRun() {
          yield started
          yield text('one ')
          yield text('two thr')
          yield text('ee four five')
          // The log ends without a RUN_FINISHED event.
        },
      },
    } as ChatClientOptions)
    client.attach()

    await vi.runAllTimersAsync()
    expect(onScreen.filter((s, i) => s && s !== onScreen[i - 1])).toEqual([
      'one ',
      'one two thr',
      'one two three four ',
      'one two three four five',
    ])
  })

  it('only skips pacing for the rebuilt message and matching text segment during rejoin', async () => {
    const client = new ChatClient({
      threadId: run.threadId,
      streamProcessor: { chunkStrategy: new SmoothStrategy() },
      initialMessages: [
        {
          id: 'hydrated',
          role: 'assistant',
          parts: [{ type: 'text', content: 'one two three' }],
        },
      ],
      initialResumeSnapshot: { resumeState: run },
      connection: {
        connect: async function* () {},
        async *joinRun() {
          yield started
          yield text('one two three')
          yield textEnd
          yield* toolCall
          yield text('one two')
          yield text('one two', 'msg-2')
          await new Promise((resolve) => setTimeout(resolve, 100))
        },
      },
    } as ChatClientOptions)
    client.attach()
    await vi.advanceTimersByTimeAsync(1)
    expect(client.getSnapshot().messages.map((m) => partsOf([m]))).toEqual([
      ['one two three', '<tool-call>', 'one '],
      ['one '],
    ])
    await vi.runAllTimersAsync()
  })

  it('paces a new answer that starts like the replayed one', async () => {
    const client = new ChatClient({
      threadId: 'thread-1',
      streamProcessor: { chunkStrategy: new SmoothStrategy() },
      initialMessages: [
        {
          id: 'msg-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'one two three' }],
        },
      ],
      initialResumeSnapshot: { resumeState: run },
      connection: {
        connect: async function* () {
          yield { type: EventType.RUN_STARTED, ...run, runId: 'run-2' }
          yield text('one two', 'msg-2')
          await new Promise((resolve) => setTimeout(resolve, 5))
        },
        async *joinRun() {
          yield started
          yield text('one two three')
          yield finished
        },
      },
    } as ChatClientOptions)
    client.attach()
    await vi.runAllTimersAsync()

    void client.sendMessage('Again')
    await vi.advanceTimersByTimeAsync(1)
    expect(partsOf(client.getSnapshot().messages)).toEqual(['one '])
    await vi.runAllTimersAsync()
  })

  it('does not ask shouldEmit when the strategy has a scheduler', async () => {
    const { full, onScreen, receive } = await startChat({
      streamProcessor: {
        chunkStrategy: Object.assign(new SmoothStrategy(), {
          shouldEmit: () => false,
        }),
      },
    })

    await receive(text('one two three'))
    expect(full()).toEqual(['one two three'])
    expect(onScreen()).toEqual(['one '])
  })

  it('uses shouldEmit when the strategy has no scheduler', async () => {
    const shouldEmit = vi.fn(() => true)
    const { onScreen, receive } = await startChat({
      streamProcessor: { chunkStrategy: { shouldEmit } },
    })

    await receive(text('one two three'))
    expect(shouldEmit).toHaveBeenCalledWith('one two three', 'one two three')
    expect(onScreen()).toEqual(['one two three'])
  })
})
