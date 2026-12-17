/**
 * This oracle owns the live side of native subagents: the one run that a
 * routed or tool-started child stays inside, the parent's `onFinish`, where
 * the children's cards show, and the named text that the parent's model
 * history gets. It owns `runRoutedSubagents` in `index.ts`, the card paths
 * of `processor.ts` (`handleSubagentStartedEvent`, `restoreBlankCardHosts`)
 * and `convertMessagesToModelMessages` for the history text.
 *
 * ```ts
 * chat({ agents: [router, child], … })          // → one RUN_STARTED, one final RUN_FINISHED
 * chat({ agents, middleware: [{ onFinish }] })  // → onFinish runs once
 * processor.getMessages()                       // → the cards on one assistant message, each with its parentRunId
 * chat({ messages: answered chat }) → history   // → each routed child's text under its name
 * ```
 *
 * Why does a handoff to main not start a second run? A child that hands off
 * runs inside the parent's run: a second `RUN_STARTED` before the first
 * `RUN_FINISHED` would make the client open a new run and lose the cards of
 * the first.
 *
 * Two moving parts make it hard. A router picks a child (alone, or then
 * main), or the model's agent tool calls start children, possibly nested.
 * The live chat puts the cards on one host message, which `chat()` names
 * `assistant:<runId>`, and the stored host row holds each child's text.
 *
 * One `RUN_STARTED` and one final `RUN_FINISHED` per run (decision by Alem
 * Tuzlak, GitHub AlemTuzlak, 2026-12-16, SL3). The parent's `onFinish`
 * middleware runs once after a subagent run (decision, 2026-12-16). The
 * cards sit on one live message: the host id `chat()` sends, main's answer
 * after a handoff, or the host message when that answer is blank, and a
 * card started by a tool call sits before the tool results; each card names
 * the run that started it (decisions, 2026-12-16). The stored host row holds
 * each routed child's text under the child's name, and the chat the client
 * sends back gives the parent's model history the same text
 * (`docs/tutorials/subagents-persisted.md`; decision, 2026-12-16).
 *
 * The histories, model and driver are in this file: scripted adapters run
 * the router, the children and main, and a `StreamProcessor` takes the
 * stream; Date and Math.random are frozen, so ids repeat. `ai-persistence`
 * checks the reload of the same runs in its own oracle.
 *
 * Limits: one run; no interrupts, resumes or failing children; children
 * answer with text after an optional thinking block or one tool call. The
 * start order of children that tool calls start is not compared here.
 */
import fc from 'fast-check'
import { vi } from 'vitest'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { chat } from '../src/activities/chat/index'
import { defineAgent } from '../src/activities/chat/agents/define-agent'
import type { DefinedAgent } from '../src/activities/chat/agents/define-agent'
import type { AnyTextAdapter } from '../src/activities/chat/adapter'
import { convertMessagesToModelMessages } from '../src/activities/chat/messages'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { uiMessagesToWire } from '../src/utilities/ag-ui-wire'
import { chatParamsFromRequestBody } from '../src/utilities/chat-params'
import { EventType } from '../src/types'
import type { ModelMessage, StreamChunk, Tool, UIMessage } from '../src/types'
import { data, seen } from './chat-reload.oracle-model'
import type { Chat } from './chat-reload.oracle-model'

interface NativeChild {
  /** The child thinks before it answers. */
  thinks: boolean
  /** The child calls a server tool, then answers. */
  callsTool: boolean
  text: string
}

interface NativeRun {
  /** Routed alone, routed then main, or started by the model's tool calls. */
  strategy: 'exclusive' | 'handoff' | 'tool'
  children: Array<NativeChild>
  /** The first child routes to a grandchild instead of answering. */
  nested: boolean
  /** What main answers after a handoff or the agent tool calls. */
  mainText: string
}

const nativeWords = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 })

