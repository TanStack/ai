import { describe, expect, it, vi } from 'vitest'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { uiMessagesToWire } from '../src/utilities/ag-ui-wire'
import { ev } from './test-utils'
import { EventType } from '../src/types'
import type {
  MessagePart,
  StreamChunk,
  SubagentFinishedEvent,
  SubagentStartedEvent,
  UIMessage,
} from '../src/types'

function attributed(chunk: StreamChunk, subagentRunId: string) {
  return { ...chunk, subagentRunId }
}

describe('StreamProcessor subagent parts', () => {
  it('nests attributed text under a type subagent part', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk({
      type: EventType.SUBAGENT_STARTED,
      subagentRunId: 'sub-1',
      name: 'researcher',
      description: 'Looks up facts',
      timestamp: Date.now(),
    })
    processor.processChunk(attributed(ev.textStart('child-msg'), 'sub-1'))
    processor.processChunk(
      attributed(ev.textContent('Paris', 'child-msg'), 'sub-1'),
    )
    processor.processChunk(attributed(ev.textEnd('child-msg'), 'sub-1'))
    processor.processChunk({
      type: EventType.SUBAGENT_FINISHED,
      subagentRunId: 'sub-1',
      timestamp: Date.now(),
    })
    processor.processChunk(ev.runFinished())

    const assistant = processor
      .getMessages()
      .find((message) => message.role === 'assistant')
    const part = assistant?.parts.find((entry) => entry.type === 'subagent')
    expect(part?.type).toBe('subagent')
    if (part?.type !== 'subagent') throw new Error('expected subagent part')
    expect(part.subagent.id).toBe('sub-1')
    expect(part.subagent.name).toBe('researcher')
    expect(part.subagent.status).toBe('finished')
    expect(part.subagent.messages[0]?.parts).toEqual([
      { type: 'text', content: 'Paris' },
    ])
  })

  it('keeps status error when SUBAGENT_FINISHED arrives after SUBAGENT_ERROR', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk({
      type: EventType.SUBAGENT_STARTED,
      subagentRunId: 'sub-1',
      name: 'researcher',
      timestamp: Date.now(),
    })
    processor.processChunk({
      type: EventType.SUBAGENT_ERROR,
      subagentRunId: 'sub-1',
      message: 'Stopped',
      timestamp: Date.now(),
    })
    processor.processChunk(attributed(ev.textStart('late-msg'), 'sub-1'))
    processor.processChunk(
      attributed(ev.textContent('late', 'late-msg'), 'sub-1'),
    )
    processor.processChunk({
      type: EventType.SUBAGENT_FINISHED,
      subagentRunId: 'sub-1',
      timestamp: Date.now(),
    })

    const assistant = processor
      .getMessages()
      .find((message) => message.role === 'assistant')
    const part = assistant?.parts.find((entry) => entry.type === 'subagent')
    expect(part?.type).toBe('subagent')
    if (part?.type !== 'subagent') throw new Error('expected subagent part')
    expect(part.subagent.status).toBe('error')
    expect(part.subagent.error).toEqual({ message: 'Stopped' })
    expect(part.subagent.messages).toEqual([])
  })

  it.each([
    [
      'TOOL_CALL_START',
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: 'child-tool',
        toolCallName: 'lookup',
      },
    ],
    [
      'TOOL_CALL_CHUNK',
      {
        type: EventType.TOOL_CALL_CHUNK,
        toolCallId: 'child-tool',
        toolCallName: 'lookup',
        delta: '{}',
      },
    ],
  ])(
    'routes an untagged result to the child that started the call with %s',
    (_, start) => {
      const processor = new StreamProcessor()
      processor.processChunk(ev.runStarted())
      processor.processChunk({
        type: EventType.SUBAGENT_STARTED,
        subagentRunId: 'sub-1',
        name: 'researcher',
        timestamp: Date.now(),
      })
      processor.processChunk(
        attributed({ ...start, timestamp: Date.now() } as StreamChunk, 'sub-1'),
      )
      processor.processChunk({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'child-tool',
        messageId: 'result-1',
        content: '"found"',
        timestamp: Date.now(),
      })

      const part = processor
        .getMessages()
        .flatMap((message) => message.parts)
        .find((entry) => entry.type === 'subagent')
      if (part?.type !== 'subagent') throw new Error('expected subagent part')
      expect(
        part.subagent.messages
          .flatMap((message) => message.parts)
          .find((entry) => entry.type === 'tool-call'),
      ).toMatchObject({ id: 'child-tool', output: 'found' })
    },
  )

  describe('an untagged chunk with no id', () => {
    const started = (subagentRunId: string) =>
      ({
        type: EventType.SUBAGENT_STARTED,
        subagentRunId,
        name: subagentRunId,
        timestamp: Date.now(),
      }) as StreamChunk
    const toolChunk = (fields: Record<string, unknown>) =>
      ({
        type: EventType.TOOL_CALL_CHUNK,
        timestamp: Date.now(),
        ...fields,
      }) as StreamChunk
    const partsOf = (messages: Array<UIMessage>): Array<MessagePart> =>
      messages
        .flatMap((message) => message.parts)
        .flatMap((part) =>
          part.type === 'subagent' ? partsOf(part.subagent.messages) : [part],
        )
    const toolCallsOf = (processor: StreamProcessor) =>
      partsOf(processor.getMessages()).flatMap((part) =>
        part.type === 'tool-call' ? [part.arguments] : [],
      )
    const run = (...chunks: Array<StreamChunk>) => {
      const processor = new StreamProcessor()
      for (const c of [ev.runStarted(), ...chunks]) processor.processChunk(c)
      return toolCallsOf(processor)
    }

    it('continues the only open stream of a child', () => {
      expect(
        run(
          started('sub-1'),
          attributed(
            toolChunk({
              toolCallId: 'tc-1',
              toolCallName: 'a',
              delta: '{"q":',
            }),
            'sub-1',
          ),
          toolChunk({ delta: '1}' }),
        ),
      ).toEqual(['{"q":1}'])
    })

    it('continues the only open stream of a nested child', () => {
      expect(
        run(
          started('sub-1'),
          { ...started('sub-2'), parentSubagentRunId: 'sub-1' } as StreamChunk,
          attributed(
            toolChunk({
              toolCallId: 'tc-2',
              toolCallName: 'b',
              delta: '{"q":',
            }),
            'sub-2',
          ),
          toolChunk({ delta: '2}' }),
        ),
      ).toEqual(['{"q":2}'])
    })

    it('continues the open stream of this processor first', () => {
      expect(
        run(
          started('sub-1'),
          toolChunk({ toolCallId: 'tc-p', toolCallName: 'p', delta: '{"p":' }),
          attributed(
            toolChunk({ toolCallId: 'tc-1', toolCallName: 'a', delta: '{}' }),
            'sub-1',
          ),
          toolChunk({ delta: '1}' }),
        ),
      ).toEqual(['{}', '{"p":1}'])
    })

    it('does not guess between two open child streams', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(
        run(
          started('sub-1'),
          started('sub-2'),
          attributed(
            toolChunk({ toolCallId: 'tc-1', toolCallName: 'a', delta: '{' }),
            'sub-1',
          ),
          attributed(
            toolChunk({ toolCallId: 'tc-2', toolCallName: 'b', delta: '{' }),
            'sub-2',
          ),
          toolChunk({ delta: '}' }),
        ),
      ).toEqual(['{', '{'])
      expect(warn).toHaveBeenCalledOnce()
      warn.mockRestore()
    })

    it('closes a child chunk stream when the run finishes', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const processor = new StreamProcessor()
      const text = (delta: string, messageId?: string) =>
        ({
          type: EventType.TEXT_MESSAGE_CHUNK,
          timestamp: Date.now(),
          ...(messageId !== undefined ? { messageId } : {}),
          delta,
        }) as StreamChunk
      for (const event of [
        ev.runStarted(),
        started('sub-1'),
        attributed(text('hi', 'c-1'), 'sub-1'),
        ev.runFinished(),
        text(' there'),
      ]) {
        processor.processChunk(event)
      }
      const contents = partsOf(processor.getMessages()).flatMap((part) =>
        part.type === 'text' ? [part.content] : [],
      )
      expect(contents).toEqual(['hi'])
      expect(warn).toHaveBeenCalledOnce()
      warn.mockRestore()
    })
  })

  it.each([EventType.SUBAGENT_FINISHED, EventType.SUBAGENT_ERROR])(
    'does not hand over a child tool_calls run at %s',
    (type) => {
      const onToolCall = vi.fn()
      const processor = new StreamProcessor({ events: { onToolCall } })
      processor.processChunk(ev.runStarted())
      processor.processChunk({
        type: EventType.SUBAGENT_STARTED,
        subagentRunId: 'sub-1',
        name: 'researcher',
        timestamp: Date.now(),
      })
      for (const chunk of [
        ev.runStarted('child-run'),
        ev.toolStart('tc-1', 'ping'),
        ev.toolArgs('tc-1', '{}'),
        ev.toolEnd('tc-1'),
        ev.runFinished('tool_calls', 'child-run'),
      ]) {
        processor.processChunk(attributed(chunk, 'sub-1'))
      }
      processor.processChunk({
        type,
        subagentRunId: 'sub-1',
        message: 'Stopped',
        timestamp: Date.now(),
      } as StreamChunk)

      expect(onToolCall).not.toHaveBeenCalled()
    },
  )
})

