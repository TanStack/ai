/**
 * This oracle owns the promise that a chat with native subagents reloads as
 * the user saw it live: `reconstructChat` over the thread that
 * `withPersistence` stored gives the same messages, ids and subagent cards
 * that `StreamProcessor` built from the stream. It owns the card restore,
 * `attachSubagentCards` in `subagent-runs.ts`.
 *
 * ```ts
 * chat({ subagents: { agents, router, strategy: 'exclusive' } })
 * reconstructChat(persistence, request)    // → the live chat: one host message 'assistant:<runId>' with the cards
 * chat({ subagents: { agents, router, strategy: 'handoff' } })
 * reconstructChat(persistence, request)    // → the live chat: one message, the cards on the parent's answer
 * chat({ subagents: { agents } })           // the model calls the agent tools
 * reconstructChat(persistence, request)    // → the live chat: the cards on the call's message, before the results
 * ```
 *
 * Why does a handoff show one message, not two? The parent run streams the
 * child's card first, then the main model's answer. Live, the answer takes
 * over the card's host message. The stored thread keeps a host row for the
 * main model to read the child's text; the reload must still show the one
 * message the user saw. A blank answer takes nothing over: the cards stay on
 * the host row.
 *
 * Three parts make the promise hard. The live chat is built by
 * `StreamProcessor` from the stream, child events tagged with their
 * `subagentRunId`. The stored thread is written by `withPersistence`: the
 * parent rows, and each child's transcript through its run recorder. The
 * reload is `reconstructChat`, which rebuilds the cards from the child runs
 * and puts them on the parent's messages.
 *
 * Reload equals live: for every chat() run with native subagents (one or two
 * children, routed, handed off to main or started by agent tool calls, a
 * child that thinks or calls a tool, a child that routes to a grandchild),
 * `reconstructChat` equals the live chat, leaving out `createdAt` (decision
 * by Alem Tuzlak, GitHub AlemTuzlak, 2026-12-16, SL1). A handoff is one
 * message with the cards on the parent's answer, or on the host row when the
 * answer is blank; a routed run's host message has the id chat() sends, live
 * and stored; a card started by a tool call sits on the call's message,
 * before the tool results, in start order (decisions, 2026-12-16).
 *
 * The model reads the plan: the children's names give the cards, the
 * strategy gives the host message and its id. Reload equality is a relation
 * between the live chat and the stored thread. The driver runs the real
 * chat() with scripted adapters, a memory persistence, and a
 * StreamProcessor; Date and Math.random are frozen, so ids repeat.
 *
 * Limits: one run per thread; no interrupts, resumes or failing children;
 * children answer with text after an optional thinking block or one tool
 * call. The comparison leaves out the reload's documented run data
 * (`metadata.tanstack.run`, and `metadata.tanstack.runId` on a routed host
 * row; decision, 2026-12-16). The run lifecycle and onFinish laws of these
 * runs live in the packages/ai reload oracle, which owns chat().
 */
import fc from 'fast-check'
import { vi } from 'vitest'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { EventType, StreamProcessor, chat, defineAgent } from '@tanstack/ai'
import type {
  AnyTextAdapter,
  DefinedAgent,
  StreamChunk,
  Tool,
  UIMessage,
} from '@tanstack/ai'
import { memoryPersistence, reconstructChat, withPersistence } from '../src'

// ---------------------------------------------------------------------------
// Histories
// ---------------------------------------------------------------------------

interface Child {
  /** The child thinks before it answers. */
  thinks: boolean
  /** The child calls a server tool, then answers. */
  callsTool: boolean
  text: string
}
interface History {
  /** Routed alone, routed then main, or started by the model's tool calls. */
  strategy: 'exclusive' | 'handoff' | 'tool'
  children: Array<Child>
  /** The first child routes to a grandchild instead of answering. */
  nested: boolean
  /** What main answers after a handoff. */
  mainText: string
}