const nativeRun: fc.Arbitrary<NativeRun> = fc.record({
  strategy: fc.constantFrom(
    'exclusive' as const,
    'handoff' as const,
    'tool' as const,
  ),
  children: fc.array(
    fc.record({
      thinks: fc.boolean(),
      callsTool: fc.boolean(),
      text: nativeWords,
    }),
    { minLength: 1, maxLength: 2 },
  ),
  nested: fc.boolean(),
  mainText: nativeWords,
})

const NATIVE_STATES = [
  'handoff to main',
  'routed run',
  'agent tool call',
  'two children',
  'nested grandchild',
  'blank main answer',
] as const

function nativeStates(plan: NativeRun): Array<string> {
  const blank = plan.mainText.trim() === ''
  return [
    ...(plan.strategy === 'handoff' ? [NATIVE_STATES[0]] : []),
    ...(plan.strategy === 'exclusive' ? [NATIVE_STATES[1]] : []),
    ...(plan.strategy === 'tool' ? [NATIVE_STATES[2]] : []),
    ...(plan.children.length === 2 ? [NATIVE_STATES[3]] : []),
    ...(plan.nested ? [NATIVE_STATES[4]] : []),
    ...(blank && plan.strategy !== 'exclusive' ? [NATIVE_STATES[5]] : []),
  ]
}

const nativeAnswer: NativeChild = {
  thinks: false,
  callsTool: false,
  text: 'done',
}

const nativeConstructed = [
  {
    name: 'two children hand off to main',
    enters: [NATIVE_STATES[0], NATIVE_STATES[3]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'handoff',
      children: [nativeAnswer, { ...nativeAnswer, text: 'second' }],
      nested: false,
      mainText: 'Main',
    }),
  },
  {
    name: 'a routed child routes to a grandchild',
    enters: [NATIVE_STATES[1], NATIVE_STATES[4]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [{ ...nativeAnswer, thinks: true, callsTool: true }],
      nested: true,
    }),
  },
  {
    // A child that answers blank text has no block on the host row.
    name: 'a routed child answers blank text',
    enters: [NATIVE_STATES[1], NATIVE_STATES[3]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [{ ...nativeAnswer, text: ' ' }, nativeAnswer],
      nested: false,
    }),
  },
  {
    name: 'main answers a handoff with blank text',
    enters: [NATIVE_STATES[0], NATIVE_STATES[5]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'handoff',
      children: [nativeAnswer],
      nested: false,
      mainText: ' ',
    }),
  },
  {
    name: 'two agent tool calls start a thinking child and a nested one',
    enters: [NATIVE_STATES[2], NATIVE_STATES[3], NATIVE_STATES[4]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'tool',
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: true,
      mainText: 'Main',
    }),
  },
]

const NATIVE_RUN_ID = 'run-1'

const nativeName = (i: number) => `child-${i}`

interface NativeExpected {
  /** The public run events of the stream, children's own left out. */
  lifecycle: Array<string>
  /** The live assistant messages: id, card names, and the text. */
  assistants: Array<{ id: string; cards: Array<string>; text?: string }>
}

function nativeModel(plan: NativeRun): NativeExpected {
  const cards = plan.children.map((_, i) => nativeName(i))
  const host = { id: `assistant:${NATIVE_RUN_ID}`, cards }
  const blank = plan.mainText.trim() === ''
  // One run: its RUN_STARTED, then its final RUN_FINISHED. Agent tool calls
  // are a tool turn of the agent loop, which ends with its own RUN_FINISHED.
  const lifecycle =
    plan.strategy === 'tool'
      ? ['RUN_STARTED', 'RUN_FINISHED', 'RUN_FINISHED']
      : ['RUN_STARTED', 'RUN_FINISHED']
  // A routed run shows its cards on the host message chat() names. A handoff
  // shows them on main's answer, unless that answer is blank. Agent tool
  // calls put them on the message of the calls; a blank answer is no message.
  if (plan.strategy === 'exclusive') return { lifecycle, assistants: [host] }
  if (plan.strategy === 'handoff')
    return {
      lifecycle,
      assistants: [
        blank ? host : { id: 'main-answer', cards, text: plan.mainText },
      ],
    }
  return {
    lifecycle,
    assistants: [
      { id: 'main-calls', cards },
      ...(blank ? [] : [{ id: 'main-answer', cards: [], text: plan.mainText }]),
    ],
  }
}

