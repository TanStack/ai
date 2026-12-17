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
 * card started by a tool call sits before the tool results; the run's own
 * cards come before the message's own parts; each card names the run that
 * started it (decisions, 2026-12-16), also after the RUN_ERROR of a routed
 * child, the snapshot of a run that waits (also when main waits after a
 * handoff), and the RUN_FINISHED of a tool turn before a later model call
 * starts a child (2026-12-17: the runs include interrupted runs and failing
 * children). The stored host row holds each routed child's text under the
 * child's name, and the chat the client sends back gives the parent's model
 * history the same text (`docs/tutorials/subagents-persisted.md`; decision,
 * 2026-12-16).
 *
 * The histories, model and driver are in this file: scripted adapters run
 * the router, the children and main, and a `StreamProcessor` takes the
 * stream; Date and Math.random are frozen, so ids repeat. `ai-persistence`
 * checks the reload of the same runs in its own oracle.
 *
 * Limits: one run, no resumes. Only the card law also runs a routed child
 * that fails, agent tool calls one per model call, a child that waits for an
 * approval beside the others, and main that waits for an approval after a
 * handoff; the other laws run children that answer with text after an
 * optional thinking block or one tool call, in one model call. The start
 * order of children that tool calls start comes from the stream, not from
 * the plan.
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
  /** The child answers; its last model call fails after its text; or it
   * calls a tool that needs approval, so the run waits for the answer. */
  ends: 'answers' | 'fails' | 'waits'
}

interface NativeRun {
  /** Routed alone, routed then main, or started by the model's tool calls. */
  strategy: 'exclusive' | 'handoff' | 'tool'
  children: Array<NativeChild>
  /** The first child routes to a grandchild instead of answering. */
  nested: boolean
  /** What main answers after a handoff or the agent tool calls. */
  mainText: string
  /** Agent tool calls: the model starts each child in a model call of its
   * own. */
  split: boolean
  /** After a handoff, main answers with a call of a tool that needs
   * approval, so the run waits. */
  mainWaits: boolean
}

const nativeWords = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 })

const nativeChild = (ends: fc.Arbitrary<NativeChild['ends']>) =>
  fc.record({
    thinks: fc.boolean(),
    callsTool: fc.boolean(),
    text: nativeWords,
    ends,
  })

const nativeChildren = (ends: fc.Arbitrary<NativeChild['ends']>) =>
  fc.array(nativeChild(ends), { minLength: 1, maxLength: 2 })

// Children that answer, in one model call: the runs of the laws on one
// run, onFinish and the history text.
const nativeRun: fc.Arbitrary<NativeRun> = fc.record({
  strategy: fc.constantFrom(
    'exclusive' as const,
    'handoff' as const,
    'tool' as const,
  ),
  children: nativeChildren(fc.constant('answers' as const)),
  nested: fc.boolean(),
  mainText: nativeWords,
  split: fc.constant(false),
  mainWaits: fc.constant(false),
})

// The runs of the laws on where the cards sit and how they end: also a
// routed child that fails, agent tool calls in model calls of their own, and
// a child that waits for an approval beside the others.
const nativeRunWide: fc.Arbitrary<NativeRun> = fc.oneof(
  fc.record({
    strategy: fc.constant('exclusive' as const),
    children: nativeChildren(
      fc.constantFrom('answers' as const, 'fails' as const, 'waits' as const),
    ),
    nested: fc.boolean(),
    mainText: nativeWords,
    split: fc.constant(false),
    mainWaits: fc.constant(false),
  }),
  fc.record({
    strategy: fc.constant('handoff' as const),
    children: nativeChildren(fc.constant('answers' as const)),
    nested: fc.boolean(),
    mainText: nativeWords,
    split: fc.constant(false),
    mainWaits: fc.boolean(),
  }),
  fc.record({
    strategy: fc.constant('tool' as const),
    children: nativeChildren(
      fc.constantFrom('answers' as const, 'waits' as const),
    ),
    nested: fc.boolean(),
    mainText: nativeWords,
    split: fc.boolean(),
    mainWaits: fc.constant(false),
  }),
)

