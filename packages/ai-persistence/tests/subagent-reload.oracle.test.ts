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
 * reconstructChat(persistence, request)    // → the live chat: the cards on the call's message, before the results, in start order
 * chat({ subagents: { agents } })           // a child waits for the user's approval
 * reconstructChat(persistence, request)    // → the live chat: the card suspended, its call 'approval-requested'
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
 * parent rows, and each child's transcript through its run recorder, with
 * the card data on its head message. The reload is `reconstructChat`, which
 * rebuilds the cards from the child runs, the pending interrupts and the
 * child transcripts, and puts them on the parent's messages.
 *
 * Reload equals live: for every chat() run with native subagents (no, one or
 * two children; routed, handed off to main, or started by agent tool calls,
 * after which main may call a server tool; a child that thinks, calls a tool,
 * routes to a grandchild or streams its own chunks; a child that throws,
 * fails after some text, or waits for the user's approval or for the client
 * to run a tool), `reconstructChat` equals the live chat (decisions by Alem
 * Tuzlak, GitHub AlemTuzlak, 2026-12-16, SL1, widened 2026-12-17). A handoff
 * is one message with the cards on the parent's answer, or on the host row
 * when no answer shows; a routed run's host message has the id chat() sends,
 * live and stored; a card started by a tool call sits on the call's message,
 * before the tool results, in start order (decisions, 2026-12-16). Agent tool calls run together, so a fast
 * child starts before the child of an earlier call: the start order is not
 * the call order. A waiting child's call shows its approval as the live chat
 * does, `approval-requested` with the approval's id.
 *
 * The model reads the plan: the children's names give the cards, the
 * strategy and a waiting child give the host message and its id. Reload
 * equality is a relation between the live chat and the stored thread. The
 * driver runs the real chat() with scripted adapters, a memory persistence,
 * and a StreamProcessor; Date and Math.random are frozen, so ids repeat.
 *
 * Limits: one run per thread, so no resumes. A routed child never fails: on
 * the RUN_ERROR that ends such a run, `StreamProcessor` renames the card's
 * host message to an id it generates, which no stored thread holds. In an
 * interrupted run of agent tool calls every child waits: the run's
 * MESSAGES_SNAPSHOT moves the live cards after a finished child's tool
 * result. The model calls the agent tools in its first model call: chat()
 * ends each model call with a RUN_FINISHED, so a child that a later call
 * starts has no active run in `StreamProcessor`, and its live card loses
 * `parentRunId`. A store without `listByParentRun` is left out: its reload
 * shows the children's saved text without the cards (store-reference.md). The
 * comparison leaves out `createdAt` (two clocks), the reload's documented run
 * data (`metadata.tanstack.run`, and `metadata.tanstack.runId` on a routed
 * host row; decision, 2026-12-16), and the live-only hint of a failed tool
 * result (`metadata.tanstack.state: 'output-error'`; decision, 2026-11-12).
 * The run lifecycle and onFinish laws of these runs live in the packages/ai
 * reload oracle, which owns chat().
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
  /**
   * After the agent tool calls, main calls a server tool in a model call of
   * its own, then answers.
   */
  looksUp: boolean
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
// A routed child never fails, and in an interrupted run of agent tool calls
// every child waits: the law's limits say why.
const routedChild = fc.oneof(
  chatChild(['answers', 'approval', 'client']),
  rawChild(['answers']),
  routerChild,
)
const toolChild = fc.oneof(
  chatChild(['answers', 'throws', 'errors']),
  rawChild(['answers', 'throws', 'errors']),
  routerChild,
)
const history: fc.Arbitrary<History> = fc.oneof(
  fc.record({
    strategy: fc.constantFrom('exclusive' as const, 'handoff' as const),
    children: fc.array(routedChild, { maxLength: 2 }),
    looksUp: fc.constant(false),
    mainText: words,
    userMetadata: fc.boolean(),
  }),
  fc.record({
    strategy: fc.constant('tool' as const),
    children: fc.array(toolChild, { maxLength: 2 }),
    looksUp: fc.boolean(),
    mainText: words,
    userMetadata: fc.boolean(),
  }),
  fc.record({
    strategy: fc.constant('tool' as const),
    children: fc.array(chatChild(['approval', 'client']), {
      minLength: 1,
      maxLength: 2,
    }),
    looksUp: fc.constant(false),
    mainText: words,
    userMetadata: fc.boolean(),
  }),
)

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
] as const