const nativeAt = { timestamp: 0 }

/** A model that plays one script per call. */
function nativeScripted(scripts: Array<Array<StreamChunk>>): AnyTextAdapter {
  let call = 0
  return {
    kind: 'text',
    name: 'scripted',
    model: 'test-model',
    '~types': {
      providerOptions: undefined,
      inputModalities: undefined,
      messageMetadataByModality: undefined,
      toolCapabilities: undefined,
      toolCallMetadata: undefined,
      systemPromptMetadata: undefined,
    },
    chatStream: () => {
      const script = scripts[call++] ?? []
      return (async function* () {
        await Promise.resolve()
        yield* script
      })()
    },
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
  } satisfies AnyTextAdapter
}

function nativeCall(
  runId: string,
  body: Array<StreamChunk>,
  finishReason: 'stop' | 'tool_calls',
): Array<StreamChunk> {
  return [
    { ...nativeAt, type: EventType.RUN_STARTED, runId, threadId: 'desk' },
    ...body,
    {
      ...nativeAt,
      type: EventType.RUN_FINISHED,
      runId,
      threadId: 'desk',
      finishReason,
    },
  ]
}

function nativeText(messageId: string, delta: string): Array<StreamChunk> {
  return [
    {
      ...nativeAt,
      type: EventType.TEXT_MESSAGE_START,
      messageId,
      role: 'assistant',
    },
    { ...nativeAt, type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta },
    { ...nativeAt, type: EventType.TEXT_MESSAGE_END, messageId },
  ]
}

function nativeThinking(messageId: string): Array<StreamChunk> {
  return [
    { ...nativeAt, type: EventType.REASONING_START, messageId },
    {
      ...nativeAt,
      type: EventType.REASONING_MESSAGE_START,
      messageId,
      role: 'reasoning',
    },
    {
      ...nativeAt,
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId,
      delta: 'Let me see',
    },
    { ...nativeAt, type: EventType.REASONING_MESSAGE_END, messageId },
    { ...nativeAt, type: EventType.REASONING_END, messageId },
  ]
}

/** One tool call; `toolName` names a server tool or an agent tool. */
function nativeToolCall(
  toolCallId: string,
  toolName: string,
  parentMessageId: string,
  args: string,
): Array<StreamChunk> {
  return [
    {
      ...nativeAt,
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName: toolName,
      parentMessageId,
    },
    { ...nativeAt, type: EventType.TOOL_CALL_ARGS, toolCallId, delta: args },
    { ...nativeAt, type: EventType.TOOL_CALL_END, toolCallId },
  ]
}

const nativeLookup: Tool = {
  name: 'lookup',
  description: 'Looks up a fact',
  execute: () => 'ok',
}

/** A child agent that answers as its spec says. */
function nativeChildAgent(name: string, spec: NativeChild): DefinedAgent {
  const first: Array<StreamChunk> = [
    ...(spec.thinks ? nativeThinking(`${name}-thinking`) : []),
    ...(spec.callsTool
      ? nativeToolCall(`${name}-call`, 'lookup', `${name}-msg-1`, '{}')
      : nativeText(`${name}-msg-1`, spec.text)),
  ]
  const scripts = [
    nativeCall(`${name}-1`, first, spec.callsTool ? 'tool_calls' : 'stop'),
    ...(spec.callsTool
      ? [
          nativeCall(
            `${name}-2`,
            nativeText(`${name}-msg-2`, spec.text),
            'stop',
          ),
        ]
      : []),
  ]
  return defineAgent({
    name,
    description: `Child ${name}`,
    run: (ctx) =>
      chat({
        adapter: nativeScripted(scripts),
        messages: ctx.messages,
        threadId: ctx.threadId,
        runId: ctx.runId,
        parentRunId: ctx.parentRunId,
        subagentRunId: ctx.subagentRunId,
        resume: ctx.resume,
        tools: [nativeLookup],
      }),
  })
}

