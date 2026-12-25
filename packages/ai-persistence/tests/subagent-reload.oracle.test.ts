/**
 * This oracle owns the promise that a chat with native subagents reloads as
 * the user saw it live: `reconstructChat` over the thread that
 * `withPersistence` stored gives the same messages, ids and subagent cards
 * that `StreamProcessor` built from the stream. It owns the card restore,
 * `attachSubagentCards` in `subagent-runs.ts`, and the recorder's
 * `startChild` and `saveChild`, which write each child's run and card.
 *
 * ```ts
 * chat({ subagents: { agents, router, strategy: 'exclusive' } })
 * reconstructChat(persistence, request)    // → the live chat: one host message 'assistant:<runId>' with the cards
 * chat({ subagents: { agents, router, strategy: 'handoff' } })
 * reconstructChat(persistence, request)    // → the live chat: one message, the cards on the parent's answer
 * chat({ subagents: { agents } })           // the model calls the agent tools
 * reconstructChat(persistence, request)    // → the live chat: each card on its call's message, before the results, in start order
 *                                          // → a call that waits for an approval: 'approval-requested', in a child or in main
 *                                          // → a child's card from its run record, when chat() did not write the child's thread
 * reconstructChat(noListByParentRun, request) // → each child's saved text, never a card; never throws
 * ```
 *
 * Why does a handoff show one message, not two? The parent run streams the
 * child's card first, then the main model's answer. Live, the answer takes
 * over the card's host message. The stored thread keeps a host row for the
 * main model to read the child's text; the reload must still show the one
 * message the user saw. A blank answer, or an answer that never comes
 * because a child waits, takes nothing over: the cards stay on the host row.
 *
 * Three parts make the promise hard. The live chat is built by
 * `StreamProcessor` from the stream, child events tagged with their
 * `subagentRunId`. The stored thread is written by `withPersistence`: the
 * parent rows, and each child's run record and transcript through its run
 * recorder, with the card data on the transcript's head message. The reload
 * is `reconstructChat`, which rebuilds the cards from the child runs, the
 * pending interrupts and the child transcripts, and puts them on the
 * parent's messages.
 *
 * Reload equals live: for every chat() run with native subagents (no, one or
 * two children; routed, handed off to main, or started by agent tool calls
 * in one model call or each in its own, after which main may call a server
 * tool; a child that thinks, calls a tool, routes to a grandchild or streams
 * its own chunks; a child that throws, fails after some text, or waits for
 * the user's approval or for the client to run a tool, beside children that
 * answer, fail or wait; main that waits for an approval, alone or after its
 * children), `reconstructChat` equals the live chat (decisions by Alem
 * Tuzlak, GitHub AlemTuzlak, 2026-12-16, SL1, widened 2026-12-17). A handoff
 * is one message with the cards on the parent's answer, or on the host row
 * when no answer shows; a routed run's host message has the id chat() sends,
 * live and stored; a card started by a tool call sits on the call's message,
 * before the tool results, in start order (decisions, 2026-12-16). Agent tool calls run
 * together, so a fast child starts before the child of an earlier call. A
 * call that waits for the user's approval shows as live shows it,
 * `approval-requested` with its approval, in a child's card and in main,
 * without ChatClient's extra step; a routed child that fails the run leaves
 * the host row the run's `stopReason: 'error'`, as live, and stops its
 * waiting siblings, whose cards end as errors ('Stopped') with no prompt
 * (decisions, 2026-12-17).
 *
 * Two laws judge stored data that differs from what the run wrote. When
 * chat() did not write a child's thread (it is missing, or its head has no
 * valid card), the reload shows that child's card once, built from its run
 * record: name, status, parentRunId and error, with none of the fields only
 * the stored card holds; it never throws (decision, 2026-12-17). A run store
 * without `listByParentRun` gets no cards: the reload shows each child's
 * saved text, never a card, and never throws (store-reference.md: "A reload
 * shows the saved child text, without cards"; decision, 2026-12-17).
 *
 * The model reads the plan: the children's names give the cards; the
 * strategy, a waiting child and main's approval give the assistant
 * messages; each child's ending gives its run record and its saved text.
 * Reload equality is a relation between the live chat and the stored
 * thread. The driver runs the real chat() with scripted adapters, a memory
 * persistence, and a StreamProcessor; Date and Math.random are frozen, so
 * ids repeat. For the laws on stored data it rewrites the first child's
 * thread after the run, or runs on a run store without `listByParentRun`.
 *
 * Limits: one run per thread, so no resumes. The comparison leaves out
 * `createdAt` (two clocks), the reload's documented run data
 * (`metadata.tanstack.run`, and `metadata.tanstack.runId` on a routed host
 * row; decision, 2026-12-16), and the live-only hint of a failed tool result
 * (`metadata.tanstack.state: 'output-error'`; decision, 2026-11-12,
 * confirmed 2026-12-17). A card from a run record is judged by its fields,
 * not its place or messages: the record names no call to put it on. Saved
 * text is found by containment in the host row or in the call's result, so
 * the host row's layout is free. The run lifecycle and onFinish laws of
 * these runs live in the packages/ai reload oracle, which owns chat().
 */
import fc from 'fast-check'
import { vi } from 'vitest'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { EventType, StreamProcessor, chat, defineAgent } from '@tanstack/ai'
import type {
  AnyTextAdapter,
  DefinedAgent,
  ModelMessage,
  RunStore,
  StreamChunk,
  Tool,
  UIMessage,
} from '@tanstack/ai'
import {
  composePersistence,
  defineRunStore,
  memoryPersistence,
  reconstructChat,
  withPersistence,
} from '../src'

// ---------------------------------------------------------------------------
// Histories
// ---------------------------------------------------------------------------

/**
 * How a child's last model call ends: it answers, its run throws before it
 * streams, the call fails after some text, or it waits for the user's
 * approval or for the client to run a tool (an interrupted run).
 */
type Ends = 'answers' | 'throws' | 'errors' | 'approval' | 'client'

interface Child {
  /**
   * A chat() child, a child whose `run` streams its own chunks (its later
   * messages carry app metadata or none), or a child that routes to a
   * grandchild.
   */
  kind: 'chat' | 'raw' | 'router'
  /** The child thinks before it answers (a chat() child). */
  thinks: boolean
  /** The child calls a server tool, then makes its last call (chat()). */
  callsTool: boolean
  text: string
  ends: Ends
}
interface History {
  /** Routed alone, routed then main, or started by the model's tool calls. */
  strategy: 'exclusive' | 'handoff' | 'tool'
  /** The children the run starts; none when the router or the model picks main. */
  children: Array<Child>
  /** The model calls each agent tool in a model call of its own. */
  split: boolean
  /**
   * After the agent tool calls, main calls a server tool in a model call of
   * its own, then answers.
   */
  looksUp: boolean
  /**
   * Main's last model call, alone or after its children, waits for the
   * user's approval instead of answering.
   */
  mainWaits: boolean
  /** What main answers: alone, after a handoff, or after the tool calls. */
  mainText: string
  /** The user message carries app metadata. */
  userMetadata: boolean
}