describe('StreamProcessor routed subagent host', () => {
  const started = (fields: Omit<Partial<SubagentStartedEvent>, 'type'> = {}) =>
    ({
      type: EventType.SUBAGENT_STARTED,
      subagentRunId: 'sub-1',
      name: 'researcher',
      timestamp: Date.now(),
      ...fields,
    }) satisfies SubagentStartedEvent
  /** A routed child's card: chat() names its message after the run and
   * puts the router plan on it. */
  const routed = (runId = 'run-1') =>
    started({
      parentMessageId: `assistant:${runId}`,
      metadata: {
        tanstack: { subagentPlan: { steps: [{ names: ['researcher'] }] } },
      },
    })
  const finished = () =>
    ({
      type: EventType.SUBAGENT_FINISHED,
      subagentRunId: 'sub-1',
      timestamp: Date.now(),
    }) satisfies SubagentFinishedEvent
  const assistants = (processor: StreamProcessor) =>
    processor
      .getMessages()
      .filter((message) => message.role === 'assistant')
      .map((message) => ({
        id: message.id,
        parts: message.parts.map((part) => part.type),
      }))

  it('names the card message with the parentMessageId of SUBAGENT_STARTED', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(routed())
    processor.processChunk(finished())
    processor.processChunk(ev.runFinished())
    processor.finalizeStream()

    expect(assistants(processor)).toEqual([
      { id: 'assistant:run-1', parts: ['subagent'] },
    ])
  })

  it("lets the parent's answer take over the named card message", () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(routed())
    processor.processChunk(finished())
    processor.processChunk(ev.textStart('answer'))
    processor.processChunk(ev.textContent('Done', 'answer'))
    processor.processChunk(ev.textEnd('answer'))
    processor.processChunk(ev.runFinished())
    processor.finalizeStream()

    expect(assistants(processor)).toEqual([
      { id: 'answer', parts: ['subagent', 'text'] },
    ])
  })

  it('puts a child that a tool call started on the message of that call', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(ev.stepStarted())
    processor.processChunk(ev.toolStart('call-1', 'researcher'))
    processor.processChunk(ev.toolArgs('call-1', '{}'))
    processor.processChunk(ev.toolEnd('call-1', 'researcher'))
    processor.processChunk(ev.stepFinished(''))
    processor.processChunk(started({ parentToolCallId: 'call-1' }))
    processor.processChunk(finished())
    processor.processChunk(ev.runFinished())
    processor.finalizeStream()

    expect(assistants(processor)).toEqual([
      { id: 'call-1', parts: ['tool-call', 'subagent'] },
    ])
  })

  it('names the run that started a card, or the child that started it', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-7'))
    processor.processChunk(started())
    processor.processChunk(
      started({ subagentRunId: 'sub-2', parentSubagentRunId: 'sub-1' }),
    )

    const card = processor
      .getMessages()
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'subagent')
    if (card?.type !== 'subagent') throw new Error('expected a card')
    expect(card.subagent.parentRunId).toBe('run-7')
    const nested = card.subagent.messages
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'subagent')
    if (nested?.type !== 'subagent') throw new Error('expected a nested card')
    expect(nested.subagent.parentRunId).toBe('sub-1')
  })

  it('keeps the cards on the host message when the answer is blank', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(routed())
    processor.processChunk(finished())
    processor.processChunk(ev.textStart('answer'))
    processor.processChunk(ev.textContent(' ', 'answer'))
    processor.processChunk(ev.textEnd('answer'))
    processor.processChunk(ev.runFinished())
    processor.finalizeStream()

    expect(assistants(processor)).toEqual([
      { id: 'assistant:run-1', parts: ['subagent'] },
    ])
    expect(
      processor.getMessages().find((m) => m.id === 'assistant:run-1')?.metadata,
    ).toBeUndefined()
  })

  it('keeps the host id when a routed child fails the run', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(routed())
    processor.processChunk({
      type: EventType.SUBAGENT_ERROR,
      subagentRunId: 'sub-1',
      message: 'researcher failed',
      timestamp: Date.now(),
    })
    processor.processChunk(ev.runError('researcher failed'))
    processor.finalizeStream()

    expect(assistants(processor)).toEqual([
      { id: 'assistant:run-1', parts: ['subagent'] },
    ])
  })

  it("keeps a tool call's card before the tool results after a snapshot", () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(ev.stepStarted())
    processor.processChunk({
      type: EventType.TOOL_CALL_START,
      toolCallId: 'call-1',
      toolCallName: 'researcher',
      parentMessageId: 'main-calls',
      timestamp: Date.now(),
    })
    processor.processChunk(ev.toolArgs('call-1', '{}'))
    processor.processChunk(ev.toolEnd('call-1', 'researcher'))
    processor.processChunk(ev.stepFinished(''))
    processor.processChunk(started({ parentToolCallId: 'call-1' }))
    processor.processChunk(finished())
    processor.processChunk({
      type: EventType.TOOL_CALL_RESULT,
      messageId: 'main-calls',
      toolCallId: 'call-1',
      content: '"done"',
      role: 'tool',
      timestamp: Date.now(),
    })
    // A run that waits sends the turn's rows again before its interrupt.
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [
        {
          id: 'main-calls',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'researcher', arguments: '{}' },
            },
          ],
        },
        {
          id: 'result-1',
          role: 'tool',
          toolCallId: 'call-1',
          content: '"done"',
        },
      ],
      timestamp: Date.now(),
    })

    expect(assistants(processor)).toEqual([
      { id: 'main-calls', parts: ['tool-call', 'subagent', 'tool-result'] },
    ])
  })

  it("keeps a handoff's cards first on main's answer after the snapshot of a run that waits", () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(routed())
    processor.processChunk(finished())
    processor.processChunk({
      type: EventType.TOOL_CALL_START,
      toolCallId: 'main-ask',
      toolCallName: 'approve',
      parentMessageId: 'main-answer',
      timestamp: Date.now(),
    })
    processor.processChunk(ev.toolArgs('main-ask', '{}'))
    processor.processChunk(ev.toolEnd('main-ask', 'approve'))
    // A run that waits sends its rows again before its interrupt. The stored
    // host row holds the children's text for the model.
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [
        {
          id: 'assistant:run-1',
          role: 'assistant',
          content: 'researcher:\ndone',
        },
        {
          id: 'main-answer',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'main-ask',
              type: 'function',
              function: { name: 'approve', arguments: '{}' },
            },
          ],
        },
      ],
      timestamp: Date.now(),
    })

    expect(assistants(processor)).toEqual([
      { id: 'main-answer', parts: ['subagent', 'tool-call'] },
    ])
  })

  it('drops the interrupts of a waiting card that ends with an error', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(routed())
    processor.processChunk({
      type: EventType.SUBAGENT_FINISHED,
      subagentRunId: 'sub-1',
      outcome: { type: 'suspended', interruptIds: ['approval_ask'] },
      timestamp: Date.now(),
    })
    processor.processChunk({
      type: EventType.SUBAGENT_ERROR,
      subagentRunId: 'sub-1',
      message: 'Stopped',
      timestamp: Date.now(),
    })

    const card = processor
      .getMessages()
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'subagent')
    if (card?.type !== 'subagent') throw new Error('expected a card')
    expect(card.subagent).toMatchObject({
      status: 'error',
      error: { message: 'Stopped' },
    })
    expect(card.subagent).not.toHaveProperty('interruptIds')
  })

  it('keeps the run of a card when a server echoes the chat', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-7'))
    processor.processChunk(routed('run-7'))
    processor.processChunk(finished())
    // A server sends the client's chat back while the run goes on.
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: uiMessagesToWire(processor.getMessages()),
      timestamp: Date.now(),
    })

    const card = processor
      .getMessages()
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'subagent')
    if (card?.type !== 'subagent') throw new Error('expected a card')
    expect(card.subagent).toMatchObject({ id: 'sub-1', parentRunId: 'run-7' })
  })

  it('keeps the cards in place of their text when a later snapshot holds the folded row', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-1'))
    processor.processChunk(routed())
    processor.processChunk(finished())
    processor.processChunk(ev.runFinished('stop', 'run-1'))
    processor.finalizeStream()
    // A second request ends on an interrupt. Its snapshot holds the first
    // run's row, where chat() folded the card into text for the model.
    processor.prepareAssistantMessage()
    processor.processChunk(ev.runStarted('run-2'))
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [
        {
          id: 'assistant:run-1',
          role: 'assistant',
          content: 'researcher:\ndone',
          metadata: { tanstack: { subagentText: ['researcher:\ndone'] } },
        },
      ],
      timestamp: Date.now(),
    })

    expect(assistants(processor)).toEqual([
      { id: 'assistant:run-1', parts: ['subagent'] },
    ])
  })

  it("keeps a handoff's cards on main's answer when a later request's snapshot holds the stored host row", () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-1'))
    processor.processChunk(routed())
    processor.processChunk(finished())
    processor.processChunk(ev.textStart('answer'))
    processor.processChunk(ev.textContent('Done', 'answer'))
    processor.processChunk(ev.textEnd('answer'))
    processor.processChunk(ev.runFinished('stop', 'run-1'))
    processor.finalizeStream()
    // The next request sends the stored thread. Its snapshot holds the
    // routed run's host row, whose text is for the model.
    processor.prepareAssistantMessage()
    processor.processChunk(ev.runStarted('run-2'))
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [
        {
          id: 'assistant:run-1',
          role: 'assistant',
          content: 'researcher:\ndone',
          metadata: {
            tanstack: { runId: 'run-1', subagentText: ['researcher:\ndone'] },
          },
        },
        { id: 'answer', role: 'assistant', content: 'Done' },
      ],
      timestamp: Date.now(),
    })

    expect(assistants(processor)).toEqual([
      { id: 'answer', parts: ['subagent', 'text'] },
    ])
  })

  it('names the run of a child that a later model call starts', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-7'))
    processor.processChunk(ev.toolStart('call-1', 'lookup'))
    processor.processChunk(ev.toolEnd('call-1', 'lookup'))
    // A tool turn ends with a RUN_FINISHED of its own; the run goes on.
    processor.processChunk(ev.runFinished('tool_calls', 'run-7'))
    processor.processChunk(ev.toolStart('call-2', 'researcher'))
    processor.processChunk(ev.toolEnd('call-2', 'researcher'))
    processor.processChunk(started({ parentToolCallId: 'call-2' }))

    const card = processor
      .getMessages()
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'subagent')
    if (card?.type !== 'subagent') throw new Error('expected a card')
    expect(card.subagent.parentRunId).toBe('run-7')
  })

  it("names the message a harness card opens after the call's thinking and tool call", () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-1'))
    // The adapter passes its child run through before the call's output.
    processor.processChunk(started())
    processor.processChunk(finished())
    for (const type of [
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
    ] as const)
      processor.processChunk({
        type,
        messageId: 'think-1',
        ...(type === EventType.REASONING_MESSAGE_START && {
          role: 'reasoning' as const,
        }),
        timestamp: Date.now(),
      } as StreamChunk)
    processor.processChunk({
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId: 'think-1',
      delta: 'Hmm',
      timestamp: Date.now(),
    })
    processor.processChunk({
      ...ev.toolStart('call-1', 'lookup'),
      parentMessageId: 'text-1',
    })
    processor.processChunk(ev.toolEnd('call-1', 'lookup'))

    // chat() stores the call's row as text-1: the card stays on it.
    expect(assistants(processor)).toEqual([
      { id: 'text-1', parts: ['subagent', 'thinking', 'tool-call'] },
    ])
  })

  it("names the message a harness card opens after the call's tool call with no parent", () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-1'))
    processor.processChunk(started())
    processor.processChunk(finished())
    processor.processChunk(ev.toolStart('ask-0', 'ask'))
    processor.processChunk(ev.toolEnd('ask-0', 'ask'))

    // chat() names a turn that no event names after its first tool call.
    expect(assistants(processor)).toEqual([
      { id: 'ask-0', parts: ['subagent', 'tool-call'] },
    ])
  })

  it('keeps the id the server gave a text message that a harness card joins before its text', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-1'))
    // The server names the call's message; the adapter passes its child
    // through before the first text.
    processor.processChunk(ev.textStart('text-1'))
    processor.processChunk(started())
    processor.processChunk(finished())
    processor.processChunk({
      ...ev.toolStart('ask-0', 'ask'),
      parentMessageId: 'text-1',
    })
    processor.processChunk(ev.toolEnd('ask-0', 'ask'))

    // Only the open placeholder takes the name of the call's first event.
    expect(assistants(processor)).toEqual([
      { id: 'text-1', parts: ['subagent', 'tool-call'] },
    ])
  })

  it('keeps the run open for a snapshot that comes between tool turns', () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted('run-7'))
    processor.processChunk(ev.toolStart('call-1', 'lookup'))
    processor.processChunk(ev.toolEnd('call-1', 'lookup'))
    processor.processChunk(ev.runFinished('tool_calls', 'run-7'))
    processor.processChunk({
      type: EventType.TOOL_CALL_RESULT,
      toolCallId: 'call-1',
      messageId: 'call-1',
      content: '"ok"',
      role: 'tool',
      timestamp: Date.now(),
    })
    // A server echoes the chat before the next model call of the run.
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: uiMessagesToWire(processor.getMessages()),
      timestamp: Date.now(),
    })
    processor.processChunk(ev.toolStart('call-2', 'researcher'))
    processor.processChunk(ev.toolEnd('call-2', 'researcher'))
    processor.processChunk(started({ parentToolCallId: 'call-2' }))

    const card = processor
      .getMessages()
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'subagent')
    if (card?.type !== 'subagent') throw new Error('expected a card')
    expect(card.subagent.parentRunId).toBe('run-7')
  })

  it('does not report a change when a card event changes nothing', () => {
    const onMessagesChange = vi.fn()
    const processor = new StreamProcessor({ events: { onMessagesChange } })
    processor.processChunk(ev.runStarted())
    processor.processChunk(started())
    processor.processChunk(finished())
    onMessagesChange.mockClear()

    processor.processChunk(finished())

    expect(onMessagesChange).not.toHaveBeenCalled()
  })

  it("keeps a placeholder with only thinking and a child's card open at STEP_FINISHED", () => {
    const processor = new StreamProcessor()
    processor.processChunk(ev.runStarted())
    processor.processChunk(ev.stepStarted())
    processor.processChunk({
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId: 'r-1',
      delta: 'Thinking',
      timestamp: Date.now(),
    } as StreamChunk)
    processor.processChunk(started())
    processor.processChunk(finished())
    processor.processChunk(ev.stepFinished(''))
    processor.processChunk(ev.textStart('answer'))
    processor.processChunk(ev.textContent('Done', 'answer'))
    processor.processChunk(ev.textEnd('answer'))
    processor.processChunk(ev.runFinished())
    processor.finalizeStream()

    expect(assistants(processor)).toEqual([
      { id: 'answer', parts: ['thinking', 'subagent', 'text'] },
    ])
  })
})