function reachedStates(plan: History): Array<string> {
  const states: Array<string> = []
  const some = (test: (child: Child) => boolean) => plan.children.some(test)
  if (plan.strategy === 'handoff') states.push(STATES[0])
  if (plan.strategy === 'exclusive') states.push(STATES[1])
  if (plan.children.length === 2) states.push(STATES[2])
  if (some((c) => c.kind === 'router')) states.push(STATES[3])
  if (some((c) => c.thinks)) states.push(STATES[4])
  if (some((c) => c.callsTool)) states.push(STATES[5])
  if (plan.strategy === 'tool') states.push(STATES[6])
  if (plan.children.length === 0) states.push(STATES[7])
  if (some((c) => c.ends === 'throws')) states.push(STATES[8])
  if (some((c) => c.ends === 'errors')) states.push(STATES[9])
  if (some((c) => c.ends === 'approval')) states.push(STATES[10])
  if (some((c) => c.ends === 'client')) states.push(STATES[11])
  if (some((c) => c.kind === 'raw')) states.push(STATES[12])
  if (plan.userMetadata) states.push(STATES[13])
  if (plan.looksUp && plan.children.length > 0) states.push(STATES[15])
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
const constructed = [
  {
    name: 'a routed child thinks and calls a tool',
    enters: [STATES[1], STATES[4], STATES[5]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
      strategy: 'exclusive',
      children: [{ ...answer, thinks: true, callsTool: true, text: 'found' }],
    }),
  },
  {
    name: 'two children hand off to main',
    enters: [STATES[0], STATES[2]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
      strategy: 'handoff',
      children: [answer, { ...answer, text: 'second' }],
    }),
  },
  {
    name: 'a child routes to a grandchild',
    enters: [STATES[1], STATES[3]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
      strategy: 'exclusive',
      children: [router],
    }),
  },
  {
    // A random find: main's answer after the handoff is blank.
    name: 'main answers a handoff with blank text',
    enters: [STATES[0]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
      strategy: 'handoff',
      children: [answer],
      mainText: ' ',
    }),
  },
  {
    name: 'two agent tool calls start a thinking child and a nested one',
    enters: [STATES[6], STATES[2], STATES[3], STATES[4]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
      strategy: 'tool',
      children: [router, { ...answer, thinks: true }],
    }),
  },
  {
    name: 'a nested child hands off to main',
    enters: [STATES[0], STATES[3]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
      strategy: 'handoff',
      children: [router],
    }),
  },
  {
    name: 'the router picks main, so no child starts',
    enters: [STATES[1], STATES[7]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
      strategy: 'exclusive',
      children: [],
    }),
  },
  {
    name: 'agent tool calls start a child that throws and one that fails after some text',
    enters: [STATES[6], STATES[2], STATES[8], STATES[9]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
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
      ...g,
      looksUp: false,
      strategy: 'exclusive',
      children: [answer, { ...answer, callsTool: true, ends: 'approval' }],
    }),
  },
  {
    name: 'agent tool calls start children that wait for an approval and for the client',
    enters: [STATES[6], STATES[2], STATES[10], STATES[11]],
    build: (g: History): History => ({
      ...g,
      looksUp: false,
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
      ...g,
      looksUp: false,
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
      ...g,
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
      ...g,
      looksUp: false,
      strategy: 'handoff',
      children: [{ ...answer, kind: 'raw' }],
      userMetadata: true,
    }),
  },
]

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

const RUN_ID = 'run-1'
const childName = (i: number) => `child-${i}`
const waits = (child: Child) =>
  child.ends === 'approval' || child.ends === 'client'

interface Expected {
  /** The assistant messages of the chat: id, and its cards in order. */
  assistants: Array<{ id: string; cards: Array<string>; text?: string }>
}