/** How child i ends: a child that routes to a grandchild answers. */
const endsOf = (plan: NativeRun, i: number) =>
  i === 0 && plan.nested ? 'answers' : (plan.children[i]?.ends ?? 'answers')

/** A routed child fails, so the run ends with RUN_ERROR. */
const failsRun = (plan: NativeRun) =>
  plan.strategy === 'exclusive' &&
  plan.children.some((_, i) => endsOf(plan, i) === 'fails')

/** The agent tool calls that run: up to the first child that waits, when
 * the model starts each in a model call of its own. */
function startedChildren(plan: NativeRun) {
  if (!plan.split) return plan.children.length
  const waits = plan.children.findIndex((_, i) => endsOf(plan, i) === 'waits')
  return waits === -1 ? plan.children.length : waits + 1
}

/** A child waits for an approval, so the run ends on the interrupt. */
const waitsRun = (plan: NativeRun) =>
  plan.strategy === 'tool' &&
  plan.children
    .slice(0, startedChildren(plan))
    .some((_, i) => endsOf(plan, i) === 'waits')

const NATIVE_STATES = [
  'handoff to main',
  'routed run',
  'agent tool call',
  'two children',
  'nested grandchild',
  'blank main answer',
] as const

/** The states only the wider runs of the card laws reach. */
const WIDE_STATES = [
  'routed child fails',
  'child waits beside a finished agent tool call',
  'agent tool calls in model calls of their own',
  'main waits for an approval after a handoff',
  'a routed child waits for an approval',
  'a routed child waits beside one that fails',
] as const

function nativeStates(plan: NativeRun): Array<string> {
  const blank = plan.mainText.trim() === ''
  const started = startedChildren(plan)
  const waitsBesideFinished =
    waitsRun(plan) &&
    plan.children
      .slice(0, started)
      .some((_, i) => endsOf(plan, i) === 'answers')
  const routedWaits =
    plan.strategy === 'exclusive' &&
    plan.children.some((_, i) => endsOf(plan, i) === 'waits')
  return [
    ...(plan.strategy === 'handoff' ? [NATIVE_STATES[0]] : []),
    ...(plan.strategy === 'exclusive' ? [NATIVE_STATES[1]] : []),
    ...(plan.strategy === 'tool' ? [NATIVE_STATES[2]] : []),
    ...(plan.children.length === 2 ? [NATIVE_STATES[3]] : []),
    ...(plan.nested ? [NATIVE_STATES[4]] : []),
    ...(blank && plan.strategy !== 'exclusive' ? [NATIVE_STATES[5]] : []),
    ...(failsRun(plan) ? [WIDE_STATES[0]] : []),
    ...(waitsBesideFinished ? [WIDE_STATES[1]] : []),
    ...(plan.strategy === 'tool' && plan.split && started === 2
      ? [WIDE_STATES[2]]
      : []),
    ...(plan.strategy === 'handoff' && plan.mainWaits ? [WIDE_STATES[3]] : []),
    ...(routedWaits ? [WIDE_STATES[4]] : []),
    ...(routedWaits && failsRun(plan) ? [WIDE_STATES[5]] : []),
  ]
}

