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
import { EventSchemas } from '@ag-ui/core/schemas'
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
import { wireSubagentRunId } from '../src/utilities/subagent-wire'
import { chatParamsFromRequestBody } from '../src/utilities/chat-params'
import { EventType } from '../src/types'
import type { ChatMiddleware } from '../src/activities/chat/middleware/types'
import type { ModelMessage, StreamChunk, Tool, UIMessage } from '../src/types'
import { data, seen } from './chat-reload.oracle-model'
import type { Chat } from './chat-reload.oracle-model'

interface NativeChild {
  /** The child thinks before it answers. */
  thinks: boolean
  /** The child calls a server tool, then answers. */
  callsTool: boolean
  text: string
  /** The child answers; its last model call fails after its text; it calls
   * a tool that needs approval, so the run waits for the answer; or its run
   * throws an MCP input request, so the run waits for the input. */
  ends: 'answers' | 'fails' | 'waits' | 'asks input'
  /** The child's adapter passes a child run of its own through (a harness
   * child, whose card sits inside the child's card) before it answers. */
  harness: boolean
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
  /** After a handoff, main's answer fails after its text, so the run ends
   * with RUN_ERROR (main waits instead when both are set). */
  mainFails: boolean
  /** A server echoes the client's chat as a MESSAGES_SNAPSHOT (the AG-UI
   * wire of its UI messages) after the children, before main answers: in a
   * routed run before main's first event, in an agent tool call run with
   * the first other event after the tool results. */
  echo: boolean
  /** After the run, the user sends a second message; main answers it with a
   * call of the tool that needs approval, so the second run ends on its
   * interrupt snapshot. */
  again: boolean
  /** What the second message's request sends: the chat the client shows,
   * that chat on the AG-UI wire (as a server reads a request body), or, for
   * a server with a store, the stored thread (the first run's transcript,
   * as onFinish gets it) and the user's message. With `stored parts` or
   * `stored bare` or `stored empty`, the stored thread also keeps the
   * children's wire rows after an older host row, as ai-persistence keeps
   * them: a row with no metadata whose content is parts with text of its
   * own, empty text, or no parts. */
  againFrom?:
    | 'chat'
    | 'wire'
    | 'stored'
    | 'stored parts'
    | 'stored bare'
    | 'stored empty'
  /** A store keeps the routed run: the middleware has the routed persistence
   * hooks, which a test double records. Only the store law sets it. */
  stores?: boolean
  /** A routed run: the request sends no runId, so chat() makes one. */
  noRunId?: boolean
  /** The first child starts its grandchild with an agent tool call (no
   * router), so the grandchild's card has no metadata. */
  nestsByTool?: boolean
  /** A routed child waits for an approval: the client approves it, and the
   * next request resumes the run with the chat the client shows (no store). */
  resumes: boolean
}

const nativeWords = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 })

const nativeChild = (
  ends: fc.Arbitrary<NativeChild['ends']>,
  harness: fc.Arbitrary<boolean>,
) =>
  fc.record({
    thinks: fc.boolean(),
    callsTool: fc.boolean(),
    text: nativeWords,
    ends,
    harness,
  })

const nativeChildren = (
  ends: fc.Arbitrary<NativeChild['ends']>,
  harness: fc.Arbitrary<boolean> = fc.constant(false),
) => fc.array(nativeChild(ends, harness), { minLength: 1, maxLength: 2 })

// Children that answer, in one model call: the runs of the laws on one
// run, onFinish and the history text.
const nativeRun: fc.Arbitrary<NativeRun> = fc.record({
  strategy: fc.constantFrom(
    'exclusive' as const,
    'handoff' as const,
    'tool' as const,
  ),
  children: nativeChildren(fc.constant('answers' as const), fc.boolean()),
  nested: fc.boolean(),
  mainText: nativeWords,
  split: fc.constant(false),
  mainWaits: fc.constant(false),
  mainFails: fc.constant(false),
  echo: fc.constant(false),
  again: fc.constant(false),
  noRunId: fc.boolean(),
  resumes: fc.constant(false),
  nestsByTool: fc.boolean(),
})

// The routed runs of the wider laws: children that answer, fail, or wait
// for an approval or for input; main that waits after a handoff.
const wideExclusiveFields = {
  strategy: fc.constant('exclusive' as const),
  children: nativeChildren(
    fc.constantFrom(
      'answers' as const,
      'fails' as const,
      'waits' as const,
      'asks input' as const,
    ),
  ),
  nested: fc.boolean(),
  mainText: nativeWords,
  split: fc.constant(false),
  mainWaits: fc.constant(false),
  mainFails: fc.constant(false),
  echo: fc.boolean(),
  again: fc.boolean(),
  againFrom: fc.constantFrom(
    'chat' as const,
    'wire' as const,
    'stored' as const,
    'stored parts' as const,
    'stored bare' as const,
    'stored empty' as const,
  ),
  resumes: fc.boolean(),
}

const wideHandoffFields = {
  strategy: fc.constant('handoff' as const),
  children: nativeChildren(fc.constant('answers' as const)),
  nested: fc.boolean(),
  mainText: nativeWords,
  split: fc.constant(false),
  mainWaits: fc.boolean(),
  mainFails: fc.boolean(),
  echo: fc.boolean(),
  again: fc.boolean(),
  againFrom: fc.constantFrom(
    'chat' as const,
    'wire' as const,
    'stored' as const,
    'stored parts' as const,
    'stored bare' as const,
    'stored empty' as const,
  ),
  resumes: fc.constant(false),
}

const wideExclusive: fc.Arbitrary<NativeRun> = fc.record(wideExclusiveFields)

const wideHandoff: fc.Arbitrary<NativeRun> = fc.record(wideHandoffFields)

/** The routed runs of one request, with a store that keeps them. */
const oneStoredRequest = {
  again: fc.constant(false),
  stores: fc.constant(true),
  resumes: fc.constant(false),
}

const storedRun: fc.Arbitrary<NativeRun> = fc.oneof(
  fc.record({ ...wideExclusiveFields, ...oneStoredRequest }),
  fc.record({ ...wideHandoffFields, ...oneStoredRequest }),
)

// The runs of the laws on where the cards sit and how they end: also a
// routed child that fails, agent tool calls in model calls of their own, and
// a child that waits for an approval beside the others.
const nativeRunWide: fc.Arbitrary<NativeRun> = fc.oneof(
  wideExclusive,
  wideHandoff,
  fc.record({
    strategy: fc.constant('tool' as const),
    children: nativeChildren(
      fc.constantFrom('answers' as const, 'waits' as const),
    ),
    nested: fc.boolean(),
    mainText: nativeWords,
    split: fc.boolean(),
    mainWaits: fc.constant(false),
    mainFails: fc.constant(false),
    echo: fc.boolean(),
    again: fc.boolean(),
    againFrom: fc.constantFrom(
      'chat' as const,
      'wire' as const,
      'stored' as const,
      'stored parts' as const,
      'stored bare' as const,
      'stored empty' as const,
    ),
    resumes: fc.constant(false),
  }),
)

/** How child i ends: a child that routes to a grandchild answers. */
const endsOf = (plan: NativeRun, i: number) =>
  i === 0 && plan.nested ? 'answers' : (plan.children[i]?.ends ?? 'answers')

/** A routed child fails, so the run ends with RUN_ERROR. */
const failsRun = (plan: NativeRun) =>
  plan.strategy === 'exclusive' &&
  plan.children.some((_, i) => endsOf(plan, i) === 'fails')

/** Main's answer after a handoff fails, so the run ends with RUN_ERROR. */
const mainFailsRun = (plan: NativeRun) =>
  plan.strategy === 'handoff' && plan.mainFails && !plan.mainWaits

/** A routed child waits for an approval and nothing fails or waits for
 * input, so the client approves each waiting call and the next request
 * resumes the run. */
const resumesRun = (plan: NativeRun) =>
  plan.resumes &&
  plan.strategy === 'exclusive' &&
  plan.children.some((_, i) => endsOf(plan, i) === 'waits') &&
  plan.children.every((_, i) => endsOf(plan, i) !== 'fails') &&
  plan.children.every((_, i) => endsOf(plan, i) !== 'asks input')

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

/** The state of a child whose adapter passes a harness child through; the
 * narrow runs reach it. */
const HARNESS_STATE = 'a child passes a harness child through'

/** The state of a routed request that sends no runId; the narrow runs
 * reach it. */
const NO_RUN_STATE = 'a routed request sends no run id'

/** The state of a child that starts its grandchild with an agent tool
 * call; the narrow runs reach it. */
const NESTS_BY_TOOL_STATE =
  'a child starts its grandchild with an agent tool call'