const words = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 })
const chatChild = (ends: Array<Ends>): fc.Arbitrary<Child> =>
  fc.record({
    kind: fc.constant('chat' as const),
    thinks: fc.boolean(),
    callsTool: fc.boolean(),
    text: words,
    ends: fc.constantFrom(...ends),
  })
const rawChild = (ends: Array<Ends>): fc.Arbitrary<Child> =>
  fc.record({
    kind: fc.constant('raw' as const),
    thinks: fc.constant(false),
    callsTool: fc.constant(false),
    text: words,
    ends: fc.constantFrom(...ends),
  })
const routerChild: fc.Arbitrary<Child> = fc.record({
  kind: fc.constant('router' as const),
  thinks: fc.constant(false),
  callsTool: fc.constant(false),
  text: fc.constant('done'),
  ends: fc.constant('answers' as const),
})
// A child answers, fails or waits, in any strategy. A routed child that
// fails the run stops its waiting siblings.
const anyChild = fc.oneof(
  chatChild(['answers', 'throws', 'errors', 'approval', 'client']),
  rawChild(['answers', 'throws', 'errors']),
  routerChild,
)
/** The runs, with at least `minLength` children. */
const runs = (minLength: number): fc.Arbitrary<History> =>
  fc.oneof(
    fc.record({
      strategy: fc.constantFrom('exclusive' as const, 'handoff' as const),
      children: fc.array(anyChild, { minLength, maxLength: 2 }),
      split: fc.constant(false),
      looksUp: fc.constant(false),
      mainWaits: fc.boolean(),
      mainText: words,
      userMetadata: fc.boolean(),
    }),
    fc.record({
      strategy: fc.constant('tool' as const),
      children: fc.array(anyChild, { minLength, maxLength: 2 }),
      split: fc.boolean(),
      looksUp: fc.boolean(),
      mainWaits: fc.boolean(),
      mainText: words,
      userMetadata: fc.boolean(),
    }),
  )
const history = runs(0)

const STATES = [
  'handoff to main',
  'routed run',
  'two children',
  'nested grandchild',
  'child thinks',
  'child calls a tool',
  'agent tool call',
  'no children',
  'child throws',
  'child fails after some text',
  'child waits for an approval',
  'child waits for the client',
  'child streams its own chunks',
  'user message with app metadata',
  'children start out of call order',
  'main calls a server tool after its agents',
  'main waits for an approval',
  'a routed child fails the run',
  'agent tool calls in model calls of their own',
  'an agent tool call child waits beside one that finishes',
  'a routed child waits while another fails the run',
  'main waits after a handoff',
  'main waits after its agents',
] as const

function reachedStates(plan: History): Array<string> {
  const states: Array<string> = []
  const children = started(plan)
  const some = (test: (child: Child) => boolean) => children.some(test)
  const mainWaits = plan.mainWaits && mainRuns(plan)
  if (plan.strategy === 'handoff') states.push(STATES[0])
  if (plan.strategy === 'exclusive') states.push(STATES[1])
  if (children.length === 2) states.push(STATES[2])
  if (some((c) => c.kind === 'router')) states.push(STATES[3])
  if (some((c) => c.thinks)) states.push(STATES[4])
  if (some((c) => c.callsTool)) states.push(STATES[5])
  if (plan.strategy === 'tool') states.push(STATES[6])
  if (children.length === 0) states.push(STATES[7])
  if (some((c) => c.ends === 'throws')) states.push(STATES[8])
  if (some((c) => c.ends === 'errors')) states.push(STATES[9])
  if (some((c) => c.ends === 'approval')) states.push(STATES[10])
  if (some((c) => c.ends === 'client')) states.push(STATES[11])
  if (some((c) => c.kind === 'raw')) states.push(STATES[12])
  if (plan.userMetadata) states.push(STATES[13])
  if (plan.looksUp && children.length > 0 && !stops(plan))
    states.push(STATES[15])
  if (mainWaits) states.push(STATES[16])
  if (failsRun(plan)) states.push(STATES[17])
  if (plan.split && children.length === 2) states.push(STATES[18])
  const waitsBesideResult =
    plan.strategy === 'tool' &&
    !plan.split &&
    some(waits) &&
    some((c) => !waits(c))
  if (waitsBesideResult) states.push(STATES[19])
  if (failsRun(plan) && some(waits)) states.push(STATES[20])
  if (mainWaits && plan.strategy === 'handoff' && children.length > 0)
    states.push(STATES[21])
  if (mainWaits && plan.strategy === 'tool' && children.length > 0)
    states.push(STATES[22])
  return states
}