const words = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 })
const child: fc.Arbitrary<Child> = fc.record({
  thinks: fc.boolean(),
  callsTool: fc.boolean(),
  text: words,
})
const history: fc.Arbitrary<History> = fc.record({
  strategy: fc.constantFrom(
    'exclusive' as const,
    'handoff' as const,
    'tool' as const,
  ),
  children: fc.array(child, { minLength: 1, maxLength: 2 }),
  nested: fc.boolean(),
  mainText: words,
})

const STATES = [
  'handoff to main',
  'routed run',
  'two children',
  'nested grandchild',
  'child thinks',
  'child calls a tool',
  'agent tool call',
] as const

function reachedStates(plan: History): Array<string> {
  const states: Array<string> = []
  if (plan.strategy === 'handoff') states.push(STATES[0])
  if (plan.strategy === 'exclusive') states.push(STATES[1])
  if (plan.children.length === 2) states.push(STATES[2])
  if (plan.nested) states.push(STATES[3])
  if (plan.children.some((c) => c.thinks)) states.push(STATES[4])
  if (plan.children.some((c) => c.callsTool)) states.push(STATES[5])
  if (plan.strategy === 'tool') states.push(STATES[6])
  return states
}

const answer: Child = { thinks: false, callsTool: false, text: 'done' }
const constructed = [
  {
    name: 'a routed child thinks and calls a tool',
    enters: [STATES[1], STATES[4], STATES[5]],
    build: (g: History): History => ({
      ...g,
      strategy: 'exclusive',
      children: [{ thinks: true, callsTool: true, text: 'found' }],
      nested: false,
    }),
  },
  {
    name: 'two children hand off to main',
    enters: [STATES[0], STATES[2]],
    build: (g: History): History => ({
      ...g,
      strategy: 'handoff',
      children: [answer, { ...answer, text: 'second' }],
      nested: false,
    }),
  },
  {
    name: 'a child routes to a grandchild',
    enters: [STATES[1], STATES[3]],
    build: (g: History): History => ({
      ...g,
      strategy: 'exclusive',
      children: [answer],
      nested: true,
    }),
  },
  {
    // A random find: main's answer after the handoff is blank.
    name: 'main answers a handoff with blank text',
    enters: [STATES[0]],
    build: (g: History): History => ({
      ...g,
      strategy: 'handoff',
      children: [answer],
      nested: false,
      mainText: ' ',
    }),
  },
  {
    name: 'two agent tool calls start a thinking child and a nested one',
    enters: [STATES[6], STATES[2], STATES[3], STATES[4]],
    build: (g: History): History => ({
      ...g,
      strategy: 'tool',
      children: [answer, { ...answer, thinks: true }],
      nested: true,
    }),
  },
  {
    name: 'a nested child hands off to main',
    enters: [STATES[0], STATES[3]],
    build: (g: History): History => ({
      ...g,
      strategy: 'handoff',
      children: [answer],
      nested: true,
    }),
  },
]

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

const RUN_ID = 'run-1'
const childName = (i: number) => `child-${i}`

interface Expected {
  /** The assistant messages of the chat: id, and its cards in order. */
  assistants: Array<{ id: string; cards: Array<string>; text?: string }>
}