/** The states only the wider runs of the card laws reach. */
const WIDE_STATES = [
  'routed child fails',
  'child waits beside a finished agent tool call',
  'agent tool calls in model calls of their own',
  'main waits for an approval after a handoff',
  'a routed child waits for an approval',
  'a routed child waits beside one that fails',
  'a server echoes the chat during a routed run',
  'the user sends a second message after the run',
  'a routed child waits for input',
  'a routed child waits for input beside one that fails',
  'a server echoes the chat after agent tool results',
  "main's answer fails after a handoff",
  'the client approves a routed child, and the next request resumes the run',
  'the second message goes to the stored thread of a routed run',
  'the second message carries the chat on the AG-UI wire after a routed run',
  "the second message goes to a stored thread with the children's rows and an older host row",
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
  const routedInput =
    plan.strategy === 'exclusive' &&
    plan.children.some((_, i) => endsOf(plan, i) === 'asks input')
  // An agent tool call that gets its result, after which the echo comes.
  const answersCall = plan.children
    .slice(0, started)
    .some((_, i) => endsOf(plan, i) === 'answers')
  const harnessed = plan.children.some(
    (child, i) => child.harness && !(i === 0 && plan.nested),
  )
  return [
    ...(harnessed ? [HARNESS_STATE] : []),
    ...(omitsRunId(plan) ? [NO_RUN_STATE] : []),
    ...(plan.nested && plan.nestsByTool ? [NESTS_BY_TOOL_STATE] : []),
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
    ...(plan.echo && plan.strategy !== 'tool' ? [WIDE_STATES[6]] : []),
    ...(asksAgain(plan) ? [WIDE_STATES[7]] : []),
    ...(routedInput ? [WIDE_STATES[8]] : []),
    ...(routedInput && failsRun(plan) ? [WIDE_STATES[9]] : []),
    ...(plan.echo && plan.strategy === 'tool' && answersCall
      ? [WIDE_STATES[10]]
      : []),
    ...(mainFailsRun(plan) ? [WIDE_STATES[11]] : []),
    ...(resumesRun(plan) ? [WIDE_STATES[12]] : []),
    ...(asksAgain(plan) &&
    plan.againFrom === 'stored' &&
    plan.strategy !== 'tool'
      ? [WIDE_STATES[13]]
      : []),
    ...(asksAgain(plan) && plan.againFrom === 'wire' && plan.strategy !== 'tool'
      ? [WIDE_STATES[14]]
      : []),
    ...(keepsChildRows(plan) ? [WIDE_STATES[15]] : []),
  ]
}

/** The second message goes to a stored thread that keeps the children's
 * wire rows after an older host row. */
const keepsChildRows = (plan: NativeRun) =>
  asksAgain(plan) &&
  (plan.againFrom === 'stored parts' ||
    plan.againFrom === 'stored bare' ||
    plan.againFrom === 'stored empty') &&
  plan.strategy !== 'tool'

/** The own text of an older host row. */
const OLDER_HOST_TEXT = 'Older notes.'

const nativeAnswer: NativeChild = {
  thinks: false,
  callsTool: false,
  text: 'done',
  ends: 'answers',
  harness: false,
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
      // The router starts the grandchild, not an agent tool call. The wide
      // runs have no such key.
      ...(g.nestsByTool === undefined ? {} : { nestsByTool: false }),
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
    // The grandchild's card has no metadata.
    name: 'a routed child starts its grandchild with an agent tool call',
    enters: [NATIVE_STATES[1], NATIVE_STATES[4], NESTS_BY_TOOL_STATE],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [nativeAnswer, { ...nativeAnswer, text: 'second' }],
      nested: true,
      nestsByTool: true,
    }),
  },
  {
    // chat() makes the run id, and the whole run names it.
    name: 'a routed run whose request sends no run id',
    enters: [NATIVE_STATES[1], NATIVE_STATES[3], NO_RUN_STATE],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: false,
      noRunId: true,
    }),
  },
  {
    // The child's adapter keeps the harness child's history.
    name: 'a routed child passes a harness child through',
    enters: [NATIVE_STATES[1], HARNESS_STATE],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [{ ...nativeAnswer, harness: true }, nativeAnswer],
      nested: false,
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
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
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
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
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
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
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
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
    }),
  },
  {
    // The failed answer is blank, and still keeps the cards.
    name: "main's blank answer fails after two children hand off",
    enters: [NATIVE_STATES[0], NATIVE_STATES[3], WIDE_STATES[11]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'handoff',
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: false,
      mainText: ' ',
      split: false,
      mainWaits: false,
      mainFails: true,
      resumes: false,
      echo: false,
      again: false,
    }),
  },
  {
    // The echo holds the host row and the children's wire messages.
    name: 'a server echoes the chat before main answers two children',
    enters: [NATIVE_STATES[0], NATIVE_STATES[3], WIDE_STATES[6]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'handoff',
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: false,
      mainText: 'Main',
      split: false,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: true,
      again: false,
    }),
  },
  {
    // The echo holds the calls message with its cards and tool results.
    name: 'a server echoes the chat after two agent tool results',
    enters: [NATIVE_STATES[2], NATIVE_STATES[3], WIDE_STATES[10]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'tool',
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: false,
      mainText: 'Main',
      split: false,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: true,
      again: false,
    }),
  },
  {
    // The echo comes before the second agent tool call.
    name: 'a server echoes the chat between agent tool calls of their own',
    enters: [
      NATIVE_STATES[2],
      NATIVE_STATES[3],
      WIDE_STATES[2],
      WIDE_STATES[10],
    ],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'tool',
      children: [nativeAnswer, { ...nativeAnswer, text: 'second' }],
      nested: false,
      mainText: 'Main',
      split: true,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: true,
      again: false,
    }),
  },
  {
    name: 'a server echoes the chat of a routed run with a grandchild',
    enters: [NATIVE_STATES[1], NATIVE_STATES[4], WIDE_STATES[6]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [nativeAnswer],
      nested: true,
      split: false,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: true,
      again: false,
    }),
  },
  ...(['exclusive', 'handoff', 'tool'] as const).map((strategy) => ({
    // The second run's interrupt snapshot holds the first run's rows, where
    // chat() folded the cards into text for the model.
    name: `the user sends a second message after a ${strategy} run`,
    enters: [
      strategy === 'exclusive'
        ? NATIVE_STATES[1]
        : strategy === 'handoff'
          ? NATIVE_STATES[0]
          : NATIVE_STATES[2],
      NATIVE_STATES[3],
      WIDE_STATES[7],
    ],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy,
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: false,
      mainText: 'Main',
      split: false,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: false,
      again: true,
      againFrom: 'chat' as const,
    }),
  })),
  ...(['exclusive', 'handoff'] as const).flatMap((strategy) =>
    (['stored', 'wire'] as const).map((from) => ({
      // The host row holds the children's text for the model (the stored
      // host row, or the row chat() folds from the cards on the wire), and
      // the card message that main's answer took over keeps its cards.
      name:
        from === 'stored'
          ? `the user sends a second message to the stored thread of a ${strategy} run`
          : `the user sends a second message on the AG-UI wire after a ${strategy} run`,
      enters: [
        strategy === 'exclusive' ? NATIVE_STATES[1] : NATIVE_STATES[0],
        NATIVE_STATES[3],
        WIDE_STATES[7],
        from === 'stored' ? WIDE_STATES[13] : WIDE_STATES[14],
      ],
      build: (g: NativeRun): NativeRun => ({
        ...g,
        strategy,
        children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
        nested: false,
        mainText: 'Main',
        split: false,
        mainWaits: false,
        mainFails: false,
        resumes: false,
        echo: false,
        again: true,
        againFrom: from,
      }),
    })),
  ),
  ...(
    [
      ['exclusive', 'stored parts'],
      ['exclusive', 'stored bare'],
      ['exclusive', 'stored empty'],
      ['handoff', 'stored parts'],
    ] as const
  ).map(([strategy, from]) => ({
    // chat() folds the children's rows into the older host row, before its
    // own text; a client that shows the cards drops the folded text.
    name: `the user sends a second message to a ${strategy} run's stored thread with the children's rows (${from})`,
    enters: [
      strategy === 'exclusive' ? NATIVE_STATES[1] : NATIVE_STATES[0],
      NATIVE_STATES[3],
      WIDE_STATES[7],
      WIDE_STATES[15],
    ],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy,
      children: [nativeAnswer, { ...nativeAnswer, thinks: true }],
      nested: false,
      mainText: 'Main',
      split: false,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: false,
      again: true,
      againFrom: from,
    }),
  })),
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
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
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
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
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
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
    }),
  },
  {
    // The resume takes the plan from the cards, not from the router.
    name: 'the client approves a routed child, and the next request resumes the run',
    enters: [
      NATIVE_STATES[1],
      NATIVE_STATES[3],
      WIDE_STATES[4],
      WIDE_STATES[12],
    ],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [
        { ...nativeAnswer, ends: 'waits' },
        { ...nativeAnswer, thinks: true, callsTool: true },
      ],
      nested: false,
      split: false,
      mainWaits: false,
      mainFails: false,
      echo: false,
      again: false,
      resumes: true,
    }),
  },
  {
    name: 'the client approves two routed children, and the next request resumes the run',
    enters: [
      NATIVE_STATES[1],
      NATIVE_STATES[3],
      WIDE_STATES[4],
      WIDE_STATES[12],
    ],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [
        { ...nativeAnswer, ends: 'waits' },
        { ...nativeAnswer, text: 'second', ends: 'waits' },
      ],
      nested: false,
      split: false,
      mainWaits: false,
      mainFails: false,
      echo: false,
      again: false,
      resumes: true,
    }),
  },
  {
    // The input interrupt has no tool call.
    name: 'a routed child waits for input beside one that answers',
    enters: [NATIVE_STATES[1], NATIVE_STATES[3], WIDE_STATES[8]],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [{ ...nativeAnswer, ends: 'asks input' }, nativeAnswer],
      nested: false,
      split: false,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
    }),
  },
  {
    // The stopped child has no call to cancel.
    name: 'a routed child waits for input beside one that fails',
    enters: [
      NATIVE_STATES[1],
      NATIVE_STATES[3],
      WIDE_STATES[0],
      WIDE_STATES[8],
      WIDE_STATES[9],
    ],
    build: (g: NativeRun): NativeRun => ({
      ...g,
      strategy: 'exclusive',
      children: [
        { ...nativeAnswer, ends: 'asks input' },
        { ...nativeAnswer, thinks: true, ends: 'fails' },
      ],
      nested: false,
      split: false,
      mainWaits: false,
      mainFails: false,
      resumes: false,
      echo: false,
      again: false,
    }),
  },
]