const nativeAnswer: NativeChild = {
  thinks: false,
  callsTool: false,
  text: 'done',
  ends: 'answers',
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

// The card law's wider runs: the RUN_ERROR, the interrupt's snapshot and a
// later model call each meet the cards.
const wideConstructed = [
  {
    name: 'a routed child fails after its thinking and text',
    enters: [NATIVE_STATES[1], WIDE_STATES[0]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [{ ...nativeAnswer, thinks: true, ends: 'fails' }],
      nested: false,
      split: false,
      mainWaits: false,
    }),
  },
  {
    name: 'an agent tool child waits beside a finished one',
    enters: [NATIVE_STATES[2], NATIVE_STATES[3], WIDE_STATES[1]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'tool',
      children: [{ ...nativeAnswer, ends: 'waits' }, nativeAnswer],
      nested: false,
      split: false,
      mainWaits: false,
    }),
  },
  {
    name: 'the model starts each agent tool call in a model call of its own',
    enters: [NATIVE_STATES[2], NATIVE_STATES[3], WIDE_STATES[2]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'tool',
      children: [nativeAnswer, { ...nativeAnswer, text: 'second' }],
      nested: false,
      mainText: 'Main',
      split: true,
      mainWaits: false,
    }),
  },
  {
    // The interrupt's snapshot holds the host row, whose text is the
    // children's for the model.
    name: 'main waits for an approval after two children hand off',
    enters: [NATIVE_STATES[0], NATIVE_STATES[3], WIDE_STATES[3]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'handoff',
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: false,
      split: false,
      mainWaits: true,
    }),
  },
  {
    // The run fails after the other child finished.
    name: 'a routed child fails beside one that answers',
    enters: [NATIVE_STATES[1], NATIVE_STATES[3], WIDE_STATES[0]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [nativeAnswer, { ...nativeAnswer, ends: 'fails' }],
      nested: false,
      split: false,
      mainWaits: false,
    }),
  },
  {
    name: 'a routed child waits for an approval beside one that answers',
    enters: [NATIVE_STATES[1], NATIVE_STATES[3], WIDE_STATES[4]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [{ ...nativeAnswer, ends: 'waits' }, nativeAnswer],
      nested: false,
      split: false,
      mainWaits: false,
    }),
  },
  {
    // The failure ends the run before the waiting child's interrupt is
    // stored, so nobody can answer it.
    name: 'a routed child waits for an approval beside one that fails',
    enters: [
      NATIVE_STATES[1],
      NATIVE_STATES[3],
      WIDE_STATES[0],
      WIDE_STATES[4],
      WIDE_STATES[5],
    ],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [
        { ...nativeAnswer, ends: 'waits' },
        { ...nativeAnswer, thinks: true, ends: 'fails' },
      ],
      nested: false,
      split: false,
      mainWaits: false,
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
  /** A routed child fails, so the run reports an error. */
  fails: boolean
  /** The run error carries a failed child's own cause: one of these. */
  causes: Array<string>
  /** How each started child's card ends, by name. */
  cards: Array<CardEnd>
}

interface CardEnd {
  name: string
  status: string
  interruptIds?: Array<string>
}

/** How each started child's card ends: a routed run that a child fails
 * settles the children that wait, so no card waits for an answer. */
function nativeCardEnds(plan: NativeRun): Array<CardEnd> {
  const fails = failsRun(plan)
  return plan.children.slice(0, startedChildren(plan)).map((_, i) => {
    const name = nativeName(i)
    const ends = endsOf(plan, i)
    if (ends === 'answers') return { name, status: 'finished' }
    if (ends === 'fails' || fails) return { name, status: 'error' }
    return { name, status: 'suspended', interruptIds: [`approval_${name}-ask`] }
  })
}

/** The message of model call n's agent tool calls (counted from 1). */
const callsMessage = (plan: NativeRun, n: number) =>
  plan.split ? `main-calls-${n}` : 'main-calls'