/** A child that routes to its own grandchild. */
function nativeRoutingAgent(name: string): DefinedAgent {
  const grand = nativeChildAgent(`${name}-grand`, nativeAnswer)
  return defineAgent({
    name,
    description: `Router ${name}`,
    run: (ctx) =>
      chat({
        adapter: nativeScripted([]),
        messages: ctx.messages,
        threadId: ctx.threadId,
        runId: ctx.runId,
        parentRunId: ctx.parentRunId,
        subagentRunId: ctx.subagentRunId,
        resume: ctx.resume,
        subagents: { agents: [grand], router: () => grand.name },
      }),
  })
}

/** A public run event as the run law reads it; a child's events are its own. */
function nativeLifecycleEvent(chunk: StreamChunk): string | undefined {
  if ('subagentRunId' in chunk && chunk.subagentRunId !== undefined)
    return undefined
  return chunk.type === EventType.RUN_STARTED ||
    chunk.type === EventType.RUN_FINISHED ||
    chunk.type === EventType.RUN_ERROR
    ? chunk.type
    : undefined
}

async function nativeDriver(
  plan: NativeRun,
  observe: (checkpoint: string, value: unknown) => void,
) {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  let draws = 0
  const random = vi
    .spyOn(Math, 'random')
    .mockImplementation(() => (++draws % 1000) / 1000)
  try {
    // The chat a UI shows is the last onMessagesChange payload.
    let shown: Array<UIMessage> = []
    const processor = new StreamProcessor({
      events: { onMessagesChange: (messages) => void (shown = messages) },
    })
    processor.addUserMessage('Go', 'u1')
    const agents = plan.children.map((spec, i) =>
      i === 0 && plan.nested
        ? nativeRoutingAgent(nativeName(i))
        : nativeChildAgent(nativeName(i), spec),
    )
    const answers = [
      nativeCall(
        NATIVE_RUN_ID,
        nativeText('main-answer', plan.mainText),
        'stop',
      ),
    ]
    const calls = agents.flatMap((agent, i) =>
      nativeToolCall(`call-${i}`, agent.name, 'main-calls', '{"prompt":"Go"}'),
    )
    const main = nativeScripted(
      plan.strategy === 'exclusive'
        ? []
        : plan.strategy === 'handoff'
          ? answers
          : [nativeCall(NATIVE_RUN_ID, calls, 'tool_calls'), ...answers],
    )
    const lifecycle: Array<string> = []
    const runErrors: Array<string> = []
    let finishes = 0
    let transcript: Array<ModelMessage> = []
    try {
      for await (const chunk of chat({
        adapter: main,
        threadId: 'desk',
        runId: NATIVE_RUN_ID,
        messages: [{ id: 'u1', role: 'user', content: 'Go' }],
        middleware: [
          {
            name: 'count-finish',
            onFinish: (ctx) => {
              finishes++
              transcript = [...ctx.messages]
            },
          },
        ],
        subagents:
          plan.strategy === 'tool'
            ? { agents }
            : {
                agents,
                router: () => agents.map((agent) => agent.name),
                strategy: plan.strategy,
              },
      })) {
        const event = nativeLifecycleEvent(chunk)
        if (event !== undefined) lifecycle.push(event)
        if (chunk.type === EventType.RUN_ERROR) runErrors.push(chunk.message)
        processor.processChunk(chunk)
      }
      processor.finalizeStream()
    } catch (error) {
      runErrors.push(error instanceof Error ? error.message : String(error))
    }
    observe('run errors', runErrors)
    observe('stream lifecycle', lifecycle)
    observe('finishes', finishes)
    observe('live chat', data(processor.getMessages()))
    observe('shown chat', data(shown))
    // The chat the client sends back, and the host row chat() stores.
    const live = processor.getMessages()
    try {
      observe(
        'history from ui messages',
        assistantText(convertMessagesToModelMessages(live)),
      )
    } catch (error) {
      observe('history error', String(error))
    }
    // The wire as a server reads a request body.
    const request = await chatParamsFromRequestBody({
      threadId: 'desk',
      runId: 'run-2',
      messages: uiMessagesToWire(live),
      tools: [],
      context: [],
    })
    try {
      observe(
        'history from wire',
        assistantText(convertMessagesToModelMessages(request.messages)),
      )
    } catch (error) {
      observe('history error', String(error))
    }
    const host = transcript.find((m) => m.id === `assistant:${NATIVE_RUN_ID}`)
    observe(
      'stored host row',
      host === undefined
        ? null
        : { text: assistantText([host]), metadata: data(host.metadata) },
    )
  } finally {
    random.mockRestore()
    vi.useRealTimers()
  }
}