const NATIVE_RUN_ID = 'run-1'

/** A routed request that sends no runId. */
const omitsRunId = (plan: NativeRun) =>
  plan.noRunId === true && plan.strategy !== 'tool'

/** The run's id: the request's, or the one a routed chat() makes when the
 * request sends none (run- and the clock, which stands at 0). */
const runIdOf = (plan: NativeRun) =>
  omitsRunId(plan) ? 'run-0' : NATIVE_RUN_ID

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
  /** The child's calls that wait for an approval. */
  waiting: Array<string>
  /** The child's calls whose result says they were cancelled. */
  cancelled: Array<string>
}

/** An input interrupt's id names its card's run, which the check writes
 * as this. */
const OWN_RUN = '<own run>'

/** How each started child's card ends: a routed run that a child fails
 * stops the children that wait, and cancels their waiting calls, so no card
 * waits for an answer. A child that waits for input has no call. */
function nativeCardEnds(plan: NativeRun): Array<CardEnd> {
  const fails = failsRun(plan)
  return plan.children.slice(0, startedChildren(plan)).map((_, i) => {
    const name = nativeName(i)
    const ends = endsOf(plan, i)
    const none = { waiting: [], cancelled: [] }
    if (ends === 'answers') return { name, status: 'finished', ...none }
    if (ends === 'fails') return { name, status: 'error', ...none }
    if (ends === 'asks input')
      return fails
        ? { name, status: 'error', ...none }
        : {
            name,
            status: 'suspended',
            interruptIds: [`mcp_input_${OWN_RUN}`],
            ...none,
          }
    const ask = `${name}-ask`
    if (fails) return { name, status: 'error', waiting: [], cancelled: [ask] }
    // The client approves the call, and the resumed child answers.
    if (resumesRun(plan)) return { name, status: 'finished', ...none }
    return {
      name,
      status: 'suspended',
      interruptIds: [`approval_${ask}`],
      waiting: [ask],
      cancelled: [],
    }
  })
}

/** The message of model call n's agent tool calls (counted from 1). */
const callsMessage = (plan: NativeRun, n: number) =>
  plan.split ? `main-calls-${n}` : 'main-calls'

/** The first run ends on its own, so the user sends a second message. */
const asksAgain = (plan: NativeRun) =>
  plan.again &&
  !failsRun(plan) &&
  !mainFailsRun(plan) &&
  !waitsRun(plan) &&
  !plan.mainWaits &&
  !plan.children.some((_, i) => endsOf(plan, i) !== 'answers')

/** Main's answer to the second message: the call that waits for approval. */
const AGAIN = { id: 'main-again', cards: [] }

function nativeModel(plan: NativeRun): NativeExpected {
  const expected = firstRunModel(plan)
  if (!asksAgain(plan)) return expected
  // An older host row's own text is no folded card text: it shows beside
  // the cards when the host message shows them.
  const host = `assistant:${runIdOf(plan)}`
  const assistants =
    keepsChildRows(plan) && plan.againFrom === 'stored parts'
      ? expected.assistants.map((m) =>
          m.id === host ? { ...m, text: OLDER_HOST_TEXT } : m,
        )
      : expected.assistants
  return { ...expected, assistants: [...assistants, AGAIN] }
}

function firstRunModel(plan: NativeRun): NativeExpected {
  const started = startedChildren(plan)
  const cards = plan.children.slice(0, started).map((_, i) => nativeName(i))
  const host = { id: `assistant:${runIdOf(plan)}`, cards }
  const blank = plan.mainText.trim() === ''
  const fails = failsRun(plan) || mainFailsRun(plan)
  const ends = nativeCardEnds(plan)
  // A child fails in its last model call, which names the error; main's
  // answer fails in main's call.
  const causes = mainFailsRun(plan)
    ? [`${NATIVE_RUN_ID} failed`]
    : plan.children.flatMap((spec, i) =>
        fails && endsOf(plan, i) === 'fails'
          ? [`${nativeName(i)}-${spec.callsTool ? 2 : 1} failed`]
          : [],
      )
  // One run: its RUN_STARTED, then its final RUN_FINISHED. Agent tool calls
  // are a tool turn of the agent loop, which ends with its own RUN_FINISHED.
  // (The one-run law runs only children that answer, in one model call.)
  const run = runIdOf(plan)
  const lifecycle = [
    `RUN_STARTED ${run}`,
    ...(plan.strategy === 'tool' ? [`RUN_FINISHED ${run}`] : []),
    `RUN_FINISHED ${run}`,
  ]
  // A routed run shows its cards on the host message chat() names, also when
  // a child fails. A handoff shows them on main's answer, unless that answer
  // is blank. Agent tool calls put each card on the message of its call; a
  // blank answer, or a run that waits, has no answer message.
  if (plan.strategy === 'exclusive')
    return { lifecycle, assistants: [host], fails, causes, cards: ends }
  // A failed answer keeps the cards, also when it is blank: the chat keeps
  // the messages of a failed run as they are, so the error shows.
  if (plan.strategy === 'handoff')
    return {
      lifecycle,
      assistants: [
        plan.mainWaits
          ? { id: 'main-answer', cards }
          : blank && !mainFailsRun(plan)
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

/** A model that plays one script per call. Main's model names the run that
 * chat() gives it, as a real adapter does. */
function nativeScripted(
  scripts: Array<Array<StreamChunk>>,
  ownRunId = false,
): AnyTextAdapter {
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
    chatStream: (options) => {
      const script = scripts[call++] ?? []
      const runId = ownRunId ? options.runId : undefined
      return (async function* () {
        await Promise.resolve()
        for (const chunk of script)
          yield runId !== undefined &&
          (chunk.type === EventType.RUN_STARTED ||
            chunk.type === EventType.RUN_FINISHED)
            ? { ...chunk, runId }
            : chunk
      })()
    },
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
  } satisfies AnyTextAdapter
}

function nativeCall(
  runId: string,
  body: Array<StreamChunk>,
  finishReason: 'stop' | 'tool_calls' | 'error',
  usage?: typeof CHILD_USAGE,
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
          ...(usage && { usage }),
        },
  ]
}

/** What each finished model call of a child spends. */
const CHILD_USAGE = { promptTokens: 1, completionTokens: 2, totalTokens: 3 }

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

/** The text of a harness child, longer than any generated text. */
const HARNESS_TEXT = 'the harness child note'

/** A child run that an adapter passes through: its chunks carry its
 * subagentRunId, and chat() marks its card as the adapter's. */