function nativeModel(plan: NativeRun): NativeExpected {
  const started = startedChildren(plan)
  const cards = plan.children.slice(0, started).map((_, i) => nativeName(i))
  const host = { id: `assistant:${NATIVE_RUN_ID}`, cards }
  const blank = plan.mainText.trim() === ''
  const fails = failsRun(plan)
  const ends = nativeCardEnds(plan)
  // A child fails in its last model call, which names the error.
  const causes = plan.children.flatMap((spec, i) =>
    fails && endsOf(plan, i) === 'fails'
      ? [`${nativeName(i)}-${spec.callsTool ? 2 : 1} failed`]
      : [],
  )
  // One run: its RUN_STARTED, then its final RUN_FINISHED. Agent tool calls
  // are a tool turn of the agent loop, which ends with its own RUN_FINISHED.
  // (The one-run law runs only children that answer, in one model call.)
  const lifecycle =
    plan.strategy === 'tool'
      ? ['RUN_STARTED', 'RUN_FINISHED', 'RUN_FINISHED']
      : ['RUN_STARTED', 'RUN_FINISHED']
  // A routed run shows its cards on the host message chat() names, also when
  // a child fails. A handoff shows them on main's answer, unless that answer
  // is blank. Agent tool calls put each card on the message of its call; a
  // blank answer, or a run that waits, has no answer message.
  if (plan.strategy === 'exclusive')
    return { lifecycle, assistants: [host], fails, causes, cards: ends }
  if (plan.strategy === 'handoff')
    return {
      lifecycle,
      assistants: [
        plan.mainWaits
          ? { id: 'main-answer', cards }
          : blank
            ? host
            : { id: 'main-answer', cards, text: plan.mainText },
      ],
      fails,
      causes,
      cards: ends,
    }
  const calls = plan.split
    ? cards.map((card, i) => ({ id: callsMessage(plan, i + 1), cards: [card] }))
    : [{ id: callsMessage(plan, 1), cards }]
  return {
    lifecycle,
    assistants: [
      ...calls,
      ...(blank || waitsRun(plan)
        ? []
        : [{ id: 'main-answer', cards: [], text: plan.mainText }]),
    ],
    fails,
    causes,
    cards: ends,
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
  finishReason: 'stop' | 'tool_calls' | 'error',
): Array<StreamChunk> {
  // A call that fails ends with RUN_ERROR in place of RUN_FINISHED.
  const message = `${runId} failed`
  return [
    { ...nativeAt, type: EventType.RUN_STARTED, runId, threadId: 'desk' },
    ...body,
    finishReason === 'error'
      ? { ...nativeAt, type: EventType.RUN_ERROR, message, error: { message } }
      : {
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

/** A tool that runs only once the user approves it. */
const nativeApprove: Tool = {
  name: 'approve',
  description: 'Runs once the user approves it',
  needsApproval: true,
  execute: () => 'approved',
}

/** A child agent that answers as its spec says: its last model call fails
 * after its text, or its first one calls the tool that needs approval. */
function nativeChildAgent(name: string, spec: NativeChild): DefinedAgent {
  const waits = spec.ends === 'waits'
  const first: Array<StreamChunk> = [
    ...(spec.thinks ? nativeThinking(`${name}-thinking`) : []),
    ...(waits
      ? nativeToolCall(`${name}-ask`, 'approve', `${name}-msg-1`, '{}')
      : spec.callsTool
        ? nativeToolCall(`${name}-call`, 'lookup', `${name}-msg-1`, '{}')
        : nativeText(`${name}-msg-1`, spec.text)),
  ]
  const last = spec.ends === 'fails' ? 'error' : 'stop'
  const scripts = [
    nativeCall(
      `${name}-1`,
      first,
      waits || spec.callsTool ? 'tool_calls' : last,
    ),
    ...(spec.callsTool && !waits
      ? [nativeCall(`${name}-2`, nativeText(`${name}-msg-2`, spec.text), last)]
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
        tools: [nativeLookup, nativeApprove],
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
    // Main answers, or calls the tool that needs approval, so the run waits.
    const answers = [
      nativeCall(
        NATIVE_RUN_ID,
        plan.mainWaits
          ? nativeToolCall('main-ask', 'approve', 'main-answer', '{}')
          : nativeText('main-answer', plan.mainText),
        plan.mainWaits ? 'tool_calls' : 'stop',
      ),
    ]
    // Agent tool calls: all in one model call, or each in a call of its own.
    const call = (i: number) =>
      nativeToolCall(
        `call-${i}`,
        nativeName(i),
        callsMessage(plan, plan.split ? i + 1 : 1),
        '{"prompt":"Go"}',
      )
    const toolTurns = plan.split
      ? agents.map((_, i) => nativeCall(NATIVE_RUN_ID, call(i), 'tool_calls'))
      : [
          nativeCall(
            NATIVE_RUN_ID,
            agents.flatMap((_, i) => call(i)),
            'tool_calls',
          ),
        ]
    const main = nativeScripted(
      plan.strategy === 'exclusive'
        ? []
        : plan.strategy === 'handoff'
          ? answers
          : [...toolTurns, ...answers],
    )
    const lifecycle: Array<string> = []
    // The children of this run, in the order they started.
    const starts: Array<string> = []
    const runErrors: Array<string> = []
    let finishes = 0
    let transcript: Array<ModelMessage> = []
    try {
      for await (const chunk of chat({
        adapter: main,
        threadId: 'desk',
        runId: NATIVE_RUN_ID,
        messages: [{ id: 'u1', role: 'user', content: 'Go' }],
        ...(plan.mainWaits && { tools: [nativeApprove] }),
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
        if (
          chunk.type === EventType.SUBAGENT_STARTED &&
          chunk.parentSubagentRunId === undefined
        )
          starts.push(chunk.name)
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
    observe('card starts', starts)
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

/** Setup: the run fails only when a routed child fails, with one error that
 * carries that child's own cause. */
function nativeSetupFailure(
  observations: ReadonlyArray<Observation>,
  law: string,
  expected: NativeExpected,
): Verdict | undefined {
  const errors = seen(observations, 'run errors')?.value
  const planned =
    Array.isArray(errors) &&
    (expected.fails
      ? errors.length === 1 && expected.causes.includes(String(errors[0]))
      : errors.length === 0)
  if (!planned)
    return violation(
      'run errors',
      `the run errors are not as planned: ${JSON.stringify(errors)}`,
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

/** The card law's histories: also a routed child that fails, and agent tool
 * calls in model calls of their own or beside a child that waits. */
const nativeWideShared = {
  ...nativeShared,
  histories: {
    ...nativeShared.histories,
    arbitrary: nativeRunWide,
    states: [...NATIVE_STATES, ...WIDE_STATES],
    constructed: [
      ...nativeConstructed.map((c) => ({
        ...c,
        build: (g: NativeRun): NativeRun => ({
          ...c.build(g),
          split: false,
          mainWaits: false,
        }),
      })),
      ...wideConstructed,
    ],
  },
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
    const failed = nativeSetupFailure(observations, NATIVE_ONE_RUN, expected)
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
  check: (_plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_FINISH, expected)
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
      "For every chat() run with native subagents, the live chat shows the children's cards on one assistant message: a routed run's host message has the id chat() sends (assistant:<runId>), a handoff puts the cards on main's answer, or keeps them on the host message when that answer is blank, and agent tool calls put each card on the message of its call, after the call and before the tool results; the run's own cards (no agent tool call) come before the message's own parts; the cards of a message are in the order their children started, and each card names the run that started it (parentRunId). This holds also when a routed child fails the run, when a child waits for an approval, when main waits for an approval after a handoff, and when a later model call starts a child.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: subagent A (handoff to main) is ONE message, the card on the parent's answer; subagent B (routed) uses the host id chat() sends; a blank handoff answer leaves the cards on the host row; a card started by a tool call sits before the tool results, in start order; live cards carry parentRunId. 2026-12-17: the subagent runs include interrupted runs and failing children; a handoff stays one message with the cards on main's answer also when main waits for an approval, because the reload must match the live chat.",
    limits:
      'Runs as for one run per stream with subagents, also with a routed child that fails, agent tool calls one per model call, a child that waits for an approval beside the others, and main that waits for an approval after a handoff; no resumes. Children that tool calls start run at once, so the check reads their start order from the stream (SUBAGENT_STARTED), not from the plan.',
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleSubagentStartedEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.restoreBlankCardHosts',
    'src/activities/chat/stream/processor.ts#StreamProcessor.attachSnapshotSubagents',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleRunErrorEvent',
  ],
  ...nativeWideShared,
  check: (plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_HOST, expected)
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
    // The cards of a message are in the order their children started.
    const starts = (seen(observations, 'card starts')?.value ??
      []) as Array<string>
    for (const message of live) {
      const names = nativeShape([message]).flatMap((m) => m.cards)
      const started = starts.filter((name) => names.includes(name))
      if (JSON.stringify(names) !== JSON.stringify(started))
        return violation(
          'live chat',
          `the cards on ${message.id} are not in start order: ${names.join(', ')}`,
          NATIVE_HOST,
        )
    }
    // The run's own cards (no agent tool call) come before the message's
    // own parts, as they were when main's answer took the host message over.
    for (const message of live) {
      const lastOwn = message.parts.findLastIndex(
        (p) =>
          p.type === 'subagent' &&
          (p.subagent as { parentToolCallId?: string }).parentToolCallId ===
            undefined,
      )
      const before = lastOwn === -1 ? [] : message.parts.slice(0, lastOwn)
      if (before.some((p) => p.type !== 'subagent'))
        return violation(
          'live chat',
          `a card of the run on ${message.id} comes after the message's own parts`,
          NATIVE_HOST,
        )
    }
    // An agent tool call's card comes after its call, which starts the child.
    for (const message of live) {
      for (const [index, part] of message.parts.entries()) {
        const card = part.subagent as { parentToolCallId?: string } | undefined
        if (part.type !== 'subagent' || card?.parentToolCallId === undefined)
          continue
        const call = message.parts.findIndex(
          (p) => p.type === 'tool-call' && p.id === card.parentToolCallId,
        )
        if (call === -1 || call > index)
          return violation(
            'live chat',
            `the card of ${card.parentToolCallId} on ${message.id} comes before its call`,
            NATIVE_HOST,
          )
      }
    }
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
    {
      // The RUN_ERROR names the failed host message anew.
      name: "a failed routed run renames the cards' host message",
      law: NATIVE_HOST,
      history: {
        constructed: 'a routed child fails after its thinking and text',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat' || o.checkpoint === 'shown chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) =>
                  m.role === 'assistant' ? { ...m, id: 'msg-renamed' } : m,
                ),
              }
            : o,
        ),
    },
    {
      // The interrupt's snapshot puts the cards back in another order.
      name: 'the snapshot reverses the cards of the agent tool calls',
      law: NATIVE_HOST,
      history: {
        constructed: 'an agent tool child waits beside a finished one',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat' || o.checkpoint === 'shown chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => {
                  const cards = m.parts
                    .filter((p) => p.type === 'subagent')
                    .reverse()
                  let next = 0
                  return {
                    ...m,
                    parts: m.parts.map((p) =>
                      p.type === 'subagent' ? (cards[next++] ?? p) : p,
                    ),
                  }
                }),
              }
            : o,
        ),
    },
    {
      // The interrupt's snapshot shows the host row's text again.
      name: 'the snapshot shows the host row of a handoff again',
      law: NATIVE_HOST,
      history: {
        constructed: 'main waits for an approval after two children hand off',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat' || o.checkpoint === 'shown chat'
            ? {
                ...o,
                value: (o.value as Chat).flatMap((m) =>
                  m.id === 'main-answer'
                    ? [
                        {
                          id: `assistant:${NATIVE_RUN_ID}`,
                          role: 'assistant' as const,
                          parts: [
                            {
                              type: 'text' as const,
                              content: 'child-0:\ndone',
                            },
                          ],
                        },
                        m,
                      ]
                    : [m],
                ),
              }
            : o,
        ),
    },
    {
      // The interrupt's snapshot puts the cards after main's call.
      name: "the snapshot moves a handoff's cards after main's call",
      law: NATIVE_HOST,
      history: {
        constructed: 'main waits for an approval after two children hand off',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat' || o.checkpoint === 'shown chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: [
                    ...m.parts.filter((p) => p.type !== 'subagent'),
                    ...m.parts.filter((p) => p.type === 'subagent'),
                  ],
                })),
              }
            : o,
        ),
    },
    {
      // The interrupt's snapshot puts the cards first on their message.
      name: 'the snapshot puts a card before its call',
      law: NATIVE_HOST,
      history: {
        constructed: 'an agent tool child waits beside a finished one',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat' || o.checkpoint === 'shown chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: [
                    ...m.parts.filter((p) => p.type === 'subagent'),
                    ...m.parts.filter((p) => p.type !== 'subagent'),
                  ],
                })),
              }
            : o,
        ),
    },
    {
      name: 'a card that a later model call starts names no run',
      law: NATIVE_HOST,
      history: {
        constructed:
          'the model starts each agent tool call in a model call of its own',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat' || o.checkpoint === 'shown chat'
            ? {
                ...o,
                value: JSON.parse(
                  JSON.stringify(o.value).replaceAll(
                    '"parentRunId":"run-1",',
                    '',
                  ),
                ),
              }
            : o,
        ),
    },
  ],
})