const answer: Child = {
  kind: 'chat',
  thinks: false,
  callsTool: false,
  text: 'done',
  ends: 'answers',
}
const router: Child = { ...answer, kind: 'router' }
/** A generated run as the base of a constructed one: main answers. */
const answered = (g: History): History => ({
  ...g,
  split: false,
  looksUp: false,
  mainWaits: false,
})
const constructed = [
  {
    name: 'a routed child thinks and calls a tool',
    enters: [STATES[1], STATES[4], STATES[5]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'exclusive',
      children: [{ ...answer, thinks: true, callsTool: true, text: 'found' }],
    }),
  },
  {
    name: 'two children hand off to main',
    enters: [STATES[0], STATES[2]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'handoff',
      children: [answer, { ...answer, text: 'second' }],
    }),
  },
  {
    name: 'a child routes to a grandchild',
    enters: [STATES[1], STATES[3]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'exclusive',
      children: [router],
    }),
  },
  {
    // A random find: main's answer after the handoff is blank.
    name: 'main answers a handoff with blank text',
    enters: [STATES[0]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'handoff',
      children: [answer],
      mainText: ' ',
    }),
  },
  {
    name: 'two agent tool calls start a thinking child and a nested one',
    enters: [STATES[6], STATES[2], STATES[3], STATES[4]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'tool',
      children: [router, { ...answer, thinks: true }],
    }),
  },
  {
    name: 'a nested child hands off to main',
    enters: [STATES[0], STATES[3]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'handoff',
      children: [router],
    }),
  },
  {
    name: 'the router picks main, so no child starts',
    enters: [STATES[1], STATES[7]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'exclusive',
      children: [],
    }),
  },
  {
    name: 'agent tool calls start a child that throws and one that fails after some text',
    enters: [STATES[6], STATES[2], STATES[8], STATES[9]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'tool',
      children: [
        { ...answer, ends: 'throws' },
        { ...answer, thinks: true, ends: 'errors' },
      ],
    }),
  },
  {
    name: 'a routed child waits for an approval beside one that answers',
    enters: [STATES[1], STATES[2], STATES[10]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'exclusive',
      children: [answer, { ...answer, callsTool: true, ends: 'approval' }],
    }),
  },
  {
    name: 'agent tool calls start children that wait for an approval and for the client',
    enters: [STATES[6], STATES[2], STATES[10], STATES[11]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'tool',
      children: [
        { ...answer, thinks: true, ends: 'approval' },
        { ...answer, ends: 'client' },
      ],
    }),
  },
  {
    // The child that streams its own chunks settles first, so it starts
    // before the child of the earlier call.
    name: 'a fast child starts before the child of an earlier call',
    enters: [STATES[6], STATES[2], STATES[5], STATES[12], STATES[14]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'tool',
      children: [
        { ...answer, callsTool: true },
        { ...answer, kind: 'raw' },
      ],
    }),
  },
  {
    name: 'main calls a server tool after its agents',
    enters: [STATES[6], STATES[2], STATES[8], STATES[12], STATES[15]],
    build: (g: History): History => ({
      ...answered(g),
      looksUp: true,
      strategy: 'tool',
      children: [
        { ...answer, kind: 'raw', ends: 'throws' },
        { ...answer, kind: 'raw' },
      ],
    }),
  },
  {
    name: 'a child that streams its own chunks hands off; the user message has app metadata',
    enters: [STATES[0], STATES[12], STATES[13]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'handoff',
      children: [{ ...answer, kind: 'raw' }],
      userMetadata: true,
    }),
  },
  {
    name: 'a routed child fails the run after some text; the other answers',
    enters: [STATES[0], STATES[2], STATES[4], STATES[9], STATES[17]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'handoff',
      children: [answer, { ...answer, thinks: true, ends: 'errors' }],
    }),
  },
  {
    name: 'a routed child waits while another fails the run',
    enters: [
      STATES[1],
      STATES[2],
      STATES[8],
      STATES[10],
      STATES[17],
      STATES[20],
    ],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'exclusive',
      children: [
        { ...answer, ends: 'approval' },
        { ...answer, ends: 'throws' },
      ],
    }),
  },
  {
    name: 'an agent tool call child waits beside one that answers',
    enters: [STATES[6], STATES[2], STATES[10], STATES[19]],
    build: (g: History): History => ({
      ...answered(g),
      strategy: 'tool',
      children: [answer, { ...answer, ends: 'approval' }],
    }),
  },
  {
    name: 'the model calls each agent tool in a model call of its own',
    enters: [STATES[6], STATES[2], STATES[8], STATES[12], STATES[18]],
    build: (g: History): History => ({
      ...answered(g),
      split: true,
      strategy: 'tool',
      children: [
        { ...answer, kind: 'raw', ends: 'throws' },
        { ...answer, kind: 'raw' },
      ],
    }),
  },
  {
    name: 'main waits for an approval after a handoff',
    enters: [STATES[0], STATES[16], STATES[21]],
    build: (g: History): History => ({
      ...answered(g),
      mainWaits: true,
      strategy: 'handoff',
      children: [answer],
    }),
  },
  {
    name: 'main waits for an approval after its agents',
    enters: [STATES[6], STATES[16], STATES[22]],
    build: (g: History): History => ({
      ...answered(g),
      mainWaits: true,
      strategy: 'tool',
      children: [answer],
    }),
  },
  {
    name: 'main waits for an approval; the router picks main',
    enters: [STATES[1], STATES[7], STATES[16]],
    build: (g: History): History => ({
      ...answered(g),
      mainWaits: true,
      strategy: 'exclusive',
      children: [],
    }),
  },
]

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

const RUN_ID = 'run-1'
const HOST = `assistant:${RUN_ID}`
const childName = (i: number) => `child-${i}`
const waits = (child: Child) =>
  child.ends === 'approval' || child.ends === 'client'
const fails = (child: Child) =>
  child.ends === 'throws' || child.ends === 'errors'
/** A routed child that fails ends the run with a RUN_ERROR. */
const failsRun = (plan: History) =>
  plan.strategy !== 'tool' && plan.children.some(fails)
/** The message of the model call that calls agent `i` alone. */
const callsMessage = (i: number) => `main-calls-${i + 1}`
/**
 * The children that start. With each agent tool in a model call of its
 * own, a waiting child ends the run before the next call starts a child.
 */
function started(plan: History) {
  const stop = plan.split ? plan.children.findIndex(waits) : -1
  return stop === -1 ? plan.children : plan.children.slice(0, stop + 1)
}
/** A waiting child, or a failing routed child, ends the run early. */
const stops = (plan: History) => started(plan).some(waits) || failsRun(plan)
/** Main makes its last model call: alone, after a handoff or its agents. */
const mainRuns = (plan: History) =>
  plan.children.length === 0 || (plan.strategy !== 'exclusive' && !stops(plan))
/**
 * The RUN_ERROR messages the run may end with: none, or the cause of one of
 * its failing routed children (which fails first is the children's timing).
 */
function runErrorsOf(plan: History) {
  if (!failsRun(plan)) return []
  return plan.children.flatMap((child, i) =>
    fails(child)
      ? [`${childName(i)} ${child.ends === 'throws' ? 'threw' : 'failed'}`]
      : [],
  )
}

interface Expected {
  /** The assistant messages of the chat: id, and its cards in order. */
  assistants: Array<{ id: string; cards: Array<string>; text?: string }>
}

function model(plan: History): Expected {
  const cards = started(plan).map((_, i) => childName(i))
  const host = { id: HOST, cards }
  // Main's answer, unless it is blank or the run ends before main's last
  // model call. A waiting main shows its call.
  const [reply] = !mainRuns(plan)
    ? []
    : plan.mainWaits
      ? [{ id: 'main-answer' }]
      : plan.mainText.trim() === ''
        ? []
        : [{ id: 'main-answer', text: plan.mainText }]
  // With no children, main answers alone. A routed run shows its cards on
  // the host message chat() names. A handoff shows them on the parent's
  // answer, or on the host message when no answer shows. Agent tool calls
  // put each card on the message of its call, and main's later server tool
  // call gets none.
  if (cards.length === 0)
    return { assistants: reply ? [{ ...reply, cards: [] }] : [] }
  if (plan.strategy === 'exclusive') return { assistants: [host] }
  if (plan.strategy === 'handoff')
    return { assistants: [reply ? { ...reply, cards } : host] }
  const calls = plan.split
    ? cards.map((card, i) => ({ id: callsMessage(i), cards: [card] }))
    : [{ id: 'main-calls', cards }]
  return {
    assistants: [
      ...calls,
      ...(plan.looksUp && mainRuns(plan)
        ? [{ id: 'main-lookup', cards: [] }]
        : []),
      ...(reply ? [{ ...reply, cards: [] }] : []),
    ],
  }
}

/**
 * The text each child saved where a store without `listByParentRun` shows
 * it: on the host row of a routed run, in the result of the child's agent
 * tool call. A child saves its own words, not a grandchild's: all it said
 * when it answers, what it said before it failed on the host row, and none
 * when it waits or throws, or when its call's result holds only its error.
 * Each piece is trimmed; a blank piece is no text.
 */
function savedTexts(plan: History) {
  return started(plan).flatMap((child, i) => {
    const keeps =
      child.ends === 'answers' ||
      (child.ends === 'errors' && plan.strategy !== 'tool')
    const said =
      child.kind === 'router' || !keeps
        ? []
        : child.kind === 'raw'
          ? [child.text, `${childName(i)} two`, `${childName(i)} three`]
          : [child.text]
    const pieces = said.map((piece) => piece.trim()).filter(Boolean)
    if (pieces.length === 0) return []
    const where = plan.strategy === 'tool' ? callOf(childName(i)) : HOST
    return [{ child: childName(i), where, pieces }]
  })
}