function model(plan: History): Expected {
  const cards = plan.children.map((_, i) => childName(i))
  const host = { id: `assistant:${RUN_ID}`, cards }
  // Main's answer, unless it is blank, or a child waits and ends the run
  // before main answers.
  const [reply] =
    plan.mainText.trim() === '' || plan.children.some(waits)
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
  return {
    assistants: [
      { id: 'main-calls', cards },
      ...(plan.looksUp ? [{ id: 'main-lookup', cards: [] }] : []),
      ...(reply ? [{ ...reply, cards: [] }] : []),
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
 * with app metadata only, the third with none.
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
        yield* text(`${name}-raw-2`, 'two', { app: 'x' })
        yield* text(`${name}-raw-3`, 'three')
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

/** The model call of main that calls each agent tool, in one message. */
function agentCalls(agents: Array<DefinedAgent>): Array<StreamChunk> {
  const prompt = JSON.stringify({ prompt: 'Go' })
  return modelCall(
    RUN_ID,
    agents.flatMap((agent) =>
      toolCall(`call-${agent.name}`, agent.name, 'main-calls', prompt),
    ),
    'tool_calls',
  )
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
  const metadata = plan.userMetadata ? { app: 'u' } : undefined
  const processor = new StreamProcessor()
  processor.addUserMessage('Go', 'u1', metadata)
  // With no children the agents exist, but the router or the model picks
  // main.
  const started = plan.children.map(agentOf)
  const agents =
    started.length > 0 ? started : [chatAgent(childName(0), answer)]
  const answers = [
    modelCall(RUN_ID, text('main-answer', plan.mainText), 'stop'),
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
  const main = scripted(
    started.length === 0 || plan.strategy === 'handoff'
      ? answers
      : plan.strategy === 'exclusive'
        ? []
        : [agentCalls(agents), ...lookups, ...answers],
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
      tools: [lookup],
      subagents:
        plan.strategy === 'tool'
          ? { agents }
          : {
              agents,
              router: () =>
                started.length === 0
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
type Part = {
  type: string
  name?: string
  content?: unknown
  state?: string
  approval?: unknown
  metadata?: Metadata
  subagent?: {
    name?: string
    status?: string
    messages?: unknown
  }
}
type Chat = Array<{
  id: string
  role: string
  metadata?: Metadata
  parts: Array<Part>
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
  reached: (plan: History, trace: ReadonlyArray<Observation>) => [
    ...reachedStates(plan),
    ...(startsOutOfCallOrder(trace) ? [STATES[14]] : []),
  ],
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
const cardsAs = (
  messages: Chat,
  change: (card: NonNullable<Part['subagent']>) => Part['subagent'],
): Chat =>
  messages.map((m) => ({
    ...m,
    parts: m.parts.map((p) =>
      p.subagent ? { ...p, subagent: change(p.subagent) } : p,
    ),
  }))

oracleProperty<History, Expected>({
  id: 'subagent-reload/reload-equals-live',
  law: {
    statement:
      'For every chat() run with native subagents, reconstructChat over the stored thread equals the chat StreamProcessor built live: messages, ids and subagent cards, leaving out createdAt.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL1): reconstructChat over the stored thread equals the live chat for native subagents, routed or handoff, possibly nested: messages, ids, cards; widened to children started by agent tool calls, whose cards sit where live shows them (before the tool results, in start order); live cards carry parentRunId too. 2026-12-17: widened to interrupted runs, failing and erroring children, and a run with no children; reconstructChat must still equal the live chat.',
    limits:
      "One run per thread, so no resumes. A routed child never fails (on the RUN_ERROR that ends the run, StreamProcessor renames the card's host message to a generated id). In an interrupted run of agent tool calls every child waits (the run's MESSAGES_SNAPSHOT moves the live cards after a finished child's tool result). The model calls the agent tools in its first model call (a child that a later call starts has no active run in StreamProcessor, so its live card loses parentRunId). No store without listByParentRun (its reload shows the children's saved text, not the cards). Left out: createdAt (two clocks), the reload's documented run data (metadata.tanstack.run and the host row's metadata.tanstack.runId; decision, 2026-12-16), and the live-only hint of a failed tool result (metadata.tanstack.state 'output-error'; decision, 2026-11-12).",
  },
  // The card restore. The recorder and the rest of reconstructChat (pages,
  // run timings) serve promises these histories do not reach.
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
            messages: (card.messages as Chat).map((m) => ({
              ...m,
              parts: m.parts.map(({ approval: _approval, ...p }) =>
                p.state === 'approval-requested'
                  ? { ...p, state: 'input-complete' }
                  : p,
              ),
            })),
          })),
        ),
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
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: subagent A (handoff to main) is ONE message, the card on the parent's answer, as live shows; subagent B (routed) uses the same host id live and stored, the one chat() sends; a blank handoff answer leaves the cards on the host row assistant:<runId>; a card started by a tool call sits on the call's message. 2026-12-17: widened to interrupted runs, failing and erroring children, and a run with no children.",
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