const NATIVE_CARD_END = 'each card ends as its child ended'

/** The status and interrupts of each top-level card, by name. */
function nativeCardEndsOf(live: Chat): Array<CardEnd> {
  return live
    .flatMap((m) => m.parts)
    .flatMap((p) => {
      if (p.type !== 'subagent') return []
      const card = p.subagent as CardEnd
      return [
        {
          name: card.name,
          status: card.status,
          ...(card.interruptIds !== undefined && {
            interruptIds: card.interruptIds,
          }),
        },
      ]
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The live chat with the first child's card waiting again. */
function withWaitingCards(live: Chat): Chat {
  return live.map((m) => ({
    ...m,
    parts: m.parts.map((p) => {
      const card = p.subagent as CardEnd | undefined
      return p.type === 'subagent' && card?.name === nativeName(0)
        ? {
            ...p,
            subagent: {
              ...card,
              status: 'suspended',
              interruptIds: [`approval_${nativeName(0)}-ask`],
            },
          }
        : p
    }),
  }))
}

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-card-end',
  law: {
    statement:
      'For every chat() run with native subagents, each live card ends as its child ended: finished when the child answers, error when it fails, and suspended with the ids of its interrupts when it waits for an approval. When a routed child fails the run, every sibling that waits ends as error too, with no interrupts, so the live chat shows no prompt that nobody can answer.',
    authority:
      "docs/chat/subagents.md: while the child waits, its card has status 'suspended' and interruptIds. docs/chat/subagents-advanced.md: part.subagent.status is 'running', 'finished', 'error', or 'suspended'. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17 (sixteenth round): when a routed run fails, @tanstack/ai settles the waiting siblings too (their cards end as failed or cancelled), so live shows no prompt that nobody can answer.",
    limits:
      "Runs as for where the cards sit, with routed children that answer, fail or wait for an approval. A settled card's error message is not checked; the decision names no text. A waiting grandchild is not generated (the grandchild answers).",
  },
  owns: [
    'src/activities/chat/index.ts#runRoutedSubagents',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleSubagentErrorEvent',
  ],
  ...nativeWideShared,
  check: (_plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_CARD_END, expected)
    if (failed) return failed
    const live = (seen(observations, 'live chat')?.value ?? []) as Chat
    return (
      differs(
        'live chat',
        NATIVE_CARD_END,
        nativeCardEndsOf(live),
        expected.cards,
        'a card does not end as its child ended',
      ) ?? pass
    )
  },
  calibrations: [
    {
      // The failure ends the run, but the waiting card still asks.
      name: 'a failed routed run leaves a waiting sibling waiting',
      law: NATIVE_CARD_END,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? { ...o, value: withWaitingCards(o.value as Chat) }
            : o,
        ),
    },
    {
      name: 'a waiting card loses its interrupts',
      law: NATIVE_CARD_END,
      history: {
        constructed:
          'a routed child waits for an approval beside one that answers',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: m.parts.map((p) => {
                    if (p.type !== 'subagent') return p
                    const { interruptIds: _ids, ...card } =
                      p.subagent as CardEnd
                    return { ...p, subagent: card }
                  }),
                })),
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
  check: (plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_HISTORY, expected)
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