function model(plan: History): Expected {
  const cards = plan.children.map((_, i) => childName(i))
  const host = { id: `assistant:${RUN_ID}`, cards }
  const blank = plan.mainText.trim() === ''
  // A routed run shows its cards on the host message chat() names. A
  // handoff shows them on the parent's answer, unless that answer is blank.
  // Agent tool calls put the cards on the call's message; a blank answer
  // after them is no message.
  if (plan.strategy === 'exclusive') return { assistants: [host] }
  if (plan.strategy === 'handoff')
    return {
      assistants: [
        blank ? host : { id: 'main-answer', cards, text: plan.mainText },
      ],
    }
  return {
    assistants: [
      { id: 'main-calls', cards },
      ...(blank ? [] : [{ id: 'main-answer', cards: [], text: plan.mainText }]),
    ],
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

function text(messageId: string, delta: string): Array<StreamChunk> {
  return [
    { ...at, type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' },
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

/** One call of the `lookup` tool. */
function lookupCall(toolCallId: string, parentMessageId: string) {
  return [
    {
      ...at,
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName: 'lookup',
      parentMessageId,
    },
    { ...at, type: EventType.TOOL_CALL_ARGS, toolCallId, delta: '{}' },
    { ...at, type: EventType.TOOL_CALL_END, toolCallId },
  ] satisfies Array<StreamChunk>
}

/** A child agent that answers as its spec says. */
function childAgent(name: string, spec: Child): DefinedAgent {
  const first: Array<StreamChunk> = [
    ...(spec.thinks ? thinking(`${name}-thinking`) : []),
    ...(spec.callsTool
      ? lookupCall(`${name}-call`, `${name}-msg-1`)
      : text(`${name}-msg-1`, spec.text)),
  ]
  const scripts = [
    modelCall(`${name}-1`, first, spec.callsTool ? 'tool_calls' : 'stop'),
    ...(spec.callsTool
      ? [modelCall(`${name}-2`, text(`${name}-msg-2`, spec.text), 'stop')]
      : []),
  ]
  return defineAgent({
    name,
    description: `Child ${name}`,
    run: (ctx) =>
      chat({
        adapter: scripted(scripts),
        messages: ctx.messages,
        threadId: ctx.threadId,
        runId: ctx.runId,
        parentRunId: ctx.parentRunId,
        subagentRunId: ctx.subagentRunId,
        resume: ctx.resume,
        tools: [lookup],
      }),
  })
}

/** The model calls each agent tool, in one message. */
function agentCalls(agents: Array<DefinedAgent>): Array<StreamChunk> {
  return agents.flatMap((agent, i) => [
    {
      ...at,
      type: EventType.TOOL_CALL_START,
      toolCallId: `call-${i}`,
      toolCallName: agent.name,
      parentMessageId: 'main-calls',
    },
    {
      ...at,
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: `call-${i}`,
      delta: JSON.stringify({ prompt: 'Go' }),
    },
    { ...at, type: EventType.TOOL_CALL_END, toolCallId: `call-${i}` },
  ])
}

/** A child that routes to its own grandchild. */
function routingAgent(name: string): DefinedAgent {
  const grand = childAgent(`${name}-grand`, answer)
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

const data = (value: unknown): unknown => JSON.parse(JSON.stringify(value))
const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)

async function driver(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  let draws = 0
  const random = vi
    .spyOn(Math, 'random')
    .mockImplementation(() => (++draws % 1000) / 1000)
  try {
    await runAndReload(plan, observe)
  } finally {
    random.mockRestore()
    vi.useRealTimers()
  }
}

async function runAndReload(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const persistence = memoryPersistence()
  const processor = new StreamProcessor()
  processor.addUserMessage('Go', 'u1')
  const agents = plan.children.map((spec, i) =>
    i === 0 && plan.nested
      ? routingAgent(childName(i))
      : childAgent(childName(i), spec),
  )
  const answers = [
    modelCall(RUN_ID, text('main-answer', plan.mainText), 'stop'),
  ]
  const main = scripted(
    plan.strategy === 'exclusive'
      ? []
      : plan.strategy === 'handoff'
        ? answers
        : [modelCall(RUN_ID, agentCalls(agents), 'tool_calls'), ...answers],
  )
  const runErrors: Array<string> = []
  try {
    for await (const chunk of chat({
      adapter: main,
      threadId: 'desk',
      runId: RUN_ID,
      messages: [{ id: 'u1', role: 'user', content: 'Go' }],
      middleware: [withPersistence(persistence)],
      subagents:
        plan.strategy === 'tool'
          ? { agents }
          : {
              agents,
              router: () => agents.map((agent) => agent.name),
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

type Chat = Array<{
  id: string
  role: string
  parts: Array<{
    type: string
    content?: unknown
    subagent?: {
      name?: string
      status?: string
      messages?: unknown
    }
  }>
}>

const seen = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((o) => o.checkpoint === checkpoint)

function setupFailure(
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
 * The chat as both sides must show it. The reload alone has the documented
 * run data of a stored message: `metadata.tanstack.run`, the run timings,
 * and `metadata.tanstack.runId` of a routed run's host row.
 */
function comparable(value: unknown): unknown {
  return withoutReloadData(withoutTimes(value) as Chat)
}

function withoutReloadData(messages: Chat): Chat {
  // A broken reload (a message that is no message) stays as it is: the
  // comparison then reports it.
  return messages.map((message) => {
    if (!Array.isArray(message?.parts)) return message
    const { metadata, ...rest } = message as Chat[number] & {
      metadata?: { tanstack?: Record<string, unknown> }
    }
    const { run: _run, runId: _runId, ...tanstack } = metadata?.tanstack ?? {}
    const { tanstack: _tanstack, ...others } = metadata ?? {}
    const kept = {
      ...others,
      ...(Object.keys(tanstack).length > 0 && { tanstack }),
    }
    return {
      ...rest,
      ...(Object.keys(kept).length > 0 && { metadata: kept }),
      parts: message.parts.map((part) => {
        if (part.type !== 'subagent' || !part.subagent) return part
        const card = part.subagent
        return {
          ...part,
          subagent: {
            ...card,
            messages: withoutReloadData((card.messages ?? []) as Chat),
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
        p.type === 'text' ? [String(p.content)] : [],
      )
      return {
        id: m.id,
        cards: m.parts.flatMap((p) =>
          p.type === 'subagent' ? [String(p.subagent?.name)] : [],
        ),
        ...(texts.length > 0 && { text: texts.join('') }),
      }
    })
}

const RELOAD_EQUALS_LIVE = 'reload equals live with subagents'
const ONE_HOST = 'one host message with the cards'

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
  reached: (plan: History) => reachedStates(plan),
}

oracleProperty<History, Expected>({
  id: 'subagent-reload/reload-equals-live',
  law: {
    statement:
      'For every chat() run with native subagents, reconstructChat over the stored thread equals the chat StreamProcessor built live: messages, ids and subagent cards, leaving out createdAt.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL1): reconstructChat over the stored thread equals the live chat for native subagents, routed or handoff, possibly nested: messages, ids, cards; widened to children started by agent tool calls, whose cards sit where live shows them (before the tool results, in start order); live cards carry parentRunId too.',
    limits:
      "One run per thread; no interrupts, resumes or failing children. Left out: createdAt (two clocks) and the reload's documented run data (metadata.tanstack.run and the host row's metadata.tanstack.runId; decision, 2026-12-16).",
  },
  // The card restore. The recorder and the rest of reconstructChat (pages,
  // interrupts, run timings) serve promises these histories do not reach.
  owns: ['src/subagent-runs.ts#attachSubagentCards'],
  ...shared,
  check: (_plan, observations) => {
    const failed = setupFailure(observations, RELOAD_EQUALS_LIVE)
    if (failed) return failed
    const error = seen(observations, 'reload error')
    if (error)
      return violation(
        'reload error',
        `the reload threw: ${String(error.value)}`,
        RELOAD_EQUALS_LIVE,
      )
    return (
      differs(
        'restored chat',
        RELOAD_EQUALS_LIVE,
        comparable(seen(observations, 'restored chat')?.value),
        comparable(seen(observations, 'live chat')?.value),
        'the reloaded chat differs from the live chat',
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'the reload loses a card',
      law: RELOAD_EQUALS_LIVE,
      history: { constructed: 'two children hand off to main' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: m.parts.filter((p) => p.type !== 'subagent'),
                })),
              }
            : o,
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'subagent-reload/one-host',
  law: {
    statement:
      "For every chat() run with native subagents, the live chat and the reload show the children's cards on one assistant message: a routed run's host message has the id chat() sends, a handoff puts the cards on the parent's answer, or keeps them on the host row when that answer is blank, and agent tool calls put them on the message of the calls.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: subagent A (handoff to main) is ONE message, the card on the parent's answer, as live shows; subagent B (routed) uses the same host id live and stored, the one chat() sends; a blank handoff answer leaves the cards on the host row assistant:<runId>; a card started by a tool call sits on the call's message.",
    limits: 'Same runs as reload equals live with subagents.',
  },
  owns: ['src/subagent-runs.ts#attachSubagentCards'],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, ONE_HOST)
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