function nativeHarness(subagentRunId: string): Array<StreamChunk> {
  const messageId = `${subagentRunId}-msg`
  const own = { ...nativeAt, subagentRunId }
  return [
    { ...own, type: EventType.SUBAGENT_STARTED, name: 'harness' },
    {
      ...own,
      type: EventType.TEXT_MESSAGE_START,
      messageId,
      role: 'assistant',
    },
    {
      ...own,
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId,
      delta: HARNESS_TEXT,
    },
    { ...own, type: EventType.TEXT_MESSAGE_END, messageId },
    { ...own, type: EventType.SUBAGENT_FINISHED },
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
 * after its text, its first one calls the tool that needs approval, or its
 * run throws an MCP input request (the shape of MCPInputRequiredError). */
function nativeChildAgent(name: string, spec: NativeChild): DefinedAgent {
  if (spec.ends === 'asks input')
    return defineAgent({
      name,
      description: `Child ${name}`,
      run: () => {
        throw Object.assign(new Error('Which file?'), {
          name: 'MCPInputRequiredError',
          kind: 'form',
          request: { message: 'Which file?' },
        })
      },
    })
  const waits = spec.ends === 'waits'
  const first: Array<StreamChunk> = [
    ...(spec.thinks ? nativeThinking(`${name}-thinking`) : []),
    ...(spec.harness ? nativeHarness(`${name}-harness`) : []),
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
      CHILD_USAGE,
    ),
    ...(spec.callsTool && !waits
      ? [
          nativeCall(
            `${name}-2`,
            nativeText(`${name}-msg-2`, spec.text),
            last,
            CHILD_USAGE,
          ),
        ]
      : []),
  ]
  // After the approval, the resumed child answers.
  const resumed = [
    nativeCall(
      `${name}-2`,
      nativeText(`${name}-msg-2`, spec.text),
      'stop',
      CHILD_USAGE,
    ),
  ]
  return defineAgent({
    name,
    description: `Child ${name}`,
    run: (ctx) =>
      chat({
        adapter: nativeScripted(ctx.resume ? resumed : scripts),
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

/** A child that starts its own grandchild with an agent tool call, then
 * answers. */
function nativeToolRoutingAgent(name: string, text: string): DefinedAgent {
  const grand = nativeChildAgent(`${name}-grand`, nativeAnswer)
  const scripts = [
    nativeCall(
      `${name}-1`,
      nativeToolCall(
        `${name}-grand-call`,
        grand.name,
        `${name}-msg-1`,
        '{"prompt":"Go"}',
      ),
      'tool_calls',
      CHILD_USAGE,
    ),
    nativeCall(
      `${name}-2`,
      nativeText(`${name}-msg-2`, text),
      'stop',
      CHILD_USAGE,
    ),
  ]
  return defineAgent({
    name,
    description: `Router ${name}`,
    run: (ctx) =>
      chat({
        adapter: nativeScripted(scripts),
        messages: ctx.messages,
        threadId: ctx.threadId,
        runId: ctx.runId,
        parentRunId: ctx.parentRunId,
        subagentRunId: ctx.subagentRunId,
        resume: ctx.resume,
        subagents: { agents: [grand] },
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

/** A public run event as the run law reads it, with the run it names; a
 * child's events are its own. */
function nativeLifecycleEvent(chunk: StreamChunk): string | undefined {
  if ('subagentRunId' in chunk && chunk.subagentRunId !== undefined)
    return undefined
  if (chunk.type === EventType.RUN_ERROR) return chunk.type
  return chunk.type === EventType.RUN_STARTED ||
    chunk.type === EventType.RUN_FINISHED
    ? `${chunk.type} ${chunk.runId}`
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
    // The client opens its placeholder for the answer, as useChat does.
    processor.prepareAssistantMessage()
    const agents = plan.children.map((spec, i) =>
      i === 0 && plan.nested
        ? plan.nestsByTool
          ? nativeToolRoutingAgent(nativeName(i), spec.text)
          : nativeRoutingAgent(nativeName(i))
        : nativeChildAgent(nativeName(i), spec),
    )
    // Main answers, calls the tool that needs approval, so the run waits,
    // or fails after its text.
    const answers = [
      nativeCall(
        NATIVE_RUN_ID,
        plan.mainWaits
          ? nativeToolCall('main-ask', 'approve', 'main-answer', '{}')
          : nativeText('main-answer', plan.mainText),
        plan.mainWaits ? 'tool_calls' : mainFailsRun(plan) ? 'error' : 'stop',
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
    const firstRun =
      plan.strategy === 'exclusive'
        ? []
        : plan.strategy === 'handoff'
          ? answers
          : [...toolTurns, ...answers]
    const main = nativeScripted(
      [
        ...firstRun,
        ...(asksAgain(plan)
          ? [
              nativeCall(
                'run-2',
                nativeToolCall('again-ask', 'approve', AGAIN.id, '{}'),
                'tool_calls',
              ),
            ]
          : []),
      ],
      true,
    )
    const lifecycle: Array<string> = []
    // The children of this run, in the order they started.
    const starts: Array<string> = []
    const runErrors: Array<string> = []
    // Every event of the chat() streams, in stream order.
    const events: Array<StreamChunk> = []
    // What the routed persistence hooks get, in call order.
    const storeCalls: Array<{ hook: string; input: unknown }> = []
    const record = (hook: string) => async (input: object) => {
      // An error keeps only its message.
      const error = 'error' in input ? input.error : undefined
      storeCalls.push({
        hook,
        input:
          error instanceof Error ? { ...input, error: error.message } : input,
      })
    }
    const store: ChatMiddleware = {
      name: 'routed-store',
      routedSubagentPersistence: {
        start: record('start'),
        chunk: record('chunk'),
        finish: record('finish'),
        suspend: record('suspend'),
        abort: record('abort'),
      },
    }
    let echoed = false
    // The results of agent tool calls so far.
    let agentResults = 0
    let finishes = 0
    let transcript: Array<ModelMessage> = []
    // The stored thread that the second request sends, with child rows.
    let storedThread: Array<ModelMessage> | undefined
    // The router's calls in each request.
    const routerCalls = [0]
    const router = () => {
      routerCalls[routerCalls.length - 1]!++
      return agents.map((agent) => agent.name)
    }
    const countFinish: ChatMiddleware = {
      name: 'count-finish',
      onFinish: (ctx) => {
        finishes++
        transcript = [...ctx.messages]
      },
    }
    try {
      for await (const chunk of chat({
        adapter: main,
        threadId: 'desk',
        ...(!omitsRunId(plan) && { runId: NATIVE_RUN_ID }),
        messages: [{ id: 'u1', role: 'user', content: 'Go' }],
        ...(plan.mainWaits && { tools: [nativeApprove] }),
        middleware: [countFinish, ...(plan.stores ? [store] : [])],
        subagents:
          plan.strategy === 'tool'
            ? { agents }
            : { agents, router, strategy: plan.strategy },
      })) {
        if (
          chunk.type === EventType.SUBAGENT_STARTED &&
          chunk.parentSubagentRunId === undefined
        )
          starts.push(chunk.name)
        // The echo comes after the children, before main's first event or
        // the run's end: a chunk of the run that is no child's. After agent
        // tool calls, it waits for their results: it comes with the first
        // other event after them.
        const isChildEvent =
          ('subagentRunId' in chunk && chunk.subagentRunId !== undefined) ||
          chunk.type === EventType.SUBAGENT_FINISHED ||
          chunk.type === EventType.SUBAGENT_ERROR
        const isResult = chunk.type === EventType.TOOL_CALL_RESULT
        const echoPoint =
          plan.strategy !== 'tool' || (agentResults > 0 && !isResult)
        if (isResult && !isChildEvent && starts.length > 0) agentResults++
        if (
          plan.echo &&
          !echoed &&
          starts.length > 0 &&
          !isChildEvent &&
          echoPoint
        ) {
          echoed = true
          processor.processChunk({
            type: EventType.MESSAGES_SNAPSHOT,
            messages: uiMessagesToWire(processor.getMessages()),
            timestamp: 0,
          })
        }
        const event = nativeLifecycleEvent(chunk)
        if (event !== undefined) lifecycle.push(event)
        if (chunk.type === EventType.RUN_ERROR) runErrors.push(chunk.message)
        events.push(chunk)
        processor.processChunk(chunk)
      }
      processor.finalizeStream()
      // The client approves each waiting call of a routed child, and the
      // next request resumes the run with the chat the client shows.
      if (resumesRun(plan)) {
        const asks = plan.children.flatMap((_, i) =>
          endsOf(plan, i) === 'waits' ? [`approval_${nativeName(i)}-ask`] : [],
        )
        for (const id of asks) processor.addToolApprovalResponse(id, true)
        processor.prepareAssistantMessage()
        routerCalls.push(0)
        for await (const chunk of chat({
          adapter: main,
          threadId: 'desk',
          runId: 'run-2',
          parentRunId: NATIVE_RUN_ID,
          messages: processor.getMessages(),
          resume: asks.map((interruptId) => ({
            interruptId,
            status: 'resolved' as const,
            payload: true,
          })),
          middleware: [countFinish],
          subagents: { agents, router, strategy: 'exclusive' },
        })) {
          if (chunk.type === EventType.RUN_ERROR) runErrors.push(chunk.message)
          events.push(chunk)
          processor.processChunk(chunk)
        }
        processor.finalizeStream()
      }
      // The second message: a new request with the chat the client shows.
      if (asksAgain(plan)) {
        processor.addUserMessage('Again', 'u2')
        processor.prepareAssistantMessage()
        const again = { id: 'u2', role: 'user' as const, content: 'Again' }
        if (keepsChildRows(plan)) {
          // The children's wire rows, after an older host row: no metadata,
          // content that is parts with text of its own, or empty.
          const childRows = uiMessagesToWire(processor.getMessages()).filter(
            (message) => wireSubagentRunId(message) !== undefined,
          )
          const host = `assistant:${runIdOf(plan)}`
          storedThread = [
            ...transcript.flatMap(
              (row): Array<ModelMessage> =>
                row.id === host
                  ? [
                      {
                        id: host,
                        role: 'assistant',
                        content:
                          plan.againFrom === 'stored parts'
                            ? [{ type: 'text', content: OLDER_HOST_TEXT }]
                            : plan.againFrom === 'stored empty'
                              ? []
                              : '',
                      },
                      ...(childRows as Array<ModelMessage>),
                    ]
                  : [row],
            ),
            again,
          ]
        }
        for await (const chunk of chat({
          adapter: main,
          threadId: 'desk',
          runId: 'run-2',
          messages:
            storedThread !== undefined
              ? storedThread
              : plan.againFrom === 'stored'
                ? [...transcript, again]
                : plan.againFrom === 'wire'
                  ? (
                      await chatParamsFromRequestBody({
                        threadId: 'desk',
                        runId: 'run-2',
                        messages: uiMessagesToWire(processor.getMessages()),
                        tools: [],
                        context: [],
                      })
                    ).messages
                  : processor.getMessages(),
          tools: [nativeApprove],
          subagents:
            plan.strategy === 'tool'
              ? { agents }
              : {
                  agents,
                  // The router picks main alone for the second message.
                  router: () => 'main',
                  strategy: plan.strategy,
                },
        })) {
          if (chunk.type === EventType.RUN_ERROR) runErrors.push(chunk.message)
          events.push(chunk)
          processor.processChunk(chunk)
        }
        processor.finalizeStream()
      }
    } catch (error) {
      runErrors.push(error instanceof Error ? error.message : String(error))
    }
    observe('run errors', runErrors)
    observe('stream lifecycle', lifecycle)
    observe('router calls', routerCalls)
    observe('stream events', data(events))
    if (plan.stores) observe('routed store calls', data(storeCalls))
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
    // The host row's history that a stored thread with the children's rows
    // gives the model.
    observe(
      'history from stored thread',
      storedThread === undefined
        ? null
        : assistantText(
            convertMessagesToModelMessages(storedThread).filter(
              (row) => row.id === `assistant:${runIdOf(plan)}`,
            ),
          ),
    )
    const host = transcript.find((m) => m.id === `assistant:${runIdOf(plan)}`)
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
    states: [
      ...NATIVE_STATES,
      HARNESS_STATE,
      NO_RUN_STATE,
      NESTS_BY_TOOL_STATE,
    ],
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
      ...nativeConstructed
        .filter(
          (c) =>
            !(c.enters as ReadonlyArray<string>).some(
              (state) =>
                state === HARNESS_STATE ||
                state === NO_RUN_STATE ||
                state === NESTS_BY_TOOL_STATE,
            ),
        )
        .map((c) => ({
          ...c,
          build: (g: NativeRun): NativeRun => ({
            ...c.build(g),
            split: false,
            mainWaits: false,
            mainFails: false,
            echo: false,
            again: false,
            resumes: false,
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
      "For every chat() run with native subagents, the public stream starts with its one RUN_STARTED and ends with its one final RUN_FINISHED, and both name the run: the request's runId, or the one chat() makes when a routed request sends none; a tool turn's RUN_FINISHED of the agent loop may come between; the children report through their SUBAGENT_* events.",
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL3): model-call-steps widened to subagent runs: one RUN_STARTED and one final RUN_FINISHED per run; the stream must not send a second RUN_STARTED without a RUN_FINISHED between. 2026-12-16: these histories and laws live in this oracle, which owns chat(). 2026-12-21 (eighteenth round, D12): a routed chat() call with no runId.',
    limits:
      "One run; no interrupts, resumes or failing children; children answer with text after an optional thinking block or one tool call. Main's scripted model names the run that chat() gives it, as a real adapter does. A request with no runId is routed only.",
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
      "For every chat() run with native subagents, the live chat shows the children's cards on one assistant message: a routed run's host message has the id chat() sends (assistant:<runId>), a handoff puts the cards on main's answer, or keeps them on the host message when that answer is blank, and agent tool calls put each card on the message of its call, after the call and before the tool results; the run's own cards (no agent tool call) come before the message's own parts; the cards of a message are in the order their children started, and each card names the run that started it (parentRunId). This holds also when a routed child fails the run, when a child waits for an approval, when main waits for an approval after a handoff, and when a later model call starts a child. When main's blank answer fails after a handoff, the cards stay on that failed answer. A routed host message (assistant:<runId>) carries no model-call metadata (model, responseId, finishReason, source).",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: subagent A (handoff to main) is ONE message, the card on the parent's answer; subagent B (routed) uses the host id chat() sends; a blank handoff answer leaves the cards on the host row; a card started by a tool call sits before the tool results, in start order; live cards carry parentRunId. 2026-12-17: the subagent runs include interrupted runs and failing children; a handoff stays one message with the cards on main's answer also when main waits for an approval, because the reload must match the live chat. 2026-12-21 (nineteenth round, D7 confirmed): when main's blank answer fails after a handoff, the cards stay on that failed answer. 2026-12-21 (twenty-first round): a routed host message carries no model-call metadata.",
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
    // A routed host message holds cards only: the parent made no model call
    // for it, so it carries no model-call metadata. (A failed routed run
    // marks it with stopReason 'error', as the stored host row.)
    const host = live.find((m) => m.id === `assistant:${runIdOf(plan)}`)
    const callFields = Object.keys(
      (host?.metadata as { tanstack?: object } | undefined)?.tanstack ?? {},
    ).filter((key) =>
      ['model', 'responseId', 'finishReason', 'source'].includes(key),
    )
    if (callFields.length > 0)
      return violation(
        'live chat',
        `the routed host message carries model-call metadata: ${callFields.join(', ')}`,
        NATIVE_HOST,
      )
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
      const card = p.subagent as CardEnd & { id?: string; messages?: Chat }
      const parts = (card.messages ?? []).flatMap((m) => m.parts)
      return [
        {
          name: card.name,
          status: card.status,
          ...(card.interruptIds !== undefined && {
            interruptIds: card.interruptIds.map((id) =>
              id.replace(String(card.id), OWN_RUN),
            ),
          }),
          waiting: parts.flatMap((part) =>
            part.type === 'tool-call' && part.state === 'approval-requested'
              ? [String(part.id)]
              : [],
          ),
          cancelled: parts.flatMap((part) =>
            part.type === 'tool-result' && part.outcome === 'cancelled'
              ? [String(part.toolCallId)]
              : [],
          ),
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
      'For every chat() run with native subagents, each live card ends as its child ended: finished when the child answers, error when it fails, and suspended with the ids of its interrupts when it waits for an approval, its waiting call asking for that approval, or when it waits for input (an MCP input request, with no call). When a routed child fails the run, every sibling that waits ends as error too, with no interrupts, and its waiting call ends with a cancelled result, so the live chat shows no prompt that nobody can answer.',
    authority:
      "docs/chat/subagents.md: while the child waits, its card has status 'suspended' and interruptIds. docs/chat/subagents-advanced.md: part.subagent.status is 'running', 'finished', 'error', or 'suspended'. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17 (sixteenth round): when a routed run fails, @tanstack/ai settles the waiting siblings too (their cards end as failed or cancelled), so live shows no prompt that nobody can answer. 2026-12-17 (seventeenth round): when chat() stops a waiting child, it also emits a cancelled TOOL_CALL_RESULT for that child's waiting call. 2026-12-21 (eighteenth round, D17): the runs include a waiting child with an MCP input interrupt.",
    limits:
      "Runs as for where the cards sit, with routed children that answer, fail, or wait for an approval or for input. A stopped card's error message and the cancelled result's text are not checked; the decisions name no text. The id of an input interrupt is checked as mcp_input_ and the run id of its card, as chat() names it. A waiting grandchild is not generated (the grandchild answers).",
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
      // The stopped child's call keeps asking for the approval.
      name: "a stopped child's call still asks for its approval",
      law: NATIVE_CARD_END,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: JSON.parse(
                  JSON.stringify(o.value).replaceAll('"cancelled"', '"none"'),
                ),
              }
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

const NATIVE_RESUME =
  'a resumed routed run continues its waiting children on the first plan'

/** The named texts of a routed run's children, as its host row holds them.
 * A child that routes to a grandchild is left out: its text is the
 * grandchild's. */
const hostBlocks = (plan: NativeRun) =>
  plan.children.flatMap((child, i) =>
    child.text.trim() === '' || (i === 0 && plan.nested)
      ? []
      : [`${nativeName(i)}:\n${child.text.trim()}`],
  )

/** The resumed run's stored host row: the id and run of the run that
 * started the children, with each child's named text. */
function hostRowVerdict(
  host: { text: string; metadata: unknown } | null,
  plan: NativeRun,
): Verdict | undefined {
  const blocks = hostBlocks(plan)
  const holdsTexts = plan.nested
    ? blocks.every((block) => host?.text.includes(block) === true)
    : host?.text === (blocks.join('\n\n') || 'Subagent finished.')
  return (
    differs(
      'stored host row',
      NATIVE_RESUME,
      host?.metadata,
      // Its whole text is folded card text, for the model.
      { tanstack: { runId: NATIVE_RUN_ID, subagentText: [host?.text] } },
      'the stored host row is not the one of the run that started the children',
    ) ??
    (holdsTexts
      ? undefined
      : violation(
          'stored host row',
          `the stored host row lacks a child's named text: ${JSON.stringify(host?.text)}`,
          NATIVE_RESUME,
        ))
  )
}

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-resume',
  law: {
    statement:
      "For every routed chat() run that ends because a child waits for an approval, when the client approves each waiting call and the next request resumes the run with the chat the client shows: the router is not called again, each waiting child continues, so its card shows the tool result and the child's reply, and the stored host row keeps the id of the run that started the children (assistant:<that runId>, metadata.tanstack.runId) with each child's named text, marked as folded card text (metadata.tanstack.subagentText).",
    authority:
      'docs/chat/subagents.md: with a router, the resume uses the plan that the router picked in the first run and does not call the router again; after you approve, the card shows the tool result and the reply of the child. docs/tutorials/subagents-persisted.md: the live host message has the same id as the stored one, assistant:<runId>. index.ts runRoutedSubagents: a resume keeps the host row of the run that started the children. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-21 (nineteenth round): resumed routed runs. 2026-12-21 (twentieth round): chat() marks the text of the stored host row as folded card text (metadata.tanstack.subagentText; docs/protocol/metadata.md, Folded subagent text).',
    limits:
      'Exclusive routed runs whose children answer or wait for an approval, with nothing that fails or waits for input; the client approves every waiting call in one request, which sends the chat the client shows (no store). A denied or cancelled resume, a resume with a store, and a resumed handoff are not run.',
  },
  owns: [
    'src/activities/chat/index.ts#runRoutedSubagents',
    'src/activities/chat/index.ts#withPlan',
  ],
  ...nativeWideShared,
  check: (plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_RESUME, expected)
    if (failed) return failed
    if (!resumesRun(plan)) return pass
    const live = (seen(observations, 'live chat')?.value ?? []) as Chat
    const cards = live
      .flatMap((m) => m.parts)
      .flatMap((p) =>
        p.type === 'subagent'
          ? [p.subagent as { name: string; messages?: Chat }]
          : [],
      )
    const resumed = plan.children.flatMap((child, i) =>
      endsOf(plan, i) === 'waits' ? [{ name: nativeName(i), child }] : [],
    )
    const shown = resumed.map(({ name }) => {
      const parts = (
        cards.find((card) => card.name === name)?.messages ?? []
      ).flatMap((m) => m.parts)
      return {
        name,
        output: parts.flatMap((part) =>
          part.type === 'tool-call' ? [part.output] : [],
        ),
        // A blank reply shows no text: the chat drops a blank answer.
        reply: parts
          .flatMap((part) =>
            part.type === 'text' ? [String(part.content)] : [],
          )
          .join('')
          .trim(),
      }
    })
    return (
      differs(
        'router calls',
        NATIVE_RESUME,
        seen(observations, 'router calls')?.value,
        [1, 0],
        'the resume calls the router again',
      ) ??
      differs(
        'live chat',
        NATIVE_RESUME,
        shown,
        resumed.map(({ name, child }) => ({
          name,
          output: ['approved'],
          reply: child.text.trim(),
        })),
        "a resumed child's card does not show its tool result and reply",
      ) ??
      hostRowVerdict(
        seen(observations, 'stored host row')?.value as {
          text: string
          metadata: unknown
        } | null,
        plan,
      ) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'the resume calls the router again',
      law: NATIVE_RESUME,
      history: {
        constructed:
          'the client approves a routed child, and the next request resumes the run',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'router calls' ? { ...o, value: [1, 1] } : o,
        ),
    },
    {
      // The resumed run stores a host row under its own run id.
      name: 'the stored host row moves to the resumed run',
      law: NATIVE_RESUME,
      history: {
        constructed:
          'the client approves two routed children, and the next request resumes the run',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stored host row' ? { ...o, value: null } : o,
        ),
    },
  ],
})

const NATIVE_VALID = 'stream events are valid AG-UI events'

/** A tool result's content is an error payload: a JSON object with an
 * `error` field. */
function isErrorPayload(content: unknown) {
  if (typeof content !== 'string') return false
  try {
    const value: unknown = JSON.parse(content)
    return typeof value === 'object' && value !== null && 'error' in value
  } catch {
    return false
  }
}

/** Why an event is not valid: the first issue of the AG-UI event schema, or
 * a tool result without the fields chat() gives one. */
function eventFault(event: StreamChunk): string | undefined {
  const parsed = EventSchemas.safeParse(event)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return `${event.type}: ${issue?.path.join('.')} ${issue?.message}`
  }
  if (event.type !== EventType.TOOL_CALL_RESULT) return undefined
  if (event.role !== 'tool') return 'a TOOL_CALL_RESULT has no role tool'
  if (typeof event.timestamp !== 'number')
    return 'a TOOL_CALL_RESULT has no timestamp'
  const tanstack = event.metadata?.tanstack as
    | { state?: unknown; toolResultOutcome?: unknown }
    | undefined
  const failed = tanstack?.state === 'output-error'
  if (tanstack?.toolResultOutcome !== undefined && !failed)
    return `a ${String(tanstack.toolResultOutcome)} result is not output-error`
  if (failed && !isErrorPayload(event.content))
    return `a failed result carries no error payload: ${String(event.content)}`
  return undefined
}

/** Change the cancelled result of the stream's events. */
const cancelledResult =
  (change: (event: Record<string, unknown>) => Record<string, unknown>) =>
  (trace: ReadonlyArray<Observation>) =>
    trace.map((o) =>
      o.checkpoint === 'stream events'
        ? {
            ...o,
            value: (o.value as Array<Record<string, unknown>>).map((event) =>
              JSON.stringify(event).includes('"toolResultOutcome":"cancelled"')
                ? change({ ...event })
                : event,
            ),
          }
        : o,
    )

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-valid-events',
  law: {
    statement:
      "For every chat() run with native subagents, each event of the stream is a valid AG-UI event, and each TOOL_CALL_RESULT has the fields chat() gives a tool result: role 'tool' and a timestamp; a result with an outcome (metadata.tanstack.toolResultOutcome) has metadata.tanstack.state 'output-error', and a result in that state carries an error payload, a JSON object with an error field. This holds also for the cancelled result of a waiting child that a failing sibling stops.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-21 (eighteenth round, D16): stream events are valid AG-UI events, with the fields of the cancelled result event: its messageId, error payload, role, timestamp and output-error state. docs/chat/stream-events.md: StreamChunk follows AG-UI, and TanStack extras live under metadata.tanstack. docs/protocol/metadata.md: on TOOL_CALL_RESULT, metadata.tanstack.state is 'output-error' when the tool result is an error payload. chat() (buildToolResultChunks): an outcome always comes with output-error.",
    limits:
      'Runs as for where the cards sit, also with a routed child that waits for input. The schema is the AG-UI event schema (EventSchemas) of the @ag-ui/core version this package depends on. The text of an error is not checked. The echo snapshot of a server is not an event of chat() and is not checked.',
  },
  owns: ['src/activities/chat/agents/spawn.ts#cancelledCallEvent'],
  ...nativeWideShared,
  check: (_plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_VALID, expected)
    if (failed) return failed
    const events = (seen(observations, 'stream events')?.value ??
      []) as Array<StreamChunk>
    for (const [i, event] of events.entries()) {
      const fault = eventFault(event)
      if (fault !== undefined)
        return violation(
          'stream events',
          `event ${i} is not valid: ${fault}`,
          NATIVE_VALID,
        )
    }
    return pass
  },
  calibrations: [
    {
      name: 'the cancelled result has no messageId',
      law: NATIVE_VALID,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: cancelledResult(({ messageId: _id, ...event }) => event),
    },
    {
      name: 'the cancelled result carries no error',
      law: NATIVE_VALID,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: cancelledResult((event) => ({ ...event, content: '{}' })),
    },
    {
      name: 'the cancelled result is not output-error',
      law: NATIVE_VALID,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: cancelledResult((event) => ({
        ...event,
        metadata: { tanstack: { toolResultOutcome: 'cancelled' } },
      })),
    },
    {
      name: 'the cancelled result has no role',
      law: NATIVE_VALID,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: cancelledResult(({ role: _role, ...event }) => event),
    },
    {
      name: 'the cancelled result has no timestamp',
      law: NATIVE_VALID,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: cancelledResult(({ timestamp: _at, ...event }) => event),
    },
  ],
})

const NATIVE_STORE = 'the routed store gets every chunk and one end call'

/** The states of the routed runs. */
const ROUTED_STATES: Array<string> = [
  NATIVE_STATES[0],
  NATIVE_STATES[1],
  NATIVE_STATES[3],
  NATIVE_STATES[4],
  NATIVE_STATES[5],
  WIDE_STATES[0],
  WIDE_STATES[3],
  WIDE_STATES[4],
  WIDE_STATES[5],
  WIDE_STATES[6],
  WIDE_STATES[8],
  WIDE_STATES[9],
  WIDE_STATES[11],
]

/** What the children spend: each of their model calls that finishes. A
 * child that routes to a grandchild spends the grandchild's one call. */
function childSpent(plan: NativeRun) {
  const calls = plan.children.reduce((sum, child, i) => {
    const ends = endsOf(plan, i)
    if (i === 0 && plan.nested) return sum + 1
    if (ends === 'asks input') return sum
    if (ends === 'waits') return sum + 1
    if (ends === 'fails') return sum + (child.callsTool ? 1 : 0)
    return sum + (child.callsTool ? 2 : 1)
  }, 0)
  if (calls === 0) return undefined
  return {
    promptTokens: calls * CHILD_USAGE.promptTokens,
    completionTokens: calls * CHILD_USAGE.completionTokens,
    totalTokens: calls * CHILD_USAGE.totalTokens,
  }
}

/** A value as JSON keeps it: a key with no value is not there. */
const plain = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value))

/** The end call the routed run owes its store: abort when a child fails,
 * suspend with the run's interrupts when a child waits, else finish. */
function storeEnd(
  plan: NativeRun,
  events: Array<StreamChunk>,
  runErrors: Array<string>,
) {
  const run = { threadId: 'desk', runId: NATIVE_RUN_ID }
  const usage = childSpent(plan)
  if (failsRun(plan))
    return { hook: 'abort', input: { ...run, error: runErrors[0], usage } }
  const waits = plan.children.some((_, i) =>
    ['waits', 'asks input'].includes(endsOf(plan, i)),
  )
  if (plan.strategy === 'exclusive' && waits) {
    const end = events.findLast(
      (event) =>
        event.type === EventType.RUN_FINISHED &&
        !('subagentRunId' in event && event.subagentRunId),
    )
    const outcome = end?.type === EventType.RUN_FINISHED ? end.outcome : null
    const interrupts = outcome?.type === 'interrupt' ? outcome.interrupts : []
    return { hook: 'suspend', input: { ...run, interrupts, usage } }
  }
  return { hook: 'finish', input: { ...run, handoffToMain: true, usage } }
}

/** A routed run of one request, with a store that keeps it. */
const storedHistory =
  (build: (g: NativeRun) => NativeRun) =>
  (g: NativeRun): NativeRun => ({ ...build(g), again: false, stores: true })

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-routed-store',
  law: {
    statement:
      "For every routed chat() run with native subagents whose middleware has the routed persistence hooks (routedSubagentPersistence), the hooks get start first, with the thread id, the run id and the request's messages; then chunk for each event the stream sends for the children (each event with a subagentRunId, also the cancelled results and the stops of stopped children), in stream order, with the thread id and the run id; then one end call, last: abort with the error when a child fails the run, suspend with the run's interrupts when a child waits, else finish with handoffToMain true. Each end call carries the thread id, the run id, and what the children spent (usage).",
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-21 (eighteenth round, D11): a test double of the routed persistence hooks, and a law that they get every chunk and one end call. RoutedSubagentPersistence (src/activities/chat/middleware/types.ts): withPersistence sets it and chat() calls it; finish with handoffToMain keeps the parent run open because main chat() takes over; suspend: the run stopped because a child waits for outside input; usage: what the children of this call spent. 2026-12-16: the parent onFinish runs after a subagent run, so main ends a routed run also when it does not answer.',
    limits:
      "One request with a router that picks children, no resumes: start has no resume entries, and no end call commits interrupt ids. Agent tool calls are not run. A pick of main alone calls start with no end call, because main's own middleware ends the run (decision, 2026-12-21); it is not run here. Each finished model call of a child spends the same usage; main spends none. The text of an error is the run error.",
  },
  owns: ['src/activities/chat/index.ts#runRoutedSubagents'],
  ...nativeWideShared,
  histories: {
    ...nativeWideShared.histories,
    arbitrary: storedRun,
    states: ROUTED_STATES,
    constructed: nativeWideShared.histories.constructed
      .filter((c) => {
        const enters: ReadonlyArray<string> = c.enters
        return (
          !enters.includes(NATIVE_STATES[2]) &&
          !enters.includes(WIDE_STATES[7]) &&
          !enters.includes(WIDE_STATES[12])
        )
      })
      .map((c) => ({ ...c, build: storedHistory(c.build) })),
  },
  reached: (plan: NativeRun) =>
    nativeStates(plan).filter((state) => ROUTED_STATES.includes(state)),
  check: (plan, observations, expected) => {
    const failed = nativeSetupFailure(observations, NATIVE_STORE, expected)
    if (failed) return failed
    const calls = (seen(observations, 'routed store calls')?.value ??
      []) as Array<{ hook: string; input: unknown }>
    const events = (seen(observations, 'stream events')?.value ??
      []) as Array<StreamChunk>
    const run = { threadId: 'desk', runId: NATIVE_RUN_ID }
    const ends = calls.filter((c) => c.hook !== 'start' && c.hook !== 'chunk')
    const fail = (why: string) =>
      violation('routed store calls', why, NATIVE_STORE)
    if (
      calls[0]?.hook !== 'start' ||
      calls.filter((c) => c.hook === 'start').length !== 1
    )
      return fail('the store does not get one start first')
    if (ends.length !== 1 || calls.at(-1) !== ends[0])
      return fail(
        `the store does not get one end call last: ${calls.map((c) => c.hook).join(', ')}`,
      )
    return (
      differs(
        'routed store calls',
        NATIVE_STORE,
        calls[0].input,
        { ...run, messages: [{ id: 'u1', role: 'user', content: 'Go' }] },
        'start does not get the run and its messages',
      ) ??
      differs(
        'routed store calls',
        NATIVE_STORE,
        calls.filter((c) => c.hook === 'chunk').map((c) => c.input),
        events
          .filter((event) => 'subagentRunId' in event && event.subagentRunId)
          .map((chunk) => ({ ...run, chunk })),
        'the store does not get each event of the children, in order',
      ) ??
      differs(
        'routed store calls',
        NATIVE_STORE,
        plain(ends[0]),
        plain(
          storeEnd(
            plan,
            events,
            (seen(observations, 'run errors')?.value ?? []) as Array<string>,
          ),
        ),
        'the end call is not the one the run owes',
      ) ??
      pass
    )
  },
  calibrations: [
    {
      // The failure stops the waiting sibling after its cancelled result.
      name: 'the stop of a stopped child is not stored',
      law: NATIVE_STORE,
      history: {
        constructed:
          'a routed child waits for an approval beside one that fails',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'routed store calls'
            ? {
                ...o,
                value: (
                  o.value as Array<{ hook: string; input: unknown }>
                ).filter((c) => !JSON.stringify(c.input).includes('"Stopped"')),
              }
            : o,
        ),
    },
    {
      name: 'the routed run never ends in the store',
      law: NATIVE_STORE,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'routed store calls'
            ? { ...o, value: (o.value as Array<unknown>).slice(0, -1) }
            : o,
        ),
    },
    {
      name: 'the end call loses what the children spent',
      law: NATIVE_STORE,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'routed store calls') return o
          const calls = [...(o.value as Array<{ hook: string; input: object }>)]
          const end = calls.pop()
          const { usage: _usage, ...input } = (end?.input ?? {}) as {
            usage?: unknown
          }
          return { ...o, value: [...calls, { hook: end?.hook, input }] }
        }),
    },
    {
      // Main ends the routed run, also when it does not answer.
      name: 'finish closes the run that main takes over',
      law: NATIVE_STORE,
      history: { constructed: 'a routed child routes to a grandchild' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'routed store calls'
            ? {
                ...o,
                value: JSON.parse(
                  JSON.stringify(o.value).replace(
                    '"handoffToMain":true',
                    '"handoffToMain":false',
                  ),
                ),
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

/** A routed child routes to its grandchild, so the grandchild's text is
 * the child's notes. */
const routesToGrandchild = (plan: NativeRun) => plan.nested && !plan.nestsByTool

/** The named text block of each child that the parent's history holds. A
 * grandchild that the child's agent tool call started reports through that
 * call's result, so the child's own text is its block. */
function historyBlocks(plan: NativeRun): Array<string> {
  return plan.children.flatMap((child, i) => {
    if (i === 0 && routesToGrandchild(plan))
      return [`${nativeName(i)}-grand:\ndone`]
    const text = child.text.trim()
    return text === '' ? [] : [`${nativeName(i)}:\n${text}`]
  })
}

/** The name line of the grandchild that a child's agent tool call started. */
const toolGrandchildName = `${nativeName(0)}-grand:\n`

const NATIVE_HISTORY = "the parent's history holds the routed children's text"

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-history-text',
  law: {
    statement:
      "For every chat() run with native subagents, the routed run's stored host row (assistant:<runId>, metadata.tanstack.runId) holds each routed child's text under the child's name, marked as folded card text (metadata.tanstack.subagentText), and the chat the client sends back, as UI messages or on the AG-UI wire, gives the parent's model history the same named text, in one form: each card block, a blank line, then main's own text, so the wire gives the same history text as the UI messages; a child that an agent tool call started reports through its tool result, so its text is no block of an assistant message, and the same holds for a grandchild that a routed child's agent tool call started: its text is in neither the stored row nor the parent's history. The text of a harness child that a child's own adapter passes through (a card inside the child's card) is in neither.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: only native subagent cards become text in the parent's stored row; harness cards stay cards. docs/tutorials/subagents-persisted.md: the parent assistant message is assistant: plus the run id, metadata.tanstack.runId is that id, and the saved text is each child's name and notes. A child that a tool call started reports through the tool result. 2026-12-21 (eighteenth round): a harness card in the chat that the client sends back. 2026-12-21 (twentieth round): a grandchild that a child starts with an agent tool call does not join the parent's history; it reports through the child's tool result; chat() marks the stored host row's text as folded card text (metadata.tanstack.subagentText; docs/protocol/metadata.md, Folded subagent text). 2026-12-21 (twenty-first round): one form for the parent's history on both paths (the card block, a blank line, then main's text), and the wire gives the same parent history text as the UI messages.",
    limits:
      "Same runs as one run per stream with subagents. A routed grandchild's block is checked by its own name only: the UI messages put it inside its parent child's block, the wire on the host message. Children of the adapter are checked by the harness-child law (UI messages only).",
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
    // A harness child's text stays on its card.
    const harnessed = plan.children.some(
      (child, i) => child.harness && !(i === 0 && plan.nested),
    )
    const leaks = (checkpoint: string, text: string | undefined) =>
      harnessed && text?.includes(HARNESS_TEXT) === true
        ? violation(
            checkpoint,
            "the parent's history holds the text of a child's harness child",
            NATIVE_HISTORY,
          )
        : undefined
    // The stored host row: `assistant:<runId>`, with the run id and each
    // routed child's named text (docs: subagents-persisted tutorial).
    if (plan.strategy !== 'tool') {
      const host = seen(observations, 'stored host row')?.value as {
        text: string
        metadata: unknown
      } | null
      const own = blocks.filter(
        (_, i) => !(i === 0 && routesToGrandchild(plan)),
      )
      // With no routed grandchild the row holds exactly the named texts.
      const holdsTexts = routesToGrandchild(plan)
        ? own.every((block) => host?.text.includes(block) === true)
        : host?.text === (own.join('\n\n') || 'Subagent finished.')
      const verdict =
        leaks('stored host row', host?.text) ??
        differs(
          'stored host row',
          NATIVE_HISTORY,
          host?.metadata,
          // Its whole text is folded card text, for the model.
          { tanstack: { runId: runIdOf(plan), subagentText: [host?.text] } },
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
    // The wire gives the parent's history the same text as the UI messages:
    // the card block, a blank line, then main's own text.
    const uiText = String(seen(observations, 'history from ui messages')?.value)
    const wireText = String(seen(observations, 'history from wire')?.value)
    if (wireText !== uiText)
      return violation(
        'history from wire',
        `the wire gives the parent's history ${JSON.stringify(wireText)}, the UI messages ${JSON.stringify(uiText)}`,
        NATIVE_HISTORY,
      )
    for (const checkpoint of [
      'history from ui messages',
      'history from wire',
    ]) {
      const text = String(seen(observations, checkpoint)?.value ?? '')
      const leaked = leaks(checkpoint, text)
      if (leaked) return leaked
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
      if (plan.nested && plan.nestsByTool && text.includes(toolGrandchildName))
        return violation(
          checkpoint,
          "the parent's history holds the text of a grandchild that a child's tool call started",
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
    {
      // The server folds the tool-started grandchild into the child's notes.
      name: "the history takes a tool-started grandchild's text",
      law: NATIVE_HISTORY,
      history: {
        constructed:
          'a routed child starts its grandchild with an agent tool call',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'history from wire'
            ? { ...o, value: `${String(o.value)}\n\n${toolGrandchildName}done` }
            : o,
        ),
    },
    {
      // The server folds the harness card into the child's notes.
      name: "the history takes a harness child's text",
      law: NATIVE_HISTORY,
      history: { constructed: 'a routed child passes a harness child through' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'history from ui messages'
            ? { ...o, value: `${String(o.value)}\n\n${HARNESS_TEXT}` }
            : o,
        ),
    },
  ],
})

const NATIVE_STORED_HISTORY =
  "a stored thread with the children's rows gives the parent's history their text"

oracleProperty<NativeRun, NativeExpected>({
  id: 'chat-reload/subagent-stored-history',
  law: {
    statement:
      "For every second request of a routed run that sends a stored thread keeping the children's wire rows after an older host row (no metadata; content parts with text of its own, or empty), as ai-persistence keeps them, the parent's model history holds each routed child's named text on that host row, before the row's own text.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-21 (twenty-first round): a stored-thread variant in the subagent oracle with the children's wire rows and an older host row (content parts, or no tanstack metadata), as ai-persistence keeps them; one form for the parent's history: the card block, a blank line, then the row's own text.",
    limits:
      "The second request of the second-message runs, whose router picks main alone. The children answer; the stored thread is the first run's transcript with the children's wire rows after the host row.",
  },
  owns: ['src/activities/chat/messages.ts#convertMessagesToModelMessages'],
  ...nativeWideShared,
  check: (plan, observations, expected) => {
    const failed = nativeSetupFailure(
      observations,
      NATIVE_STORED_HISTORY,
      expected,
    )
    if (failed) return failed
    if (!keepsChildRows(plan)) return pass
    const text = String(seen(observations, 'history from stored thread')?.value)
    // A child that routes to its grandchild folds the grandchild's block
    // under its own name.
    const blocks = historyBlocks(plan)
      .map((block, i) =>
        i === 0 && routesToGrandchild(plan)
          ? `${nativeName(0)}:\n${block}`
          : block,
      )
      .join('\n\n')
    // Children with blank text fold no block.
    const owed =
      plan.againFrom === 'stored parts'
        ? [blocks, OLDER_HOST_TEXT].filter(Boolean).join('\n\n')
        : blocks
    return text === owed
      ? pass
      : violation(
          'history from stored thread',
          `the host row of the stored thread gives the history ${JSON.stringify(text)}, not ${JSON.stringify(owed)}`,
          NATIVE_STORED_HISTORY,
        )
  },
  calibrations: [
    {
      name: "the history loses a child's text",
      law: NATIVE_STORED_HISTORY,
      history: {
        constructed:
          "the user sends a second message to a exclusive run's stored thread with the children's rows (stored parts)",
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'history from stored thread'
            ? { ...o, value: OLDER_HOST_TEXT }
            : o,
        ),
    },
  ],
})