/** The card a run record gives the first child, when its thread is not one chat() wrote. */
function recordCard(plan: History) {
  const [child] = plan.children
  const failed = child !== undefined && fails(child)
  const waiting = child !== undefined && waits(child)
  // A routed child that fails the run stops its waiting siblings: their run
  // ends aborted, with no error.
  const stopped = waiting && failsRun(plan)
  const verb = child?.ends === 'throws' ? 'threw' : 'failed'
  return {
    name: childName(0),
    status: failed || stopped ? 'error' : waiting ? 'suspended' : 'finished',
    parentRunId: RUN_ID,
    ...(failed && { error: { message: `${childName(0)} ${verb}` } }),
  }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

const at = { timestamp: 0 }

/** A model that plays one script per call. */
function scripted(scripts: Array<Array<StreamChunk>>): AnyTextAdapter {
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

function modelCall(
  runId: string,
  body: Array<StreamChunk>,
  finishReason: 'stop' | 'tool_calls',
): Array<StreamChunk> {
  return [
    { ...at, type: EventType.RUN_STARTED, runId, threadId: 'desk' },
    ...body,
    {
      ...at,
      type: EventType.RUN_FINISHED,
      runId,
      threadId: 'desk',
      finishReason,
    },
  ]
}

function text(
  messageId: string,
  delta: string,
  metadata?: Record<string, unknown>,
): Array<StreamChunk> {
  return [
    {
      ...at,
      type: EventType.TEXT_MESSAGE_START,
      messageId,
      role: 'assistant',
      ...(metadata && { metadata }),
    },
    { ...at, type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta },
    { ...at, type: EventType.TEXT_MESSAGE_END, messageId },
  ]
}

function thinking(messageId: string): Array<StreamChunk> {
  return [
    { ...at, type: EventType.REASONING_START, messageId },
    {
      ...at,
      type: EventType.REASONING_MESSAGE_START,
      messageId,
      role: 'reasoning',
    },
    {
      ...at,
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId,
      delta: 'Let me see',
    },
    { ...at, type: EventType.REASONING_MESSAGE_END, messageId },
    { ...at, type: EventType.REASONING_END, messageId },
  ]
}

const lookup: Tool = {
  name: 'lookup',
  description: 'Looks up a fact',
  execute: () => 'ok',
}
const approve: Tool = {
  name: 'approve',
  description: 'Runs once the user approves',
  needsApproval: true,
  execute: () => 'ok',
}
/** A client tool: the run waits for the client to run it. */
const pick: Tool = { name: 'pick', description: 'The user picks a file' }

/** One call of a tool. */
function toolCall(
  toolCallId: string,
  name: string,
  parentMessageId: string,
  args = '{}',
) {
  return [
    {
      ...at,
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName: name,
      parentMessageId,
    },
    { ...at, type: EventType.TOOL_CALL_ARGS, toolCallId, delta: args },
    { ...at, type: EventType.TOOL_CALL_END, toolCallId },
  ] satisfies Array<StreamChunk>
}

/**
 * The model calls of a chat() child: an optional `lookup` call, then the
 * last call, which ends as `spec.ends` says. The thinking opens the first.
 */
function childCalls(name: string, spec: Child): Array<Array<StreamChunk>> {
  const thoughts = spec.thinks ? thinking(`${name}-thinking`) : []
  const first = spec.callsTool
    ? [
        modelCall(
          `${name}-1`,
          [...thoughts, ...toolCall(`${name}-call`, 'lookup', `${name}-msg-1`)],
          'tool_calls',
        ),
      ]
    : []
  const before = spec.callsTool ? [] : thoughts
  const id = `${name}-msg-2`
  const runId = `${name}-2`
  switch (spec.ends) {
    case 'errors':
      return [
        ...first,
        [
          { ...at, type: EventType.RUN_STARTED, runId, threadId: 'desk' },
          ...before,
          ...text(id, spec.text).slice(0, 2),
          { ...at, type: EventType.RUN_ERROR, message: `${name} failed` },
        ],
      ]
    case 'approval':
      return [
        ...first,
        modelCall(
          runId,
          [...before, ...toolCall(`${name}-ask`, 'approve', id)],
          'tool_calls',
        ),
      ]
    case 'client':
      return [
        ...first,
        modelCall(
          runId,
          [...before, ...toolCall(`${name}-pick`, 'pick', id)],
          'tool_calls',
        ),
      ]
    default:
      return [
        ...first,
        modelCall(runId, [...before, ...text(id, spec.text)], 'stop'),
      ]
  }
}

/** A chat() child that runs as its spec says. */
function chatAgent(name: string, spec: Child): DefinedAgent {
  const scripts = childCalls(name, spec)
  return defineAgent({
    name,
    description: `Child ${name}`,
    run: (ctx) => {
      if (spec.ends === 'throws') throw new Error(`${name} threw`)
      return chat({
        adapter: scripted(scripts),
        messages: ctx.messages,
        threadId: ctx.threadId,
        runId: ctx.runId,
        parentRunId: ctx.parentRunId,
        subagentRunId: ctx.subagentRunId,
        resume: ctx.resume,
        tools: [lookup, approve, pick],
      })
    },
  })
}

/**
 * A child whose `run` streams its own chunks: three messages, the second
 * with app metadata only, the third with none. Its later words name it, so
 * each child's saved text is its own.
 */
function rawAgent(name: string, spec: Child): DefinedAgent {
  return defineAgent({
    name,
    description: `Raw ${name}`,
    run: () => {
      if (spec.ends === 'throws') throw new Error(`${name} threw`)
      return (async function* () {
        await Promise.resolve()
        yield* text(`${name}-raw-1`, spec.text)
        yield* text(`${name}-raw-2`, `${name} two`, { app: 'x' })
        yield* text(`${name}-raw-3`, `${name} three`)
        if (spec.ends === 'errors')
          yield { ...at, type: EventType.RUN_ERROR, message: `${name} failed` }
      })()
    },
  })
}

/** A child that routes to its own grandchild. */
function routingAgent(name: string): DefinedAgent {
  const grand = chatAgent(`${name}-grand`, answer)
  return defineAgent({
    name,
    description: `Router ${name}`,
    run: (ctx) =>
      chat({
        adapter: scripted([]),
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

function agentOf(spec: Child, i: number): DefinedAgent {
  if (spec.kind === 'raw') return rawAgent(childName(i), spec)
  if (spec.kind === 'router') return routingAgent(childName(i))
  return chatAgent(childName(i), spec)
}

/** The id of the agent tool call that starts `name`. */
const callOf = (name: string) => `call-${name}`

/** The model call of main that calls `agents` in message `messageId`. */
function agentCalls(
  agents: Array<DefinedAgent>,
  messageId: string,
): Array<StreamChunk> {
  const prompt = JSON.stringify({ prompt: 'Go' })
  return modelCall(
    RUN_ID,
    agents.flatMap((agent) =>
      toolCall(callOf(agent.name), agent.name, messageId, prompt),
    ),
    'tool_calls',
  )
}

/**
 * How a law on stored data changes the store: a run store without the
 * optional `listByParentRun`, or a rewrite of the first child's thread after
 * the run into one chat() did not write.
 */
type Rewrite = 'thread missing' | 'head without a card' | 'malformed card'
interface Store {
  childList: boolean
  rewrite?: Rewrite
}

/** A memory persistence, with or without `runs.listByParentRun`. */
function persistenceFor({ childList }: Store) {
  const base = memoryPersistence()
  const full = base.stores.runs
  const store: RunStore = childList
    ? full
    : defineRunStore({
        createOrResume: (input) => full.createOrResume(input),
        update: (runId, patch) => full.update(runId, patch),
        get: (runId) => full.get(runId),
        findActiveRun: (threadId) => full.findActiveRun(threadId),
        listByThread: async (threadId) =>
          (await full.listByThread?.(threadId)) ?? [],
      })
  return composePersistence(base, { overrides: { runs: store } })
}

/** The head of a child thread, rewritten as `rewrite` says. */
function rewrittenHead(head: ModelMessage, rewrite: Rewrite) {
  const { 'tanstack:subagentChild': _marker, ...metadata } = head.metadata ?? {}
  const { subagent: _card, ...tanstack } = metadata.tanstack ?? {}
  return {
    ...head,
    metadata: {
      ...metadata,
      tanstack:
        rewrite === 'malformed card'
          ? { ...tanstack, subagent: { name: 7 } }
          : tanstack,
    },
  }
}

const data = (value: unknown): unknown => JSON.parse(JSON.stringify(value))
const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)

/** Run `plan` in a frozen clock and random, then reload it. */
async function driver(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
  store: Store = { childList: true },
) {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  let draws = 0
  const random = vi
    .spyOn(Math, 'random')
    .mockImplementation(() => (++draws % 1000) / 1000)
  try {
    await runAndReload(plan, observe, store)
  } finally {
    random.mockRestore()
    vi.useRealTimers()
  }
}

async function runAndReload(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
  store: Store,
) {
  const persistence = persistenceFor(store)
  const metadata = plan.userMetadata ? { app: 'u' } : undefined
  const processor = new StreamProcessor()
  processor.addUserMessage('Go', 'u1', metadata)
  // With no children the agents exist, but the router or the model picks
  // main.
  const spawned = plan.children.map(agentOf)
  const agents =
    spawned.length > 0 ? spawned : [chatAgent(childName(0), answer)]
  const answers = [
    modelCall(
      RUN_ID,
      plan.mainWaits
        ? toolCall('main-ask', 'approve', 'main-answer')
        : text('main-answer', plan.mainText),
      plan.mainWaits ? 'tool_calls' : 'stop',
    ),
  ]
  const lookups = plan.looksUp
    ? [
        modelCall(
          RUN_ID,
          toolCall('main-lookup-call', 'lookup', 'main-lookup'),
          'tool_calls',
        ),
      ]
    : []
  // The model calls the agent tools in one message, or each in a model call
  // of its own.
  const calls = plan.split
    ? agents.map((agent, i) => agentCalls([agent], callsMessage(i)))
    : [agentCalls(agents, 'main-calls')]
  const main = scripted(
    spawned.length === 0 || plan.strategy === 'handoff'
      ? answers
      : plan.strategy === 'exclusive'
        ? []
        : [...calls, ...lookups, ...answers],
  )
  const runErrors: Array<string> = []
  try {
    for await (const chunk of chat({
      adapter: main,
      threadId: 'desk',
      runId: RUN_ID,
      messages: [
        {
          id: 'u1',
          role: 'user',
          content: 'Go',
          ...(metadata && { metadata }),
        },
      ],
      middleware: [withPersistence(persistence)],
      tools: [lookup, approve],
      subagents:
        plan.strategy === 'tool'
          ? { agents }
          : {
              agents,
              router: () =>
                spawned.length === 0
                  ? 'main'
                  : agents.map((agent) => agent.name),
              strategy: plan.strategy,
            },
    })) {
      if (chunk.type === EventType.RUN_ERROR) runErrors.push(chunk.message)
      processor.processChunk(chunk)
    }
    processor.finalizeStream()
  } catch (error) {
    runErrors.push(errorText(error))
  }
  observe('run errors', runErrors)
  observe('live chat', data(processor.getMessages()))
  if (store.rewrite) {
    // The first child's thread, as a store that chat() did not write holds
    // it. The run store names the child's thread.
    const children =
      (await persistence.stores.runs.listByParentRun?.(RUN_ID)) ?? []
    const thread = children.find((run) => run.name === childName(0))?.threadId
    if (thread !== undefined) {
      const [head, ...rest] =
        await persistence.stores.messages.loadThread(thread)
      await persistence.stores.messages.saveThread(
        thread,
        store.rewrite === 'thread missing' || !head
          ? []
          : [rewrittenHead(head, store.rewrite), ...rest],
      )
    }
  }
  try {
    const response = await reconstructChat(
      persistence,
      new Request('http://local/api/chat?threadId=desk'),
    )
    const body: { messages: Array<UIMessage> } = await response.json()
    observe('restored chat', data(body.messages))
  } catch (error) {
    observe('reload error', errorText(error))
  }
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

type Metadata = Record<string, unknown> & {
  tanstack?: Record<string, unknown>
}
type Card = {
  id?: string
  name?: string
  status?: string
  messages?: unknown
} & Record<string, unknown>
type Part = {
  type: string
  id?: string
  name?: string
  content?: unknown
  state?: string
  approval?: unknown
  output?: { result?: unknown }
  metadata?: Metadata
  subagent?: Card
}
type Chat = Array<{
  id: string
  role: string
  metadata?: Metadata
  parts: Array<Part>
}>

const seen = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((o) => o.checkpoint === checkpoint)

/**
 * A run that did not end as planned, or a reload that threw: the law judges
 * no chat. A run ends with one RUN_ERROR exactly when a routed child fails
 * it, with that child's cause.
 */
function setupFailure(
  plan: History,
  observations: ReadonlyArray<Observation>,
  law: string,
): Verdict | undefined {
  const errors = seen(observations, 'run errors')?.value
  const causes = runErrorsOf(plan)
  const asPlanned =
    Array.isArray(errors) &&
    errors.length === Math.min(causes.length, 1) &&
    errors.every((error) => causes.includes(String(error)))
  if (!asPlanned)
    return violation(
      'run errors',
      `the run did not end as planned: ${JSON.stringify(errors)}`,
      law,
    )
  const error = seen(observations, 'reload error')
  if (error)
    return violation(
      'reload error',
      `the reload threw: ${String(error.value)}`,
      law,
    )
  return undefined
}

/** The chat without the times, which two clocks stamp. */
function withoutTimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTimes)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'createdAt')
      .map(([key, entry]) => [key, withoutTimes(entry)]),
  )
}

/**
 * `holder` without the `metadata.tanstack` keys that `drop` names, and
 * without a `tanstack` or `metadata` that the drop leaves empty. A holder
 * with no such key stays as it is, so an empty object that one side writes
 * still shows.
 */
function withoutTanstack<T extends { metadata?: Metadata }>(
  holder: T,
  drop: (key: string, value: unknown) => boolean,
) {
  const { metadata, ...rest } = holder
  const entries = Object.entries(metadata?.tanstack ?? {})
  if (!metadata || !entries.some(([key, value]) => drop(key, value)))
    return holder
  const kept = entries.filter(([key, value]) => !drop(key, value))
  const { tanstack: _tanstack, ...others } = metadata
  const left = {
    ...others,
    ...(kept.length > 0 && { tanstack: Object.fromEntries(kept) }),
  }
  return Object.keys(left).length > 0 ? { ...rest, metadata: left } : rest
}

/**
 * The chat as both sides must show it. The reload alone has the documented
 * run data of a stored message: `metadata.tanstack.run`, and
 * `metadata.tanstack.runId` of a routed run's host row. Live alone has the
 * hint that a tool result failed: `metadata.tanstack.state: 'output-error'`
 * on its tool-result part.
 */
function comparable(value: unknown): unknown {
  return withoutSideData(withoutTimes(value) as Chat)
}

function withoutSideData(messages: Chat): Chat {
  // A broken reload (a message that is no message, a part that is no part)
  // stays as it is: the comparison then reports it.
  return messages.map((message) => {
    if (!Array.isArray(message?.parts)) return message
    const plain = withoutTanstack(
      message,
      (key) => key === 'run' || key === 'runId',
    )
    return {
      ...plain,
      parts: message.parts.map((part) => {
        if (part === null || typeof part !== 'object') return part
        if (part.type === 'tool-result')
          return withoutTanstack(
            part,
            (key, entry) => key === 'state' && entry === 'output-error',
          )
        if (part.type !== 'subagent' || !part.subagent) return part
        const card = part.subagent
        return {
          ...part,
          subagent: {
            ...card,
            messages: withoutSideData((card.messages ?? []) as Chat),
          },
        }
      }),
    }
  })
}

/** The assistant messages: id, card names, and the text after the cards. */
function shapeOf(messages: Chat) {
  return messages
    .filter((m) => m?.role === 'assistant' && Array.isArray(m.parts))
    .map((m) => {
      const texts = m.parts.flatMap((p) =>
        p?.type === 'text' ? [String(p.content)] : [],
      )
      return {
        id: m.id,
        cards: m.parts.flatMap((p) =>
          p?.type === 'subagent' ? [String(p.subagent?.name)] : [],
        ),
        ...(texts.length > 0 && { text: texts.join('') }),
      }
    })
}

/**
 * Agent tool calls run together: the live cards of the calls' message are
 * in another order than the calls when a child of a later call started
 * first.
 */
function startsOutOfCallOrder(trace: ReadonlyArray<Observation>) {
  const live = seen(trace, 'live chat')?.value as Chat | undefined
  const parts = live?.find((m) => m.id === 'main-calls')?.parts ?? []
  const names = (type: string) =>
    parts.flatMap((p) =>
      p.type !== type ? [] : [String(p.subagent?.name ?? p.name)],
    )
  return names('subagent').join() !== names('tool-call').join()
}

/** The top-level cards of a chat. */
const cardsOf = (messages: Chat) =>
  messages.flatMap((m) =>
    (Array.isArray(m?.parts) ? m.parts : []).flatMap((p) =>
      p?.type === 'subagent' && p.subagent ? [p.subagent] : [],
    ),
  )

/**
 * The text a reload shows at `where`: the text of the message with that id,
 * or the result of the tool call with that id.
 */
function textAt(messages: Chat, where: string) {
  const parts = messages.flatMap((m) =>
    Array.isArray(m?.parts) ? m.parts : [],
  )
  const host = messages.find((m) => m?.id === where)?.parts ?? []
  const result = parts.find((p) => p?.type === 'tool-call' && p.id === where)
    ?.output?.result
  return [
    ...host.flatMap((p) => (p?.type === 'text' ? [String(p.content)] : [])),
    ...(typeof result === 'string' ? [result] : []),
  ].join('\n')
}

const RELOAD_EQUALS_LIVE = 'reload equals live with subagents'
const ONE_HOST = 'one host message with the cards'
const RECORD_CARD = 'a card from its run record'
const SAVED_TEXT = 'saved text without listByParentRun'

const reached = (plan: History, trace: ReadonlyArray<Observation>) => [
  ...reachedStates(plan),
  ...(startsOutOfCallOrder(trace) ? [STATES[14]] : []),
]

const shared = {
  histories: {
    arbitrary: history,
    states: [...STATES],
    runs: 25,
    fixedSeeds: [20261216],
    constructed,
  },
  model,
  driver,
  reached,
}

/** `trace` with `change` applied to the restored chat. */
const restoredAs = (
  trace: ReadonlyArray<Observation>,
  change: (messages: Chat) => Chat,
) =>
  trace.map((o) =>
    o.checkpoint === 'restored chat'
      ? { ...o, value: change(o.value as Chat) }
      : o,
  )

/** `messages` with `change` applied to each card. */
const cardsAs = (messages: Chat, change: (card: Card) => Card): Chat =>
  messages.map((m) => ({
    ...m,
    parts: m.parts.map((p) =>
      p.subagent ? { ...p, subagent: change(p.subagent) } : p,
    ),
  }))

/** `messages` with `change` applied to each tool-call part. */
const callsAs = (messages: Chat, change: (part: Part) => Part): Chat =>
  messages.map((m) => ({
    ...m,
    parts: m.parts.map((p) => (p.type === 'tool-call' ? change(p) : p)),
  }))

oracleProperty<History, Expected>({
  id: 'subagent-reload/reload-equals-live',
  law: {
    statement:
      'For every chat() run with native subagents, reconstructChat over the stored thread equals the chat StreamProcessor built live: messages, ids and subagent cards, leaving out createdAt.',
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL1): reconstructChat over the stored thread equals the live chat for native subagents, routed or handoff, possibly nested: messages, ids, cards; widened to children started by agent tool calls, whose cards sit where live shows them (before the tool results, in start order); live cards carry parentRunId too. 2026-12-17: widened to interrupted runs, failing and erroring children, and a run with no children; reconstructChat marks a waiting tool call 'approval-requested' with its approval record, in a child's card and in main, so the reloaded chat equals live without ChatClient's extra step; when a routed child fails the run, the recorder stores stopReason: 'error' on the host row, so the reload shows it like live, and failing routed children join SL1; when a routed run fails, @tanstack/ai settles its waiting children too, so live shows no prompt that nobody can answer, and SL1 covers that mixed case. The exclusions that now match live (a waiting agent-tool run with a finished sibling, a child that a later model call starts, main waiting after its children) are lifted.",
    limits:
      "One run per thread, so no resumes. Left out: createdAt (two clocks), the reload's documented run data (metadata.tanstack.run and the host row's metadata.tanstack.runId; decision, 2026-12-16), and the live-only hint of a failed tool result (metadata.tanstack.state 'output-error'; decision, 2026-11-12, confirmed 2026-12-17).",
  },
  // The card restore, and the recorder's `startChild`, `saveChild`,
  // `saveParents` and `abort`, which write the run record, the card and the
  // host row it reads. The rest of reconstructChat (pages, run timings)
  // serves promises these histories do not reach.
  owns: [
    'src/subagent-runs.ts#attachSubagentCards',
    'src/subagent-runs.ts#startChild',
    'src/subagent-runs.ts#saveChild',
    'src/subagent-runs.ts#saveParents',
    'src/subagent-runs.ts#abort',
  ],
  ...shared,
  check: (plan, observations) =>
    setupFailure(plan, observations, RELOAD_EQUALS_LIVE) ??
    differs(
      'restored chat',
      RELOAD_EQUALS_LIVE,
      comparable(seen(observations, 'restored chat')?.value),
      comparable(seen(observations, 'live chat')?.value),
      'the reloaded chat differs from the live chat',
    ) ??
    pass,
  calibrations: [
    {
      name: 'the reload loses a card',
      law: RELOAD_EQUALS_LIVE,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          messages.map((m) => ({
            ...m,
            parts: m.parts.filter((p) => p.type !== 'subagent'),
          })),
        ),
    },
    {
      name: "the reload shows a waiting child's call without its approval",
      law: RELOAD_EQUALS_LIVE,
      history: {
        constructed:
          'a routed child waits for an approval beside one that answers',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          cardsAs(messages, (card) => ({
            ...card,
            messages: callsAs(card.messages as Chat, (part) => ({
              ...part,
              state: 'input-complete',
              approval: undefined,
            })),
          })),
        ),
    },
    {
      name: "the reload shows main's waiting call without its approval",
      law: RELOAD_EQUALS_LIVE,
      history: {
        constructed: 'main waits for an approval; the router picks main',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          callsAs(messages, (part) => ({
            ...part,
            state: 'input-complete',
            approval: undefined,
          })),
        ),
    },
    {
      name: 'the reload loses the stop reason of a run a routed child failed',
      law: RELOAD_EQUALS_LIVE,
      history: {
        constructed:
          'a routed child fails the run after some text; the other answers',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          messages.map((m) => (m.id === HOST ? { ...m, metadata: {} } : m)),
        ),
    },
    {
      name: 'the reload shows a stopped child still waiting',
      law: RELOAD_EQUALS_LIVE,
      history: {
        constructed: 'a routed child waits while another fails the run',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          cardsAs(messages, (card) =>
            card.name === childName(0)
              ? {
                  ...card,
                  status: 'suspended',
                  interruptIds: [`approval_${childName(0)}-ask`],
                }
              : card,
          ),
        ),
    },
    {
      name: "the reload puts a later call's card on the first call's message",
      law: RELOAD_EQUALS_LIVE,
      history: {
        constructed:
          'the model calls each agent tool in a model call of its own',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) => {
          const later = messages
            .find((m) => m.id === callsMessage(1))
            ?.parts.filter((p) => p.type === 'subagent')
          return messages.map((m) =>
            m.id === callsMessage(0)
              ? { ...m, parts: [...m.parts, ...(later ?? [])] }
              : m.id === callsMessage(1)
                ? { ...m, parts: m.parts.filter((p) => p.type !== 'subagent') }
                : m,
          )
        }),
    },
    {
      name: 'the reload puts the cards in the order of the calls',
      law: RELOAD_EQUALS_LIVE,
      history: {
        constructed: 'a fast child starts before the child of an earlier call',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          messages.map((m) => {
            const cards = m.parts.filter((p) => p.type === 'subagent')
            const sorted = [...cards].sort((a, b) =>
              String(a.subagent?.name).localeCompare(String(b.subagent?.name)),
            )
            return {
              ...m,
              parts: m.parts.map((p) =>
                p.type === 'subagent' ? (sorted.shift() ?? p) : p,
              ),
            }
          }),
        ),
    },
    {
      name: 'the reload keeps an empty tanstack on a card message',
      law: RELOAD_EQUALS_LIVE,
      history: { constructed: 'a child routes to a grandchild' },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          cardsAs(messages, (card) => ({
            ...card,
            messages: (card.messages as Chat).map((m) => ({
              ...m,
              metadata: { ...m.metadata, tanstack: {} },
            })),
          })),
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'subagent-reload/one-host',
  law: {
    statement:
      "For every chat() run with native subagents, the live chat and the reload show a routed run's cards on one assistant message: the host message with the id chat() sends, or after a handoff the parent's answer (the host row when no answer shows); and each card that an agent tool call started on the message of that call.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: subagent A (handoff to main) is ONE message, the card on the parent's answer, as live shows; subagent B (routed) uses the same host id live and stored, the one chat() sends; a blank handoff answer leaves the cards on the host row assistant:<runId>; a card started by a tool call sits on the call's message. 2026-12-17: widened to interrupted runs, failing and erroring children, and a run with no children; this sentence confirmed.",
    limits: 'Same runs as reload equals live with subagents.',
  },
  owns: ['src/subagent-runs.ts#attachSubagentCards'],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(plan, observations, ONE_HOST)
    if (failed) return failed
    // Children that tool calls start run at once: their start order is not
    // the plan's. Reload equals live compares the order itself.
    const inOrder = (shape: Expected['assistants']) =>
      plan.strategy === 'tool'
        ? shape.map((m) => ({ ...m, cards: [...m.cards].sort() }))
        : shape
    for (const checkpoint of ['live chat', 'restored chat']) {
      const messages = seen(observations, checkpoint)?.value as Chat | undefined
      const verdict = differs(
        checkpoint,
        ONE_HOST,
        inOrder(shapeOf(messages ?? [])),
        inOrder(expected.assistants),
        'the assistant messages are not the one host message with the cards',
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'a handoff shows the cards on a message of their own',
      law: ONE_HOST,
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

// ---------------------------------------------------------------------------
// Laws on stored data that differs from what the run wrote
// ---------------------------------------------------------------------------

/** A run, and how chat() did not write its first child's thread. */
interface RewrittenRun {
  rewrite: Rewrite
  run: History
}
const REWRITES = [
  'first child thread missing',
  'first child head without a card',
  'first child head with a malformed card',
] as const
const rewriteStates: Record<Rewrite, string> = {
  'thread missing': REWRITES[0],
  'head without a card': REWRITES[1],
  'malformed card': REWRITES[2],
}

oracleProperty<RewrittenRun, ReturnType<typeof recordCard>>({
  id: 'subagent-reload/card-from-run-record',
  law: {
    statement:
      "For every chat() run with native subagents whose first child's thread is not one chat() wrote (it is missing, or its head has no valid card), reconstructChat never throws and shows that child's card once, built from its run record: name, status, parentRunId and error, with no description, parentToolCallId, parentSubagentRunId or metadata.",
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: widen SL1 to child threads chat() did not write: the card comes from the run record and the reload never throws.',
    limits:
      'The runs of reload equals live with subagents, with one child or more; only the first child, a direct child, has its thread rewritten. The card is judged by its fields, not its place or messages: the record names no call to put it on.',
  },
  owns: [
    'src/subagent-runs.ts#attachSubagentCards',
    'src/subagent-runs.ts#startChild',
    'src/subagent-runs.ts#saveChild',
  ],
  histories: {
    arbitrary: fc.record({
      rewrite: fc.constantFrom(
        'thread missing' as const,
        'head without a card' as const,
        'malformed card' as const,
      ),
      run: runs(1),
    }),
    states: [...REWRITES],
    measured: [...STATES],
    runs: 25,
    fixedSeeds: [20261216],
    constructed: [
      {
        name: "a routed child's thread is missing",
        enters: [REWRITES[0]],
        build: (g: RewrittenRun): RewrittenRun => ({
          rewrite: 'thread missing',
          run: {
            ...answered(g.run),
            strategy: 'exclusive',
            children: [answer],
          },
        }),
      },
      {
        name: "an agent tool call's child threw, and its head has no card",
        enters: [REWRITES[1]],
        build: (g: RewrittenRun): RewrittenRun => ({
          rewrite: 'head without a card',
          run: {
            ...answered(g.run),
            strategy: 'tool',
            children: [{ ...answer, ends: 'throws' }, answer],
          },
        }),
      },
      {
        name: "a waiting routed child's head has a malformed card",
        enters: [REWRITES[2]],
        build: (g: RewrittenRun): RewrittenRun => ({
          rewrite: 'malformed card',
          run: {
            ...answered(g.run),
            strategy: 'handoff',
            children: [{ ...answer, ends: 'approval' }],
          },
        }),
      },
    ],
  },
  model: ({ run }) => recordCard(run),
  driver: ({ rewrite, run }, observe) =>
    driver(run, observe, { childList: true, rewrite }),
  reached: ({ rewrite, run }, trace) => [
    rewriteStates[rewrite],
    ...reached(run, trace),
  ],
  check: ({ run }, observations, expected) => {
    const failed = setupFailure(run, observations, RECORD_CARD)
    if (failed) return failed
    const live = seen(observations, 'live chat')?.value as Chat
    const id = cardsOf(live).find((card) => card.name === childName(0))?.id
    const restored = seen(observations, 'restored chat')?.value as Chat
    const cards = cardsOf(restored).filter((card) => card.id === id)
    if (cards.length !== 1)
      return violation(
        'restored chat',
        `the reload shows the first child's card ${cards.length} times`,
        RECORD_CARD,
      )
    const [card] = cards
    const {
      messages: _messages,
      id: _id,
      interruptIds: _ids,
      ...fields
    } = card ?? {}
    return (
      differs(
        'restored chat',
        RECORD_CARD,
        fields,
        expected,
        "the first child's card is not the one its run record gives",
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'the card keeps a description that only the stored card held',
      law: RECORD_CARD,
      history: { constructed: "a routed child's thread is missing" },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          cardsAs(messages, (card) => ({ ...card, description: 'Child' })),
        ),
    },
    {
      name: 'the reload drops the card of a child whose thread is missing',
      law: RECORD_CARD,
      history: { constructed: "a routed child's thread is missing" },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          messages.map((m) => ({
            ...m,
            parts: m.parts.filter((p) => p.type !== 'subagent'),
          })),
        ),
    },
  ],
})

const SAVED_STATES = [STATES[0], STATES[6], STATES[12], STATES[17]] as const

oracleProperty<History, ReturnType<typeof savedTexts>>({
  id: 'subagent-reload/saved-text-without-list-by-parent-run',
  law: {
    statement:
      "For every chat() run with native subagents on a run store without listByParentRun, reconstructChat never throws, shows no subagent card, and shows each child's saved text.",
    authority:
      'docs/persistence/store-reference.md, optional run store methods: without listByParentRun "A reload shows the saved child text, without cards."; docs/persistence/chat-persistence-advanced.md: "If the store has no listByParentRun, a reload shows the saved text without the cards." Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: a separate law: the reload shows each child\'s saved text, never cards, and never throws.',
    limits:
      "The runs of reload equals live with subagents. A child's saved text is found by containment, trimmed, in the host row of a routed run or in the result of the child's agent tool call; the host row's layout is not compared. A child that waits or throws saved no text, and an agent tool call's child that fails saved only its error.",
  },
  owns: [
    'src/subagent-runs.ts#attachSubagentCards',
    'src/subagent-runs.ts#saveParents',
  ],
  histories: {
    arbitrary: history,
    states: [...SAVED_STATES],
    measured: STATES.filter(
      (state) => !SAVED_STATES.some((saved) => saved === state),
    ),
    runs: 25,
    fixedSeeds: [20261216],
    constructed: [
      {
        name: 'a child that streams its own chunks and one that answers hand off',
        enters: [STATES[0], STATES[12]],
        build: (g: History): History => ({
          ...answered(g),
          strategy: 'handoff',
          children: [
            { ...answer, kind: 'raw', text: 'fast' },
            { ...answer, text: 'slow' },
          ],
        }),
      },
      {
        // The host row first holds the child that answers, then the text
        // the other child wrote before it failed.
        name: 'a routed child fails after a lookup and some text, beside one that answers first',
        enters: [STATES[17]],
        build: (g: History): History => ({
          ...answered(g),
          strategy: 'exclusive',
          children: [
            { ...answer, text: 'first' },
            { ...answer, callsTool: true, text: 'late', ends: 'errors' },
          ],
        }),
      },
      {
        name: 'agent tool calls start a thinking child and one that streams its own chunks',
        enters: [STATES[6], STATES[12]],
        build: (g: History): History => ({
          ...answered(g),
          strategy: 'tool',
          children: [
            { ...answer, thinks: true },
            { ...answer, kind: 'raw' },
          ],
        }),
      },
    ],
  },
  model: savedTexts,
  driver: (plan, observe) => driver(plan, observe, { childList: false }),
  reached,
  check: (plan, observations, expected) => {
    const failed = setupFailure(plan, observations, SAVED_TEXT)
    if (failed) return failed
    const restored = seen(observations, 'restored chat')?.value as Chat
    if (cardsOf(restored).length > 0)
      return violation(
        'restored chat',
        'the reload shows a subagent card',
        SAVED_TEXT,
      )
    for (const { child, where, pieces } of expected) {
      const shown = textAt(restored, where)
      const missing = pieces.find((piece) => !shown.includes(piece))
      if (missing !== undefined)
        return violation(
          'restored chat',
          `the reload does not show ${child}'s saved text ${JSON.stringify(missing)}`,
          SAVED_TEXT,
        )
    }
    return pass
  },
  calibrations: [
    {
      name: 'the reload shows a card without listByParentRun',
      law: SAVED_TEXT,
      history: {
        constructed:
          'a child that streams its own chunks and one that answers hand off',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          messages.map((m) =>
            m.id === HOST
              ? {
                  ...m,
                  parts: [
                    ...m.parts,
                    { type: 'subagent', subagent: { name: childName(0) } },
                  ],
                }
              : m,
          ),
        ),
    },
    {
      name: "the reload loses a child's saved text",
      law: SAVED_TEXT,
      history: {
        constructed:
          'agent tool calls start a thinking child and one that streams its own chunks',
      },
      corrupt: (trace) =>
        restoredAs(trace, (messages) =>
          callsAs(messages, (part) => ({ ...part, output: { result: '' } })),
        ),
    },
  ],
})