function nativeSetupFailure(
  observations: ReadonlyArray<Observation>,
  law: string,
): Verdict | undefined {
  const errors = seen(observations, 'run errors')?.value
  if (!Array.isArray(errors) || errors.length > 0)
    return violation(
      'run errors',
      `the run failed: ${JSON.stringify(errors)}`,
      law,
    )
  return undefined
}

/** The live assistant messages: id, card names, and the text. */
function nativeShape(messages: Chat) {
  return messages
    .filter((m) => m.role === 'assistant')
    .map((m) => {
      const texts = m.parts.flatMap((p) =>
        p.type === 'text' ? [String(p.content)] : [],
      )
      return {
        id: m.id,
        cards: m.parts.flatMap((p) =>
          p.type === 'subagent'
            ? [String((p.subagent as { name?: string }).name)]
            : [],
        ),
        ...(texts.length > 0 && { text: texts.join('') }),
      }
    })
}

const NATIVE_ONE_RUN = 'one run per stream with subagents'

const NATIVE_FINISH = 'onFinish runs after a subagent run'

const NATIVE_HOST = 'the cards sit on one live message'

const nativeShared = {
  histories: {
    arbitrary: nativeRun,
    states: [...NATIVE_STATES],
    runs: 25,
    fixedSeeds: [20261216],
    constructed: nativeConstructed,
  },
  model: nativeModel,
  driver: nativeDriver,
  reached: (plan: NativeRun) => nativeStates(plan),
}

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-one-run',
  law: {
    statement:
      "For every chat() run with native subagents, the public stream starts with its one RUN_STARTED and ends with its one final RUN_FINISHED; a tool turn's RUN_FINISHED of the agent loop may come between; the children report through their SUBAGENT_* events.",
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL3): model-call-steps widened to subagent runs: one RUN_STARTED and one final RUN_FINISHED per run; the stream must not send a second RUN_STARTED without a RUN_FINISHED between. 2026-12-16: these histories and laws live in this oracle, which owns chat().',
    limits:
      'One run; no interrupts, resumes or failing children; children answer with text after an optional thinking block or one tool call.',
  },
  owns: ['src/activities/chat/index.ts#runRoutedSubagents'],
  ...nativeShared,
  check: (_plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_ONE_RUN)
    if (failed) return failed
    return (
      differs(
        'stream lifecycle',
        NATIVE_ONE_RUN,
        seen(observations, 'stream lifecycle')?.value,
        expected.lifecycle,
        'the stream does not have one run',
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'the handoff starts the run again',
      law: NATIVE_ONE_RUN,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stream lifecycle'
            ? { ...o, value: ['RUN_STARTED', 'RUN_STARTED', 'RUN_FINISHED'] }
            : o,
        ),
    },
  ],
})

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-on-finish',
  law: {
    statement:
      "For every chat() run with native subagents, the parent's onFinish middleware runs once.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: the parent's onFinish middleware always runs after a subagent run; these histories and laws live in this oracle, which owns chat().",
    limits: 'Same runs as one run per stream with subagents.',
  },
  owns: ['src/activities/chat/index.ts#runRoutedSubagents'],
  ...nativeShared,
  check: (_plan, observations) => {
    const failed = nativeSetupFailure(observations, NATIVE_FINISH)
    if (failed) return failed
    return (
      differs(
        'finishes',
        NATIVE_FINISH,
        seen(observations, 'finishes')?.value,
        1,
        "the parent's onFinish did not run once",
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'onFinish never runs',
      law: NATIVE_FINISH,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'finishes' ? { ...o, value: 0 } : o,
        ),
    },
  ],
})

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-live-host',
  law: {
    statement:
      "For every chat() run with native subagents, the live chat shows the children's cards on one assistant message: a routed run's host message has the id chat() sends (assistant:<runId>), a handoff puts the cards on main's answer, or keeps them on the host message when that answer is blank, and agent tool calls put them on the message of the calls, before the tool results; each card names the run that started it (parentRunId).",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: subagent A (handoff to main) is ONE message, the card on the parent's answer; subagent B (routed) uses the host id chat() sends; a blank handoff answer leaves the cards on the host row; a card started by a tool call sits before the tool results, in start order; live cards carry parentRunId.",
    limits:
      'Same runs as one run per stream with subagents. Children that tool calls start run at once, so their start order is not compared here (the persistence oracle compares the reload with it).',
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleSubagentStartedEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.restoreBlankCardHosts',
  ],
  ...nativeShared,
  check: (plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_HOST)
    if (failed) return failed
    const live = (seen(observations, 'live chat')?.value ?? []) as Chat
    const user = live.find((m) => m.id === 'u1')
    const unchanged =
      differs(
        'live chat',
        NATIVE_HOST,
        user?.parts,
        [{ type: 'text', content: 'Go' }],
        "the user's message changed",
      ) ??
      differs(
        'shown chat',
        NATIVE_HOST,
        seen(observations, 'shown chat')?.value,
        live,
        'the shown chat is not the live chat',
      )
    if (unchanged) return unchanged
    const inOrder = (shape: NativeExpected['assistants']) =>
      plan.strategy === 'tool'
        ? shape.map((m) => ({ ...m, cards: [...m.cards].sort() }))
        : shape
    const shape = differs(
      'live chat',
      NATIVE_HOST,
      inOrder(nativeShape(live)),
      inOrder(expected.assistants),
      'the cards are not on the one message the decisions name',
    )
    if (shape) return shape
    // Every top-level card names this run; a card's position is before
    // the first tool result of its message.
    for (const message of live) {
      const types = message.parts.map((p) => p.type)
      const lastCard = types.lastIndexOf('subagent')
      const firstResult = types.indexOf('tool-result')
      if (firstResult !== -1 && lastCard > firstResult)
        return violation(
          'live chat',
          `a card on ${message.id} comes after a tool result`,
          NATIVE_HOST,
        )
      for (const part of message.parts) {
        const card = part.subagent as { parentRunId?: string } | undefined
        if (part.type === 'subagent' && card?.parentRunId !== NATIVE_RUN_ID)
          return violation(
            'live chat',
            `a card on ${message.id} names run ${String(card?.parentRunId)}`,
            NATIVE_HOST,
          )
      }
    }
    return pass
  },
  calibrations: [
    {
      name: 'a handoff shows the cards on a message of their own',
      law: NATIVE_HOST,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: [
                  ...(o.value as Chat),
                  { id: 'extra', role: 'assistant', parts: [] },
                ],
              }
            : o,
        ),
    },
  ],
})

/** The text of the assistant messages of a model history, joined. */
function assistantText(history: Array<ModelMessage>): string {
  return history
    .filter((message) => message.role === 'assistant')
    .map((message) =>
      typeof message.content === 'string'
        ? message.content
        : (message.content ?? [])
            .map((part) => (part.type === 'text' ? part.content : ''))
            .join(''),
    )
    .join('\n\n')
}

/** The named text block of each child that the parent's history holds. */
function historyBlocks(plan: NativeRun): Array<string> {
  return plan.children.flatMap((child, i) => {
    if (i === 0 && plan.nested) return [`${nativeName(i)}-grand:\ndone`]
    const text = child.text.trim()
    return text === '' ? [] : [`${nativeName(i)}:\n${text}`]
  })
}

const NATIVE_HISTORY = "the parent's history holds the routed children's text"

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-history-text',
  law: {
    statement:
      "For every chat() run with native subagents, the routed run's stored host row (assistant:<runId>, metadata.tanstack.runId) holds each routed child's text under the child's name, and the chat the client sends back, as UI messages or on the AG-UI wire, gives the parent's model history the same named text; a child that an agent tool call started reports through its tool result, so its text is no block of an assistant message.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: only native subagent cards become text in the parent's stored row; harness cards stay cards. docs/tutorials/subagents-persisted.md: the parent assistant message is assistant: plus the run id, metadata.tanstack.runId is that id, and the saved text is each child's name and notes. A child that a tool call started reports through the tool result.",
    limits:
      "Same runs as one run per stream with subagents. A nested child's block is checked by its own name only: the UI messages put it inside its parent child's block, the wire on the host message. Children of the adapter are checked by the harness-child law (UI messages only).",
  },
  owns: [
    'src/activities/chat/messages.ts#convertMessagesToModelMessages',
    'src/activities/chat/index.ts#runRoutedSubagents',
  ],
  ...nativeShared,
  check: (plan, observations) => {
    const failed = nativeSetupFailure(observations, NATIVE_HISTORY)
    if (failed) return failed
    const error = seen(observations, 'history error')
    if (error)
      return violation(
        'history error',
        `the history threw: ${String(error.value)}`,
        NATIVE_HISTORY,
      )
    const blocks = historyBlocks(plan)
    // The stored host row: `assistant:<runId>`, with the run id and each
    // routed child's named text (docs: subagents-persisted tutorial).
    if (plan.strategy !== 'tool') {
      const host = seen(observations, 'stored host row')?.value as {
        text: string
        metadata: unknown
      } | null
      const own = blocks.filter((_, i) => !(i === 0 && plan.nested))
      // With no nested child the row holds exactly the named texts.
      const holdsTexts = plan.nested
        ? own.every((block) => host?.text.includes(block) === true)
        : host?.text === (own.join('\n\n') || 'Subagent finished.')
      const verdict =
        differs(
          'stored host row',
          NATIVE_HISTORY,
          host?.metadata,
          { tanstack: { runId: NATIVE_RUN_ID } },
          'the stored host row does not name its run',
        ) ??
        (holdsTexts
          ? undefined
          : violation(
              'stored host row',
              `the stored host row lacks a child's named text: ${JSON.stringify(host?.text)}`,
              NATIVE_HISTORY,
            ))
      if (verdict) return verdict
    }
    for (const checkpoint of [
      'history from ui messages',
      'history from wire',
    ]) {
      const text = String(seen(observations, checkpoint)?.value ?? '')
      if (plan.strategy === 'tool') {
        const block = plan.children
          .map((_, i) => `${nativeName(i)}:\n`)
          .find((name) => text.includes(name))
        if (block !== undefined)
          return violation(
            checkpoint,
            `an assistant message holds the block ${JSON.stringify(block)} of a child that a tool call started`,
            NATIVE_HISTORY,
          )
        continue
      }
      const missing = blocks.find((block) => !text.includes(block))
      if (missing !== undefined)
        return violation(
          checkpoint,
          `the parent's history lacks ${JSON.stringify(missing)}`,
          NATIVE_HISTORY,
        )
    }
    return pass
  },
  calibrations: [
    {
      name: "the history loses a child's text",
      law: NATIVE_HISTORY,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'history from wire' ? { ...o, value: '' } : o,
        ),
    },
  ],
})
