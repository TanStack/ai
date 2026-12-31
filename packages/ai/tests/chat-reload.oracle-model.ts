/**
 * The histories, the model and the driver that the chat-reload oracles share
 * (`chat-reload*.oracle.test.ts`). This module registers no test: each oracle
 * file states its own laws, owns its own code, and reads the checkpoints its
 * checks need through `reading`.
 *
 * A history is one `chat()` run and what comes after it: the user's message,
 * up to two server rounds and a last agent call that may end on client calls
 * or a structured output, an optional approval asked in a first request and
 * answered in the next ones, and the stored transcript in the shapes a store
 * that `chat()` did not write can hold. A later request sends the client's
 * chat, or the transcript the server stored; the first request can be a
 * durable takeover, which the client reads from the event log. Constructed
 * histories reach each state in `STATES`.
 *
 * The driver runs the real `chat()` with `fakeText`, wrapped to act as the
 * OpenAI, Anthropic and Gemini adapters do: `parentMessageId` on
 * `TOOL_CALL_START`, a new message id for each model call, a thinking
 * signature, a redacted thinking block, and text after the tool calls. A
 * structured output comes from the adapter's own stream or from `chat()`'s
 * fallback around `adapter.structuredOutput`. A `StreamProcessor` takes the
 * stream as a client does, and each later request is a stream of its own.
 * The clock moves one second when a model call starts and half a second when
 * a streamed call ends; Math.random steps by the golden ratio, so no two ids
 * a run makes up are alike, and two runs of one history are equal.
 *
 * The model reads the plan, never production: the planned tool values are
 * the expected outputs, the valid emissions (first per key) are the expected
 * ui-resource parts, and each model call that sends output is one step.
 * Observations are data: Dates become ISO text, and a key whose value is
 * `undefined` stays, so `{ name: undefined }` and `{}` are different chats.
 */
import fc from 'fast-check'
import { vi } from 'vitest'
import { differs } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { chat } from '../src/activities/chat/index'
import { maxIterations } from '../src/activities/chat/agent-loop-strategies'
import type { AnyTextAdapter } from '../src/activities/chat/adapter'
import type { ChatMiddleware } from '../src/activities/chat/middleware/types'
import {
  convertMessagesToModelMessages,
  modelMessagesToUIMessages,
} from '../src/activities/chat/messages'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import type { StreamProcessorEvents } from '../src/activities/chat/stream/processor'
import { fakeText } from '../src/testing'
import type { FakeResponse } from '../src/testing'
import { EventType } from '../src/types'
import type {
  ContentPart,
  ModelMessage,
  RunAgentResumeItem,
  StreamChunk,
  Tool,
  ToolExecutionContext,
  UIMessage,
} from '../src/types'
import { uiMessagesToWire } from '../src/utilities/ag-ui-wire'
import { chatParamsFromRequestBody } from '../src/utilities/chat-params'
import { REDACTED_THINKING_ID_PREFIX } from '../src/utilities/reasoning-encrypted-value'
import {
  asStoredReplay,
  isStoredReplayChunk,
} from '../src/utilities/stored-replay'

// ---------------------------------------------------------------------------
// Histories
// ---------------------------------------------------------------------------

type Json = fc.JsonValue

/** How an emitted ui-resource value misses the `UIResourcePart` shape. */
const BROKEN = [
  'no mimeType',
  'number uri',
  'no toolName',
  'null resource',
  'array resource',
  'other type',
] as const

type Broken = (typeof BROKEN)[number]

/** One `ctx.emitCustomEvent('ui-resource', value)` call of a server tool. */
interface Emission {
  uri: string
  toolName: string
  /** The value also carries `serverId` and `meta`. */
  extra: boolean
  broken: Broken | null
}

interface ServerCall {
  /** The tool throws instead of returning `value`. */
  fails: boolean
  input: { [k: string]: Json }
  value: Json
  /** What the tool passes to `context.setResultMetadata` before it returns
   * or throws. */
  meta: { [k: string]: Json } | null
  /** The ui-resources the tool emits before it returns or throws. */
  emits: Array<Emission>
}

/** An entry of a stored `uiResources` list that `chat()` did not write. */
const JUNK_KINDS = [
  'valid',
  'null',
  'string',
  'array',
  'no type',
  'other type',
  'number toolCallId',
  'number toolName',
  'null resource',
  'array resource',
  'number uri',
  'no mimeType',
] as const

type JunkKind = (typeof JUNK_KINDS)[number]

interface Junk {
  /** The stored `uiResources`: entries added after the stored ones, or a
   * value that is not an array and replaces them. */
  stored: Array<{ kind: JunkKind; uri: string }> | 'notarray' | 7
}

/** Strings that do not parse as a date. The last one has the ISO-8601 form. */
const UNPARSEABLE = [
  '',
  ' ',
  'not-a-date',
  'yesterday',
  'Invalid Date',
  '2026-13-45T00:00:00.000Z',
] as const

/**
 * A createdAt written over the stored rows of one message: kept as chat()
 * stored it, a time (a `Date`, or the ISO-8601 text JSON writes for one), or
 * a value that is not a time.
 */
export type StoredTime =
  | { kind: 'kept' | 'date' | 'iso' | 'invalid date' | 'null' }
  | { kind: 'text'; text: (typeof UNPARSEABLE)[number] }
  | { kind: 'number'; value: number }

/**
 * Shapes a store that chat() did not write can hold, applied to the stored
 * transcript for another reload.
 */
interface Odd {
  /** The store lost each assistant row that holds tool calls. */
  orphans: boolean
  /** An assistant row with no content, tool calls or thinking follows the
   * first row. */
  emptyAssistant: boolean
  /** The rows keep their ids, lose them, or all take the first row's id. */
  /** The rows keep their ids, lose them, all take the first row's id, or
   * each assistant row after the first of a turn is named as its segment
   * (`<id>-segment-<n>`). */
  ids: 'kept' | 'dropped' | 'repeated' | 'segments'
  /** Tool rows hold null content. */
  nullToolContent: boolean
  /** Each assistant row holds an empty thinking entry, or an empty list. */
  emptyThinking: boolean
  /** Each row with a structured output also has a block order: its text,
   * then its thinking. chat() never writes one there. */
  blockOrder: boolean
}

interface Rewrite {
  /** createdAt values written over the rows: message n of the stored order
   * gets entry n mod length. */
  times: Array<StoredTime>
  /** The store lost each assistant row that holds tool calls, so its tool
   * rows stand alone. */
  orphans: boolean
}

interface ClientCall {
  input: { [k: string]: Json }
  value: Json
}

/** The blocks of one model call, besides its tool calls. */
interface Blocks {
  thinking: string | null
  /** The provider's signature for the thinking block. */
  signature: string | null
  /** The data of a redacted thinking block, sent before any thinking. */
  redacted: string | null
  text: string | null
  /** Text the model sends after its tool calls, in the same message. */
  after: string | null
}

interface Round extends Blocks {
  calls: Array<ServerCall>
  /** The model call ends at the output limit (finish reason 'length'): its
   * tool calls never run. */
  cut: boolean
}

/** The run has an `outputSchema`: after the agent loop, one more model call
 * answers with this JSON object. */
interface Structured {
  value: { [k: string]: Json }
  /** The adapter streams that call itself, as the OpenAI and Gemini adapters
   * do. Otherwise chat() wraps `adapter.structuredOutput` in events. */
  native: boolean
  /** Reasoning the native stream sends before the JSON. */
  reasoning: string | null
  /** The run has no tools, so chat() skips the agent loop. Only when the
   * plan has no server rounds and no client calls. */
  withoutTools: boolean
}

interface Ending extends Blocks {
  text: string | null
  /** Client tool calls the run ends on. */
  clientCalls: Array<ClientCall>
  /** The client answers them with `addToolResult` before the reload. When
   * false, the chat reloads while they wait. */
  answered: boolean
  /** A run that waits on client calls never reaches the structured output. */
  structured: Structured | null
  /** The last model call fails after its output: RUN_ERROR in place of
   * RUN_FINISHED. */
  fails: boolean
}

export interface History {
  /** The user's message: text, or text and media parts. */
  user: string | Array<UserPart>
  /** The sender name the client gives the user's message. */
  userName: string | null
  rounds: Array<Round>
  ending: Ending
  /** Junk written into the stored `uiResources` of the assistant row that
   * owns the first server call, for a second reload. */
  junk: Junk | null
  /** The stored transcript changed for another reload, as a store that
   * chat() did not write could hold it. */
  rewrite: Rewrite | null
  /** A foreign AG-UI stream, fed to its own StreamProcessor. */
  foreign: Array<ForeignStep>
  /** The adapter wraps each model call in STEP events of its own. */
  adapterSteps: boolean
  /** The adapter names no tool-call parent and gives every model call's
   * reasoning the same message id. */
  plainIds: boolean
  /** The first model call passes a child run through, as a harness adapter
   * does: SUBAGENT_STARTED, the child's chunks tagged with its
   * subagentRunId (with or without thinking), SUBAGENT_FINISHED. A child
   * that makes a client call ends on a call of the client tool, which the
   * client answers with `addToolResult` after the run. */
  harnessChild: 'none' | 'text' | 'thinking' | 'client call' | 'repeated finish'
  /** The adapter passes the harness child through before its call's own
   * output (else after it), so the call's first output names the message
   * that holds the card. */
  harnessFirst: boolean
  /** `agentLoopStrategy: maxIterations(rounds)`: the loop stops after the
   * server rounds, before the last agent call. */
  stopsAfterRounds: boolean
  /** Middleware (`onShouldContinue`) ends the request that answers a server
   * gate after its resumed tools, before the next model call. */
  stopsAfterResume: boolean
  /** The chat already holds more than 1000 messages named after the first
   * tool call's id (`call-0-0`, `call-0-0-2`, …): every message of the chat,
   * the user's prompt too. An answer that the tool call names takes the
   * first free name after them. */
  crowdedIds: boolean
  /** The stored transcript in odd shapes, for another reload. */
  odd: Odd | null
  /** A first request whose only model call asks to run a server tool that
   * needs approval; the user approves, denies or cancels it, and the plan
   * runs in the next request, which resumes the run. */
  approval: Approval | null
  /** Round 0's model call also calls a tool that does not exist. */
  unknownCall: boolean
  /** When the run waits on client calls, the client cancels them in the
   * next request, and the model answers once more. */
  cancelClientCalls: boolean
  /** The server keeps the thread: each later request that answers with
   * resume entries sends the transcript the server stored (the last
   * request's `ctx.messages`, kept as JSON) as its messages, not the client's
   * chat. An older client, whose answers are only in its chat, sends it. */
  serverThread: boolean
  /** A durable takeover of the first request: the first host stopped once
   * the event log held this many chunks of its first model call. A second
   * host runs the request again: its adapter sends those chunks again marked
   * as stored replays (`asStoredReplay`), then goes on live, and middleware
   * drops each marked chunk from the stream, as `withSandbox` does. The
   * client reads the log: the first host's chunks, then the second host's. */
  takeover: number | null
  /** The first host also saved the STEP_STARTED that the next, unstored
   * chunk of that call opens, and died before that chunk. The second host
   * replays that step event marked as stored, as alignment does. */
  cutAfterStep: boolean
  /** The second host replays a stored STEP_FINISHED named `model-call-1`
   * before the first live chunk. chat() adopts a stored model-call
   * STEP_STARTED only, so this finish is dropped. */
  storedForeignStep: boolean
  /** On a takeover, the adapter sends RUN_STARTED at the start of each model
   * call; with false it sends none, so chat() makes the run's own. */
  runStarted: boolean
  /** A server that keeps the client's chat: a request whose answer is only
   * in the chat is stored first (the chat converted to rows, and the store
   * gives each tool row an id and a time), and the run starts from the
   * stored rows, with no resume entry. */
  storedChat: boolean
  /** The store's rows predate the reply marks (an older store): its tool
   * rows have no `metadata.tanstack`, and the request carries the answer in
   * a resume entry too. */
  oldRows: boolean
  /** The store keeps a stray row before the gate's reply: a row of another
   * role (assistant) that carries the gate call's toolCallId, with plain
   * text or with the text of the approval reply. With `answer`, the request
   * sends the client's chat, with its answered tool-call part, and then the
   * store's reply row of the gate with the other answer. */
  strayRow: 'none' | 'plain' | 'reply' | 'answer'
  /** After the run, a late MESSAGES_SNAPSHOT of the chat comes with no run
   * open (a client that joins late), and then the stream ends. */
  lateSnapshot: boolean
  /** The client gets the last request's RUN_FINISHED a second time (a
   * stream end replayed after a reconnect). */
  replaysEnd: boolean
  /** After a run that ends with an answer, the user sends another message
   * and the model answers it with only blank text, which the chat drops:
   * that request writes no assistant message. */
  blankTurn: boolean
  /** Before that blank answer, the chat reopens in a new processor, as
   * ChatClient does with saved state: the messages as initialMessages, a
   * saved copy through setMessages, or a saved copy as an older page through
   * prependMessages. */
  reopens: Reopen
}

/** The user's answer to the gate call's approval, and the value the gate
 * tool returns when it runs. */
interface Approval {
  decision: 'approved' | 'denied' | 'cancelled'
  value: Json
  /** The next request sends the answer as a resume entry, or only in the
   * chat's messages (the answered tool-call part), as an older client does;
   * or the chat reloads before a next request, from the client's own chat.
   * Only a resume entry can cancel. */
  via: 'resume' | 'messages' | 'unsent'
  /** The first request runs a server round before the gate call, so the
   * next request starts from a chat that holds a tool result. */
  afterRound: boolean
  /** The gate is a server tool, or a client tool: once approved, the next
   * request asks the client to run it, and the request after that goes on. */
  tool: 'server' | 'client'
  /** The gate call's model call also calls another tool, before or after
   * the gate: a client tool, which the client answers along with the
   * approval, or a server tool, which runs once the approval is answered. */
  aside: Aside
  /** An approved client gate: the client runs it and the request after
   * goes on, or the chat reloads while it waits on the client. */
  clientRuns: boolean
}
type Aside =
  | 'none'
  | 'client before'
  | 'client after'
  | 'client fails after'
  /** The client fails the call and still passes an output. */
  | 'client fails with output'
  | 'server before'
  | 'server after'
  /** A client call that the client answers in a later request, not with
   * the approval: only reload equals live runs it. */
  | 'client later'
const ASIDES = [
  'none',
  'client before',
  'client after',
  'client fails after',
  'client fails with output',
  'server before',
  'server after',
] as const satisfies ReadonlyArray<Aside>

/** The approval of a gate call, with one of these calls beside it. */
function approvals(asides: ReadonlyArray<Aside>) {
  return fc.option(
    fc.oneof(
      fc.record({
        decision: fc.constantFrom('approved' as const, 'denied' as const),
        value: toolValue,
        via: fc.constantFrom(
          'resume' as const,
          'messages' as const,
          'unsent' as const,
        ),
        afterRound: fc.boolean(),
        tool: fc.constantFrom('server' as const, 'client' as const),
        aside: fc.constantFrom(...asides),
        clientRuns: fc.boolean(),
      }),
      fc.record({
        decision: fc.constant('cancelled' as const),
        value: toolValue,
        via: fc.constant('resume' as const),
        afterRound: fc.boolean(),
        tool: fc.constantFrom('server' as const, 'client' as const),
        aside: fc.constantFrom(...asides),
        clientRuns: fc.boolean(),
      }),
    ),
    { nil: null },
  )
}

/**
 * One step of a foreign AG-UI stream (a server that is not `chat()`): a new
 * assistant message `a<n>` that may own tool call `c<n>` and may think first
 * (its reasoning content carries `tanstack.thought: 'a<n>'`; its TEXT_MESSAGE_END
 * carries `tanstack.ended: 'a<n>'`). Nothing seals a message inside one call,
 * so the reasoning joins the open message: the one before, or its own when it
 * is the first. A step can also be a ui-resource
 * event that names its own tool call id. `c0` and `c1` are mapped once
 * message 0 or 1 owns them; `f1` and `f2` are never mapped. A node step is
 * an AG-UI step of the server's own (one graph node, as LangGraph sends
 * them), which `chat()` did not make: inside the last message, before its
 * end, or between messages. A stray end is a TEXT_MESSAGE_END, with metadata,
 * of a message the chat does not hold: one that no TEXT_MESSAGE_START named,
 * or one that the stream started and the app removed (`setMessages`) before
 * its end.
 */
type ForeignStep =
  | { kind: 'message'; call: boolean; late: boolean; thinks: boolean }
  | { kind: 'ui'; toolCallId: string; uri: string; broken: Broken | null }
  | { kind: 'node'; inside: boolean }
  | { kind: 'stray'; removed: boolean }

const hasNegativeZero = (value: unknown): boolean =>
  Object.is(value, -0) ||
  (value !== null &&
    typeof value === 'object' &&
    Object.values(value).some(hasNegativeZero))

const isJson = (value: unknown): value is Json =>
  value === null ||
  ['boolean', 'string'].includes(typeof value) ||
  (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'object' && Object.values(value).every(isJson))

const withoutNegativeZero = (value: Json): Json =>
  Object.is(value, -0)
    ? 0
    : Array.isArray(value)
      ? value.map(withoutNegativeZero)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [
              k,
              v === undefined ? null : withoutNegativeZero(v),
            ]),
          )
        : value

// JSON has no -0, so a tool value is a JSON value without it (a limit).
const jsonValue: fc.Arbitrary<Json> = fc
  .jsonValue({ maxDepth: 2 })
  .map(withoutNegativeZero, (value) => {
    if (!isJson(value) || hasNegativeZero(value))
      throw new Error('not a JSON tool value without -0')
    return value
  })

// The class of Finding 1: strings that are also JSON text.
const jsonTextString = jsonValue.map(
  (value) => JSON.stringify(value),
  (text) => {
    if (typeof text !== 'string') throw new Error('not a string')
    const value: Json = JSON.parse(text)
    if (JSON.stringify(value) !== text) throw new Error('not canonical JSON')
    return value
  },
)

// Text and media parts with url and data sources: a multimodal user message,
// or a tool result that is a ContentPart array.
const TEXT_PART = { type: 'text', content: 'look' } satisfies ContentPart

/** An empty text part: the model must never get it. */
const EMPTY_TEXT = { type: 'text', content: '' } satisfies ContentPart

const IMAGE_URL = {
  type: 'image',
  source: { type: 'url', value: 'https://example.com/a.png' },
} satisfies ContentPart

const IMAGE_DATA = {
  type: 'image',
  source: { type: 'data', value: 'aGk=', mimeType: 'image/png' },
} satisfies ContentPart

const AUDIO_DATA = {
  type: 'audio',
  source: { type: 'data', value: 'aGk=', mimeType: 'audio/wav' },
} satisfies ContentPart

const DOCUMENT_URL = {
  type: 'document',
  source: {
    type: 'url',
    value: 'https://example.com/a.pdf',
    mimeType: 'application/pdf',
  },
} satisfies ContentPart

type UserPart =
  | typeof TEXT_PART
  | typeof EMPTY_TEXT
  | typeof IMAGE_URL
  | typeof IMAGE_DATA
  | typeof AUDIO_DATA
  | typeof DOCUMENT_URL

const contentParts = fc.array(
  fc.constantFrom<UserPart>(
    TEXT_PART,
    IMAGE_URL,
    IMAGE_DATA,
    AUDIO_DATA,
    DOCUMENT_URL,
  ),
  { minLength: 1, maxLength: 3 },
)

const toolValue: fc.Arbitrary<Json> = fc.oneof(
  jsonTextString,
  fc.string({ unit: 'binary', maxLength: 12 }),
  jsonValue,
  contentParts,
)

const emission: fc.Arbitrary<Emission> = fc.record({
  uri: fc.constantFrom('ui://a', 'ui://b'),
  toolName: fc.constantFrom('w', 'v'),
  extra: fc.boolean(),
  broken: fc.oneof(
    { arbitrary: fc.constant(null), weight: 3 },
    { arbitrary: fc.constantFrom(...BROKEN), weight: 1 },
  ),
})

const junk: fc.Arbitrary<Junk | null> = fc.option(
  fc.record({
    stored: fc.oneof(
      fc.array(
        fc.record({
          kind: fc.constantFrom(...JUNK_KINDS),
          uri: fc.constantFrom('ui://a', 'ui://b'),
        }),
        { minLength: 1, maxLength: 6 },
      ),
      fc.constantFrom('notarray' as const, 7 as const),
    ),
  }),
  { nil: null },
)

const oddShapes: fc.Arbitrary<Odd | null> = fc.option(
  fc.record({
    orphans: fc.boolean(),
    emptyAssistant: fc.boolean(),
    ids: fc.constantFrom(
      'kept' as const,
      'dropped' as const,
      'repeated' as const,
      'segments' as const,
    ),
    nullToolContent: fc.boolean(),
    emptyThinking: fc.boolean(),
    blockOrder: fc.boolean(),
  }),
  { nil: null },
)

const rewrite: fc.Arbitrary<Rewrite | null> = fc.option(
  fc.record({
    times: fc.array(
      fc.oneof(
        fc.record({
          kind: fc.constantFrom(
            'kept' as const,
            'date' as const,
            'iso' as const,
            'invalid date' as const,
            'null' as const,
          ),
        }),
        fc.record({
          kind: fc.constant('text' as const),
          text: fc.constantFrom(...UNPARSEABLE),
        }),
        // Epoch milliseconds too: a number is never read as a time.
        fc.record({
          kind: fc.constant('number' as const),
          value: fc.oneof(
            fc.integer({ min: 0, max: Date.UTC(2100, 0, 1) }),
            fc.double(),
          ),
        }),
      ),
      { minLength: 1, maxLength: 4 },
    ),
    orphans: fc.boolean(),
  }),
  { nil: null },
)

const toolInput = fc.dictionary(
  fc.string({ unit: 'binary', maxLength: 4 }),
  jsonValue,
  { maxKeys: 3 },
)

const words = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 })

const maybeWords = fc.option(words, { nil: null })

// Whitespace-only text: some models (Gemini) answer only a newline.
const blank = fc.constantFrom(' ', '\n', ' \n')

const text = fc.oneof(words, blank)

const maybeText = fc.option(text, { nil: null })

const resultMeta = fc.option(
  fc.dictionary(fc.string({ unit: 'binary', maxLength: 4 }), jsonValue, {
    minKeys: 1,
    maxKeys: 2,
  }),
  { nil: null },
)

const blocks = {
  thinking: maybeWords,
  signature: maybeWords,
  redacted: maybeWords,
  after: maybeText,
}

const round: fc.Arbitrary<Round> = fc.record({
  ...blocks,
  text: maybeText,
  calls: fc.array(
    fc.record({
      fails: fc.boolean(),
      input: toolInput,
      value: toolValue,
      meta: resultMeta,
      emits: fc.array(emission, { maxLength: 3 }),
    }),
    { minLength: 1, maxLength: 2 },
  ),
  cut: fc.boolean(),
})

const structuredAnswer: fc.Arbitrary<Structured> = fc.record({
  value: toolInput,
  native: fc.boolean(),
  reasoning: maybeWords,
  withoutTools: fc.boolean(),
})

const noClientCalls = fc.array(
  fc.record({ input: toolInput, value: toolValue }),
  { maxLength: 0 },
)

const ending: fc.Arbitrary<Ending> = fc.oneof(
  // The last agent turn may have no text: only thinking, nothing at all, or
  // a structured output after it.
  fc.record({
    ...blocks,
    text: maybeText,
    clientCalls: noClientCalls,
    answered: fc.constant(true),
    structured: fc.option(structuredAnswer, { nil: null }),
    fails: fc.boolean(),
  }),
  fc.record({
    ...blocks,
    text: maybeText,
    clientCalls: fc.array(fc.record({ input: toolInput, value: toolValue }), {
      minLength: 1,
      maxLength: 2,
    }),
    answered: fc.boolean(),
    structured: fc.option(structuredAnswer, { nil: null }),
    fails: fc.constant(false),
  }),
)

const foreignStep: fc.Arbitrary<ForeignStep> = fc.oneof(
  fc.record({
    kind: fc.constant('message' as const),
    call: fc.boolean(),
    late: fc.boolean(),
    thinks: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant('ui' as const),
    toolCallId: fc.constantFrom('c0', 'c1', 'f1', 'f2'),
    uri: fc.constantFrom('ui://a', 'ui://b'),
    broken: fc.oneof(
      { arbitrary: fc.constant(null), weight: 3 },
      { arbitrary: fc.constantFrom(...BROKEN), weight: 1 },
    ),
  }),
  fc.record({ kind: fc.constant('node' as const), inside: fc.boolean() }),
  fc.record({ kind: fc.constant('stray' as const), removed: fc.boolean() }),
)

const historyFields = {
  user: fc.oneof(text, contentParts),
  userName: maybeWords,
  rounds: fc.array(round, { maxLength: 2 }),
  ending,
  junk,
  rewrite,
  foreign: fc.array(foreignStep, { maxLength: 8 }),
  adapterSteps: fc.boolean(),
  plainIds: fc.boolean(),
  harnessChild: fc.oneof(
    { arbitrary: fc.constant('none' as const), weight: 2 },
    {
      arbitrary: fc.constantFrom(
        'text' as const,
        'thinking' as const,
        'client call' as const,
        'repeated finish' as const,
      ),
      weight: 1,
    },
  ),
  stopsAfterRounds: fc.boolean(),
  stopsAfterResume: fc.constant(false),
  harnessFirst: fc.constant(false),
  // Rare: a crowded chat makes every run slow.
  crowdedIds: fc.oneof(
    { arbitrary: fc.constant(false), weight: 99 },
    { arbitrary: fc.constant(true), weight: 1 },
  ),
  odd: oddShapes,
  unknownCall: fc.boolean(),
  cancelClientCalls: fc.boolean(),
  serverThread: fc.boolean(),
  // Rare: a takeover runs the first request twice.
  takeover: fc.oneof(
    { arbitrary: fc.constant(null), weight: 4 },
    { arbitrary: fc.integer({ min: 1, max: 12 }), weight: 1 },
  ),
  cutAfterStep: fc.boolean(),
  // Rare: the constructed history is the one that must be able to shrink.
  storedForeignStep: fc.oneof(
    { arbitrary: fc.constant(false), weight: 8 },
    { arbitrary: fc.constant(true), weight: 1 },
  ),
  runStarted: fc.boolean(),
  storedChat: fc.boolean(),
  oldRows: fc.constant(false),
  strayRow: fc.constant('none' as const),
  lateSnapshot: fc.constant(false),
  replaysEnd: fc.constant(false),
  blankTurn: fc.constant(false),
  reopens: fc.constant<Reopen>('no'),
  approval: approvals(ASIDES),
}

export const history: fc.Arbitrary<History> = fc.record(historyFields)

/** The histories of the denied-row law: also an older store whose rows
 * have no reply marks. */
export const historyWithOldRows: fc.Arbitrary<History> = fc.record({
  ...historyFields,
  oldRows: fc.boolean(),
  strayRow: fc.constantFrom(
    'none' as const,
    'plain' as const,
    'reply' as const,
    'answer' as const,
  ),
  approval: approvals([...ASIDES, 'client later']),
})

/** The histories of the harness-child law: also a harness child that the
 * adapter passes through before its call's own output. */
export const historyWithHarnessFirst: fc.Arbitrary<History> = fc.record({
  ...historyFields,
  harnessFirst: fc.boolean(),
})

/** The histories of reload equals live: also middleware that ends the
 * request that answers a server gate after its resumed tools. */
export const historyStoppingAfterResume: fc.Arbitrary<History> = fc.record({
  ...historyFields,
  stopsAfterResume: fc.boolean(),
  approval: approvals([...ASIDES, 'client later']),
})

type Reopen = 'no' | 'initialMessages' | 'setMessages' | 'prependMessages'
const REOPENS = [
  'no',
  'initialMessages',
  'setMessages',
  'prependMessages',
] as const satisfies ReadonlyArray<Reopen>

/** The histories of the stream-end law: also a late snapshot after the
 * run, and a stream end that comes twice, after middleware that ends the
 * request after its resumed tools. */
export const historyWithStreamEnds: fc.Arbitrary<History> = fc.record({
  ...historyFields,
  stopsAfterResume: fc.boolean(),
  lateSnapshot: fc.boolean(),
  replaysEnd: fc.boolean(),
  blankTurn: fc.boolean(),
  reopens: fc.constantFrom(...REOPENS),
})

/** The histories of the user-content law: also a user message with no
 * parts, and one with empty text parts. */
export const historyWithBareUser: fc.Arbitrary<History> = fc.record({
  ...historyFields,
  user: fc.oneof(
    { arbitrary: text, weight: 4 },
    { arbitrary: contentParts, weight: 4 },
    {
      arbitrary: fc.array(fc.constant<UserPart>(TEXT_PART), { maxLength: 0 }),
      weight: 1,
    },
    {
      arbitrary: fc.array(
        fc.constantFrom<UserPart>(EMPTY_TEXT, TEXT_PART, IMAGE_URL),
        { minLength: 2, maxLength: 3 },
      ),
      weight: 1,
    },
  ),
})

export const serverCallId = (r: number, i: number) => `call-${r}-${i}`

export const clientCallId = (i: number) => `ask-${i}`

/** The tool call that waits on the user's approval. */
export const GATE_CALL = 'gate-0'

/** The server call of the round before the gate call. */
const PRE_CALL = 'pre-0'

/** The model calls of the first request of an approval history. */
const gateCalls = (plan: History) =>
  plan.approval === null ? 0 : plan.approval.afterRound ? 2 : 1

/** The chat reloads after the user answers, before any next request. */
export const isUnsent = (plan: Pick<History, 'approval'>) =>
  plan.approval?.via === 'unsent'
/** The client call beside the gate call, and the client's answer to it. */
const ASIDE_CALL = 'ask-g'
const ASIDE_VALUE = 'answer'
/** The error of the client's call beside the gate, when it fails. */
const ASIDE_ERROR = 'the client tool failed'
/** The server call beside the gate call, which returns 'ok'. */
const SERVER_ASIDE = 'srv-g'
/** The call to a tool that does not exist. */
const UNKNOWN_CALL = 'call-x'
/** The tool calls of the gate's model call: the gate, and the call beside
 * it, before or after it. */
const gateTurn = ({ tool, aside }: Approval) => {
  const gate = {
    id: GATE_CALL,
    name: tool === 'client' ? 'guardedAsk' : 'guarded',
    input: {},
  }
  if (aside === 'none') return [gate]
  const beside = aside.startsWith('client')
    ? { id: ASIDE_CALL, name: 'ask', input: {} }
    : { id: SERVER_ASIDE, name: 'echo', input: {} }
  return aside.endsWith('before') ? [beside, gate] : [gate, beside]
}
/** An approved client gate: the next request asks the client to run it, and
 * the request after that goes on with the plan. */
const runsClientGate = (plan: Pick<History, 'approval'>) =>
  plan.approval?.tool === 'client' &&
  plan.approval.decision === 'approved' &&
  plan.approval.via !== 'unsent'
/** The chat reloads while an approved client gate waits on the client. */
const waitsOnClientGate = (plan: Pick<History, 'approval'>) =>
  runsClientGate(plan) && plan.approval?.clientRuns === false

/**
 * The reply the approval flow writes for a call the user answered that has
 * not run, exactly as it writes it: a row stored before the
 * `toolResultKind` mark counts as a reply only when it holds this text
 * (decisions, 2026-12-15 and 2026-12-17).
 */
const APPROVED_REPLY =
  '{"approved":true,"pendingExecution":true,"message":"User approved this action"}'
const DENIED_REPLY = '{"approved":false,"message":"User denied this action"}'

/**
 * The stored transcript holds the user's answer to the gate call while the
 * gate has not run: an answer the client never sent (the client chat is
 * stored), or an approved client gate that waits on the client.
 */
export function storedReplies(plan: Pick<History, 'approval'>) {
  const answer = plan.approval?.decision
  if (answer === undefined || answer === 'cancelled') return []
  if (!isUnsent(plan) && !waitsOnClientGate(plan)) return []
  return [
    {
      id: GATE_CALL,
      content: answer === 'approved' ? APPROVED_REPLY : DENIED_REPLY,
    },
  ]
}
/** Round 0 runs, and its model call also calls the tool that does not
 * exist. */
const callsUnknownTool = (plan: History) =>
  plan.unknownCall && effective(plan).rounds.length > 0
/** The run waits on client calls, and the client cancels them in the next
 * request (a run with an approval or an outputSchema does not). */
const cancelsClient = (plan: History) =>
  plan.cancelClientCalls &&
  plan.approval === null &&
  plan.ending.clientCalls.length > 0 &&
  !plan.ending.answered &&
  plan.ending.structured === null &&
  roundsBeforeStop(plan) === null &&
  !skipsAgentLoop(plan)

/** A later request sends the transcript the server stored: it answers an
 * approval, or cancels client calls, with resume entries. */
const sendsServerThread = (plan: History) =>
  plan.serverThread && (plan.approval?.via === 'resume' || cancelsClient(plan))

/** A request whose answer is only in the chat goes to a store first. */
const storesChat = (plan: History) =>
  plan.storedChat &&
  (plan.approval?.via === 'messages' ||
    (plan.oldRows && plan.approval?.via === 'resume'))

/** A denied gate has a stored reply row before chat() answers it. */
export const keepsDeniedRow = (plan: History) =>
  storesChat(plan) && plan.approval?.decision === 'denied'

/** The time a store gives the tool rows it keeps. */
export const STORED_AT = '2026-01-02T03:04:05.000Z'

/** The stray row of a store that keeps the chat which denies a gate with
 * nothing beside it, the case the stray rows judge. */
export const strayOf = (plan: History): History['strayRow'] =>
  storesChat(plan) &&
  plan.approval?.decision === 'denied' &&
  plan.approval.aside === 'none'
    ? plan.strayRow
    : 'none'

/** The store's reply row of the gate with the answer the client did not
 * give, marked as a reply. */
function otherAnswerRow(plan: History): ModelMessage {
  const approved = plan.approval?.decision !== 'approved'
  return {
    id: `stored-${GATE_CALL}`,
    role: 'tool',
    toolCallId: GATE_CALL,
    content: approved
      ? '{"approved":true,"pendingExecution":true,"message":"User approved this action"}'
      : '{"approved":false,"message":"User denied this action"}',
    metadata: {
      tanstack: approved
        ? { toolResultKind: 'approval' }
        : { toolResultOutcome: 'denied' },
    },
  }
}

/** The rows a store keeps: each tool row gets an id and a time. The rows
 * of an older store have no `metadata.tanstack` on tool rows (no reply
 * marks). */
function storedRows(
  rows: Array<ModelMessage>,
  old = false,
  stray: History['strayRow'] = 'none',
) {
  // A stray row of another role that carries the gate call's id, before the
  // gate's reply.
  const strayRow: ModelMessage = {
    role: 'assistant',
    content:
      stray === 'reply'
        ? '{"approved":true,"pendingExecution":true,"message":"User approved this action"}'
        : 'A stray row.',
    toolCallId: GATE_CALL,
  }
  return rows.flatMap((row): Array<ModelMessage> => {
    const before =
      stray !== 'none' && row.role === 'tool' && row.toolCallId === GATE_CALL
        ? [strayRow]
        : []
    if (row.role !== 'tool') return [...before, row]
    const { metadata, ...rest } = row
    const kept = old ? withoutTanstack(metadata) : metadata
    return [
      ...before,
      {
        ...rest,
        ...(kept !== undefined && { metadata: kept }),
        ...(row.id === undefined && {
          id: `stored-${row.toolCallId}`,
          createdAt: new Date(STORED_AT),
        }),
      },
    ]
  })
}

/** Metadata without `tanstack`, or nothing when that leaves it empty. */
function withoutTanstack(metadata: ModelMessage['metadata']) {
  if (metadata === undefined) return undefined
  const { tanstack: _marks, ...rest } = metadata
  return Object.keys(rest).length > 0 ? rest : undefined
}

/** A takeover replays the first model call of the first request. A run
 * that skips the agent loop has no `chatStream` call. Its native structured
 * call is that first call when the log ends on the saved STEP_STARTED. */
export const replaysFirstCall = (plan: History) =>
  plan.takeover !== null &&
  (!skipsAgentLoop(plan) ||
    (plan.ending.structured?.native === true &&
      (plan.cutAfterStep || plan.storedForeignStep)))

/** The saved-step cut is the first host's model-call step. It is not the
 * adapter's own step, and the adapter did send RUN_STARTED, so that step is
 * the next event the log holds. */
const cutsAfterSavedStep = (plan: History) =>
  plan.cutAfterStep &&
  plan.runStarted &&
  !plan.adapterSteps &&
  plan.harnessChild === 'none'

/** chat() skips the agent loop: an outputSchema run with no tools. A run
 * with an approval has tools. */
const skipsAgentLoop = (plan: History) =>
  plan.approval === null &&
  plan.ending.structured?.withoutTools === true &&
  plan.rounds.length === 0 &&
  plan.ending.clientCalls.length === 0

/** A first model call runs and passes a child run through. */
export const hasHarnessChild = (plan: History) =>
  plan.harnessChild !== 'none' &&
  !isUnsent(plan) &&
  !waitsOnClientGate(plan) &&
  // With no agent call, the child runs in the native structured call. A
  // structured answer that is not native streams no call.
  (!skipsAgentLoop(plan) || plan.ending.structured?.native === true)

/** The last agent call is the first one and passes the child through: the
 * child's chunks are that call's output. */
const isFirstCallChild = (plan: History) =>
  plan.rounds.length === 0 && hasHarnessChild(plan)

/** The loop strategy stops the run after its server rounds. */
const stopsLoop = (plan: History) =>
  plan.stopsAfterRounds && plan.rounds.length > 0 && plan.approval === null

/** Middleware ends the request that answers a server gate after the gate's
 * result (its resumed tool), so the plan's rounds and last agent call never
 * run. */
export const stopsAfterResume = (plan: History) =>
  plan.stopsAfterResume &&
  plan.approval?.tool === 'server' &&
  // A client call beside the gate that waits for a later request makes the
  // answering request wait, so it has no tool phase to stop.
  plan.approval.aside !== 'client later' &&
  !isUnsent(plan)

/** A late snapshot comes after a run that finishes, then the stream ends. */
export const joinsLate = (plan: History) =>
  plan.lateSnapshot && !lastCallFails(plan)

/** Where an onStreamEnd fires that no chunk read fires: a stream's close. */
export const STREAM_CLOSE = 'stream close'

/** The loop-stopped stream end of a request that middleware ends comes
 * twice. */
const replaysEnd = (plan: History) => plan.replaysEnd && stopsAfterResume(plan)

/** After a run that ends with an answer and waits on nothing, the user sends
 * another message and the model answers it blank. */
export const takesBlankTurn = (plan: History) =>
  plan.blankTurn &&
  !lastCallFails(plan) &&
  plan.ending.clientCalls.length === 0 &&
  plan.ending.structured === null &&
  plan.approval === null &&
  !hasHarnessChild(plan) &&
  !joinsLate(plan) &&
  !replaysEnd(plan)

/** The tool calls of the round run (a cut answer's calls never run). */
export const runsTools = (r: Round) => !r.cut

/**
 * How many server rounds run before the loop stops early, or null when the
 * last agent call runs too. `maxIterations(rounds)` stops after all rounds;
 * the default strategy stops at an answer cut at the output limit.
 */
function roundsBeforeStop(plan: History): number | null {
  if (stopsLoop(plan)) return plan.rounds.length
  const cut = plan.rounds.findIndex((r) => r.cut)
  return cut === -1 ? null : cut + 1
}

/**
 * The plan as chat() runs it: when the loop stops early, the later rounds
 * and the last agent call never happen. A structured output still follows.
 */
export function effective(plan: History): History {
  // An answer the client never sent, or a client gate that the client has not
  // run yet, runs nothing of the plan.
  if (isUnsent(plan) || waitsOnClientGate(plan))
    return {
      ...plan,
      rounds: [],
      ending: {
        ...noBlocks,
        clientCalls: [],
        answered: true,
        structured: null,
        fails: false,
      },
    }
  const stop = stopsAfterResume(plan) ? 0 : roundsBeforeStop(plan)
  if (stop === null) return plan
  return {
    ...plan,
    rounds: plan.rounds.slice(0, stop),
    ending: {
      ...noBlocks,
      clientCalls: [],
      answered: true,
      structured: plan.ending.structured,
      fails: false,
    },
  }
}

/** The last agent call runs and fails, so the run ends with RUN_ERROR. */
export const lastCallFails = (plan: History) =>
  plan.ending.fails &&
  !skipsAgentLoop(plan) &&
  !isUnsent(plan) &&
  !waitsOnClientGate(plan) &&
  !stopsAfterResume(plan)

/** The last agent call runs: the run has an agent loop that does not stop
 * early. */
const endingRuns = (plan: History) =>
  !skipsAgentLoop(plan) &&
  roundsBeforeStop(plan) === null &&
  !stopsAfterResume(plan)

/**
 * The last agent call sends thinking and no text, and a structured output
 * follows: the chat shows them as one message, and the transcript keeps one
 * row (decision, 2026-12-15).
 */
function joinsStructured(plan: History) {
  const end = plan.ending
  return (
    endingRuns(plan) &&
    end.structured !== null &&
    end.clientCalls.length === 0 &&
    `${end.text ?? ''}${end.after ?? ''}` === '' &&
    (end.thinking !== null || end.redacted !== null)
  )
}

/** A model call that names no message: a plain adapter's tool calls alone,
 * or a last answer with only thinking. */
function namesNoMessage(planned: History) {
  const plan = effective(planned)
  const end = plan.ending
  const plainCall =
    plan.plainIds &&
    plan.rounds.some((r) => r.text === null && r.after === null)
  const onlyThinking =
    endingRuns(planned) &&
    end.clientCalls.length === 0 &&
    end.text === null &&
    end.after === null &&
    (end.thinking !== null || end.redacted !== null)
  return plainCall || onlyThinking
}

const isJsonText = (value: Json) => {
  if (typeof value !== 'string') return false
  try {
    JSON.parse(value)
    return true
  } catch {
    return false
  }
}

// Reach is a predicate over the plan.
const STATES = [
  'json-text string from a server tool',
  'json-text string from a client tool',
  'throwing server tool',
  'turn with tool calls and no text',
  'thinking',
  'two server rounds',
  'client call waits at reload',
  'answer without client calls',
  'object output',
  'result metadata',
  'signed thinking',
  'redacted thinking',
  'text after tool calls',
  'blank answer',
  'blank user message',
  'object output with pendingExecution true',
  'multimodal user message',
  'content-part result from a server tool',
  'content-part answer from a client tool',
  'valid ui-resource emission',
  'repeated ui-resource key',
  'malformed ui-resource emission',
  'junk entries in stored uiResources',
  'stored uiResources not an array',
  'foreign ui-resource on the active message',
  'foreign ui-resource with no message',
  'owned ui-resource while another message is active',
  'structured-output ending',
  'native structured output with reasoning',
  'thinking-only turn before a structured output',
  'structured output after a server round',
  'outputSchema run that waits on a client call',
  'outputSchema run without tools',
  'answer with only thinking',
  'last model call fails',
  'adapter sends its own steps',
  'agent loop stops after the server rounds',
  'tool turn cut off at the output limit',
  'cut tool turn stops the loop',
  'adapter with no tool-call parent and one reasoning id',
  'harness child run in an adapter stream',
  'more than 1000 messages named after one id',
  'stored row of a call that names no message',
  'stored tool row with no assistant row',
  'stored assistant row with no parts',
  'stored rows without ids',
  'stored rows with one repeated id',
  'stored tool row with null content',
  'stored assistant row with empty thinking',
  'approved call runs in the next request',
  'denied approval',
  'cancelled approval',
  'user message with a sender name',
  'chat reloads after the user answers an approval, before sending it',
  'approval after a server round',
  'approval-gated client tool',
  'gate call next to an answered client call',
  'call to an unknown tool',
  'client cancels its tool calls',
  'stored segment rows',
  'gate call next to a server call',
  'approved client gate waits at reload',
  'stored reply to an approval',
  'stored reply to a denial',
  'harness child calls a client tool',
  'stored structured-output row with a block order',
  'request sends the transcript the server stored',
  'takeover replays the first model call',
  'takeover of an adapter that sends no RUN_STARTED',
  'the client sends the error of its call with the approval',
  'a store keeps the chat that answers the gate',
  'a user message with no parts',
  'middleware ends the run after the resumed tools',
  'harness child before its call output',
  'an older store keeps the chat that answers the gate',
  'the client answers a call beside the gate in a later request',
  'a stray row of another role carries the gate call id',
  'a late snapshot after the run, then the stream ends',
  'the stream end of a request that middleware ends comes twice',
  'the user sends another message and the model answers blank',
  'the client fails a call beside the gate with an output',
  'a user message with an empty text part beside another part',
  'the chat reopens from initialMessages, then the model answers blank',
  'the chat reopens through setMessages, then the model answers blank',
  'the chat reopens as an older page, then the model answers blank',
  'a foreign stream ends a message that it never started',
  'a harness adapter sends its child run finish twice',
] as const

/** The client fails its call beside the gate, with or without an output. */
const asideFails = (aside: Aside | undefined) =>
  aside?.startsWith('client fails') === true

const isObject = (value: Json): value is { [k: string]: Json } =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const MEDIA: ReadonlyArray<Json> = [
  TEXT_PART,
  IMAGE_URL,
  IMAGE_DATA,
  AUDIO_DATA,
  DOCUMENT_URL,
]

const isContentParts = (value: Json) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((part) => MEDIA.includes(part))

const emissionKey = (e: Emission) => `${e.toolName}\0${e.uri}`

function reachedStates(planned: History): Array<string> {
  const plan = effective(planned)
  const served = plan.rounds.filter(runsTools).flatMap((r) => r.calls)
  const emitted = served.map((c) => c.emits.filter((e) => e.broken === null))
  const stored = plan.rounds.length > 0 ? plan.junk?.stored : undefined
  const steps: Array<Blocks & { calls: Array<unknown> }> = [
    ...plan.rounds,
    { ...plan.ending, calls: plan.ending.clientCalls },
  ]
  const end = plan.ending
  const states: Array<string> = []
  if (end.clientCalls.length === 0) states.push(STATES[7])
  if (served.some((c) => !c.fails && isObject(c.value))) states.push(STATES[8])
  if (served.some((c) => c.meta !== null)) states.push(STATES[9])
  if (steps.some((s) => s.thinking !== null && s.signature !== null))
    states.push(STATES[10])
  if (steps.some((s) => s.redacted !== null)) states.push(STATES[11])
  if (steps.some((s) => s.after !== null && s.calls.length > 0))
    states.push(STATES[12])
  if (
    end.clientCalls.length === 0 &&
    end.thinking === null &&
    end.redacted === null &&
    `${end.text ?? ''}${end.after ?? ''}`.trim() === ''
  )
    states.push(STATES[13])
  if (typeof plan.user === 'string' && plan.user.trim() === '')
    states.push(STATES[14])
  if (typeof plan.user !== 'string') states.push(STATES[16])
  if (Array.isArray(plan.user) && plan.user.length === 0)
    states.push(STATES[71])
  if (
    Array.isArray(plan.user) &&
    plan.user.length > 1 &&
    plan.user.some((p) => p.type === 'text' && p.content === '')
  )
    states.push(STATES[81])
  if (stopsAfterResume(plan)) states.push(STATES[72])
  if (hasHarnessChild(planned) && plan.harnessFirst) states.push(STATES[73])
  if (storesChat(planned) && plan.oldRows && plan.approval?.via === 'resume')
    states.push(STATES[74])
  if (storesChat(planned) && strayOf(plan) !== 'none') states.push(STATES[76])
  if (joinsLate(plan)) states.push(STATES[77])
  if (replaysEnd(plan)) states.push(STATES[78])
  if (takesBlankTurn(plan)) states.push(STATES[79])
  if (takesBlankTurn(plan)) {
    if (plan.reopens === 'initialMessages') states.push(STATES[82])
    if (plan.reopens === 'setMessages') states.push(STATES[83])
    if (plan.reopens === 'prependMessages') states.push(STATES[84])
  }
  if (
    planned.approval?.aside === 'client later' &&
    planned.approval.via === 'messages'
  )
    states.push(STATES[75])
  if (served.some((c) => !c.fails && isContentParts(c.value)))
    states.push(STATES[17])
  if (end.answered && end.clientCalls.some((c) => isContentParts(c.value)))
    states.push(STATES[18])
  if (emitted.some((valid) => valid.length > 0)) states.push(STATES[19])
  if (
    emitted.some((valid) => new Set(valid.map(emissionKey)).size < valid.length)
  )
    states.push(STATES[20])
  if (served.some((c) => c.emits.some((e) => e.broken !== null)))
    states.push(STATES[21])
  if (Array.isArray(stored)) states.push(STATES[22])
  if (stored !== undefined && !Array.isArray(stored)) states.push(STATES[23])
  for (const { target, owner, active } of foreignTargets(plan.foreign)) {
    if (target === null) states.push(STATES[25])
    else if (owner === undefined) states.push(STATES[24])
    else if (owner !== active) states.push(STATES[26])
  }
  if (plan.foreign.some((step) => step.kind === 'stray'))
    states.push(STATES[85])
  if (
    served.some(
      (c) => !c.fails && isObject(c.value) && c.value.pendingExecution === true,
    )
  )
    states.push(STATES[15])
  if (served.some((c) => !c.fails && isJsonText(c.value)))
    states.push(STATES[0])
  if (
    plan.ending.answered &&
    plan.ending.clientCalls.some((c) => isJsonText(c.value))
  )
    states.push(STATES[1])
  if (served.some((c) => c.fails)) states.push(STATES[2])
  if (plan.rounds.some((r) => r.text === null)) states.push(STATES[3])
  if ([...plan.rounds, plan.ending].some((r) => r.thinking !== null))
    states.push(STATES[4])
  if (plan.rounds.length === 2) states.push(STATES[5])
  if (!plan.ending.answered && !cancelsClient(planned)) states.push(STATES[6])
  const ends = end.structured !== null && end.clientCalls.length === 0
  if (ends) states.push(STATES[27])
  if (ends && end.structured?.native && end.structured.reasoning !== null)
    states.push(STATES[28])
  if (joinsStructured(planned)) states.push(STATES[29])
  if (ends && plan.rounds.length > 0) states.push(STATES[30])
  if (end.structured !== null && end.clientCalls.length > 0)
    states.push(STATES[31])
  if (skipsAgentLoop(plan)) states.push(STATES[32])
  if (
    end.structured === null &&
    end.clientCalls.length === 0 &&
    end.text === null &&
    end.after === null &&
    (end.thinking !== null || end.redacted !== null)
  )
    states.push(STATES[33])
  if (lastCallFails(plan)) states.push(STATES[34])
  if (plan.adapterSteps) states.push(STATES[35])
  if (stopsLoop(planned)) states.push(STATES[36])
  if (plan.plainIds && plan.rounds.length > 0) states.push(STATES[39])
  if (hasHarnessChild(planned)) states.push(STATES[40])
  if (hasHarnessChild(planned) && plan.harnessChild === 'client call')
    states.push(STATES[64])
  if (hasHarnessChild(planned) && plan.harnessChild === 'repeated finish')
    states.push(STATES[86])
  if (plan.crowdedIds) states.push(STATES[41])
  if (namesNoMessage(planned)) states.push(STATES[42])
  // Odd stored shapes: a run that finishes stores a transcript to change.
  const odd = lastCallFails(planned) ? null : plan.odd
  const storesToolRows = plan.rounds.length > 0
  if (odd?.orphans && storesToolRows) states.push(STATES[43])
  if (odd?.emptyAssistant) states.push(STATES[44])
  if (odd?.ids === 'dropped') states.push(STATES[45])
  if (odd?.ids === 'repeated') states.push(STATES[46])
  if (odd?.nullToolContent && storesToolRows) states.push(STATES[47])
  if (odd?.emptyThinking && storesToolRows) states.push(STATES[48])
  if (plan.approval?.decision === 'approved') states.push(STATES[49])
  if (plan.approval?.decision === 'denied') states.push(STATES[50])
  if (plan.approval?.decision === 'cancelled') states.push(STATES[51])
  if (plan.userName !== null) states.push(STATES[52])
  if (isUnsent(planned)) states.push(STATES[53])
  if (planned.approval?.afterRound) states.push(STATES[54])
  if (planned.approval?.tool === 'client') states.push(STATES[55])
  if (planned.approval?.aside.startsWith('client')) states.push(STATES[56])
  if (asideFails(planned.approval?.aside) && !isUnsent(planned))
    states.push(STATES[69])
  if (
    planned.approval?.aside === 'client fails with output' &&
    !isUnsent(planned)
  )
    states.push(STATES[80])
  if (storesChat(planned)) states.push(STATES[70])
  if (planned.approval?.aside.startsWith('server')) states.push(STATES[60])
  if (waitsOnClientGate(planned)) states.push(STATES[61])
  if (callsUnknownTool(planned)) states.push(STATES[57])
  if (cancelsClient(planned)) states.push(STATES[58])
  if (odd?.ids === 'segments' && storesToolRows) states.push(STATES[59])
  if (odd?.blockOrder && ends) states.push(STATES[65])
  if (sendsServerThread(planned)) states.push(STATES[66])
  if (replaysFirstCall(planned)) states.push(STATES[67])
  if (replaysFirstCall(planned) && !planned.runStarted) states.push(STATES[68])
  if (plan.rounds.some((r) => r.cut)) states.push(STATES[37])
  if (roundsBeforeStop(planned) !== null && plan.rounds.at(-1)?.cut)
    states.push(STATES[38])
  for (const { content } of storedReplies(planned))
    states.push(content === APPROVED_REPLY ? STATES[62] : STATES[63])
  return [...new Set(states)]
}

const noBlocks: Blocks = {
  thinking: null,
  signature: null,
  redacted: null,
  text: null,
  after: null,
}

export const answered: Round = {
  ...noBlocks,
  text: 'call',
  calls: [{ fails: false, input: {}, value: '42', meta: null, emits: [] }],
  cut: false,
}

const serve = (emits: Array<Emission>, value: Json = 'ok'): ServerCall => ({
  fails: false,
  input: {},
  value,
  meta: null,
  emits,
})

const ok = (uri: string, toolName = 'w', extra = false): Emission => ({
  uri,
  toolName,
  extra,
  broken: null,
})

const bad = (broken: Broken): Emission => ({
  uri: 'ui://a',
  toolName: 'w',
  extra: false,
  broken,
})

const j = (kind: JunkKind, uri = 'ui://a') => ({ kind, uri })

const foreignUi = (
  toolCallId: string,
  uri: string,
  broken: Broken | null = null,
): ForeignStep => ({ kind: 'ui', toolCallId, uri, broken })

// An answer with no client calls: no MESSAGES_SNAPSHOT ends the run, so the
// live chat is built from events alone, with no help from the reload code.
const plainAnswer: Ending = {
  ...noBlocks,
  text: 'done',
  clientCalls: [],
  answered: true,
  structured: null,
  fails: false,
}

const fallbackJson: Structured = {
  value: { a: 1 },
  native: false,
  reasoning: null,
  withoutTools: false,
}

const constructedHistories = [
  {
    name: 'a server tool returns the string 42',
    enters: [STATES[0]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, ...g.rounds].slice(0, 2),
      // A run that finishes, so the reload laws and their calibrations judge it.
      ending: { ...g.ending, fails: false },
    }),
  },
  {
    name: 'the client answers with a JSON object string',
    enters: [STATES[1]],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: '{"a":1}' }],
        answered: true,
      },
    }),
  },
  {
    name: 'the client answers null',
    enters: [],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: null }],
        answered: true,
      },
    }),
  },
  {
    name: 'the chat reloads while a client call waits',
    enters: [STATES[6]],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: { q: 1 }, value: 'unused' }],
        answered: false,
      },
    }),
  },
  {
    name: 'a server tool throws',
    enters: [STATES[2]],
    build: (g: History): History => ({
      ...g,
      rounds: [
        {
          ...answered,
          calls: [
            { fails: true, input: {}, value: null, meta: null, emits: [] },
          ],
        },
        ...g.rounds,
      ].slice(0, 2),
    }),
  },
  {
    name: 'a model call has tool calls and no text',
    enters: [STATES[3]],
    build: (g: History): History => ({
      ...g,
      rounds: [{ ...answered, text: null }, ...g.rounds].slice(0, 2),
    }),
  },
  {
    name: 'the answer starts with thinking',
    enters: [STATES[4]],
    build: (g: History): History => ({
      ...g,
      ending: { ...g.ending, thinking: 'hmm', text: g.ending.text ?? 'ok' },
    }),
  },
  {
    name: 'two server rounds',
    enters: [STATES[5]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, { ...answered, text: 'again' }],
    }),
  },
  {
    name: 'tools set result metadata, then the model answers',
    enters: [STATES[2], STATES[7], STATES[8], STATES[9]],
    build: (g: History): History => ({
      ...g,
      rounds: [
        {
          ...answered,
          calls: [
            {
              fails: false,
              input: { q: [1] },
              value: { pendingExecution: false, a: 'x' },
              meta: { src: 'cache' },
              emits: [],
            },
            { fails: true, input: {}, value: null, meta: { n: 1 }, emits: [] },
          ],
        },
      ],
      ending: plainAnswer,
    }),
  },
  {
    name: 'signed and redacted thinking around text after tool calls',
    enters: [STATES[4], STATES[7], STATES[10], STATES[11], STATES[12]],
    build: (g: History): History => ({
      ...g,
      rounds: [
        {
          ...answered,
          thinking: 'plan',
          signature: 'sig',
          redacted: 'data',
          text: 'a',
          after: 'b',
        },
        { ...answered, thinking: 'more', text: null, after: 'c' },
      ],
      ending: { ...plainAnswer, thinking: 'hmm', signature: 's2' },
    }),
  },
  {
    name: 'the model answers a blank message with only blank text',
    enters: [STATES[7], STATES[13], STATES[14]],
    build: (g: History): History => ({
      ...g,
      user: ' ',
      ending: { ...plainAnswer, text: '\n' },
    }),
  },
  {
    name: 'a server tool returns an object with pendingExecution true',
    enters: [STATES[7], STATES[8], STATES[15]],
    build: (g: History): History => ({
      ...g,
      rounds: [
        {
          ...answered,
          calls: [
            {
              fails: false,
              input: {},
              value: { pendingExecution: true, approved: true },
              meta: null,
              emits: [],
            },
          ],
        },
      ],
      ending: plainAnswer,
    }),
  },
  {
    name: 'a multimodal user message, a content-part result and answer',
    enters: [STATES[16], STATES[17], STATES[18]],
    build: (g: History): History => ({
      ...g,
      user: [TEXT_PART, IMAGE_DATA, DOCUMENT_URL],
      rounds: [{ ...answered, calls: [serve([], [IMAGE_URL, TEXT_PART])] }],
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: [AUDIO_DATA] }],
        answered: true,
      },
    }),
  },
  {
    name: 'a multimodal user message while a client call waits',
    enters: [STATES[6], STATES[16]],
    build: (g: History): History => ({
      ...g,
      user: [IMAGE_URL, TEXT_PART],
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: 'unused' }],
        answered: false,
      },
    }),
  },
  {
    name: 'a user message of two text parts while a client call waits',
    enters: [STATES[6], STATES[16]],
    build: (g: History): History => ({
      ...g,
      user: [TEXT_PART, TEXT_PART],
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: 'unused' }],
        answered: false,
      },
    }),
  },
  {
    name: 'tools emit valid, repeated and malformed ui-resources',
    enters: [STATES[7], STATES[19], STATES[20], STATES[21]],
    build: (g: History): History => ({
      ...g,
      rounds: [
        {
          ...answered,
          calls: [
            serve([
              ok('ui://a'),
              ok('ui://a', 'w', true),
              ok('ui://b', 'w', true),
            ]),
            {
              ...serve([
                bad('no mimeType'),
                bad('number uri'),
                ok('ui://a', 'v'),
              ]),
              fails: true,
            },
          ],
        },
        {
          ...answered,
          calls: [
            serve([bad('no toolName'), bad('null resource'), ok('ui://b')]),
            serve([bad('array resource'), bad('other type'), ok('ui://b')]),
          ],
        },
      ],
      ending: plainAnswer,
    }),
  },
  {
    name: 'malformed ui-resources while a client call waits',
    enters: [STATES[6], STATES[19], STATES[20], STATES[21]],
    build: (g: History): History => ({
      ...g,
      rounds: [
        {
          ...answered,
          calls: [
            serve([ok('ui://a'), bad('no mimeType'), bad('other type')]),
            serve([
              bad('array resource'),
              ok('ui://a', 'v'),
              ok('ui://a', 'v'),
            ]),
          ],
        },
      ],
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: 'unused' }],
        answered: false,
      },
    }),
  },
  ...[
    [j('valid'), j('null'), j('string'), j('array'), j('no type'), j('valid')],
    [
      j('other type'),
      j('number toolCallId'),
      j('number toolName'),
      j('null resource'),
    ],
    [
      j('array resource'),
      j('number uri'),
      j('no mimeType'),
      j('valid', 'ui://b'),
      j('valid'),
    ],
  ].map((stored, n) => ({
    name: `stored uiResources hold junk entries ${n + 1}`,
    enters: [STATES[19], STATES[22]],
    build: (g: History): History => ({
      ...g,
      rounds: [{ ...answered, calls: [serve([ok('ui://a')])] }],
      junk: { stored },
    }),
  })),
  {
    name: 'stored uiResources is not an array',
    enters: [STATES[19], STATES[23]],
    build: (g: History): History => ({
      ...g,
      rounds: [{ ...answered, calls: [serve([ok('ui://a')])] }],
      junk: { stored: 'notarray' },
    }),
  },
  {
    name: 'a structured output follows a plain answer',
    enters: [STATES[7], STATES[27]],
    build: (g: History): History => ({
      ...g,
      ending: { ...plainAnswer, structured: fallbackJson },
    }),
  },
  {
    name: 'a native structured output with reasoning follows a server round',
    enters: [STATES[7], STATES[27], STATES[28], STATES[30]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: {
        ...plainAnswer,
        structured: {
          value: { a: [1] },
          native: true,
          reasoning: 'why',
          withoutTools: false,
        },
      },
    }),
  },
  {
    name: 'thinking with no text before a structured output',
    enters: [STATES[4], STATES[7], STATES[27], STATES[29]],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...plainAnswer,
        thinking: 'hmm',
        text: null,
        structured: fallbackJson,
      },
    }),
  },
  {
    name: 'redacted thinking with no text before a native structured output',
    enters: [STATES[7], STATES[11], STATES[27], STATES[29], STATES[30]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: {
        ...plainAnswer,
        redacted: 'data',
        text: null,
        structured: {
          value: {},
          native: true,
          reasoning: null,
          withoutTools: false,
        },
      },
    }),
  },
  {
    name: 'thinking in the model call after a server round, then a structured output',
    enters: [STATES[4], STATES[7], STATES[27], STATES[30]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: {
        ...plainAnswer,
        thinking: 'later',
        structured: fallbackJson,
      },
    }),
  },
  {
    name: 'thinking and text, then a native structured output with reasoning',
    enters: [STATES[4], STATES[7], STATES[27], STATES[28]],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...plainAnswer,
        thinking: 'plan',
        structured: {
          value: { b: 2 },
          native: true,
          reasoning: 'why',
          withoutTools: false,
        },
      },
    }),
  },
  {
    name: 'an outputSchema run without tools, with native reasoning',
    enters: [STATES[27], STATES[28], STATES[32]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: {
        ...plainAnswer,
        structured: {
          value: { c: 3 },
          native: true,
          reasoning: 'why',
          withoutTools: true,
        },
      },
    }),
  },
  ...[
    { ...noBlocks, thinking: 'hmm' },
    { ...noBlocks, redacted: 'data' },
    { ...noBlocks, redacted: 'data', thinking: 'hmm' },
  ].map((thinkingOnly, n) => ({
    name: `the answer is only thinking ${n + 1}`,
    enters: [STATES[7], STATES[33]],
    build: (g: History): History => ({
      ...g,
      ending: { ...plainAnswer, ...thinkingOnly },
    }),
  })),
  ...['partial', ' '].map((partial, n) => ({
    name: `the last model call fails after its text ${n + 1}`,
    enters: [STATES[34]],
    build: (g: History): History => ({
      ...g,
      ending: { ...plainAnswer, text: partial, fails: true },
    }),
  })),
  {
    name: 'the adapter sends its own steps',
    enters: [STATES[7], STATES[35]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: plainAnswer,
      adapterSteps: true,
    }),
  },
  {
    name: 'redacted thinking with no text before native reasoning',
    enters: [STATES[11], STATES[27], STATES[28], STATES[29]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: {
        ...plainAnswer,
        redacted: ' ',
        text: null,
        structured: { ...fallbackJson, native: true, reasoning: ' ' },
      },
    }),
  },
  {
    name: 'the adapter sends its own steps around a native structured output',
    enters: [STATES[27], STATES[35]],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...plainAnswer,
        structured: { ...fallbackJson, native: true },
      },
      adapterSteps: true,
    }),
  },
  {
    name: 'the loop stops after a server round',
    enters: [STATES[36]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: { ...plainAnswer, clientCalls: [{ input: {}, value: 'x' }] },
      stopsAfterRounds: true,
    }),
  },
  {
    name: 'the loop stops after a server round, then a structured output',
    enters: [STATES[27], STATES[30], STATES[36]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: { ...plainAnswer, structured: fallbackJson },
      stopsAfterRounds: true,
    }),
  },
  {
    name: 'a cut tool turn, then an answer',
    enters: [STATES[7], STATES[37]],
    build: (g: History): History => ({
      ...g,
      rounds: [{ ...answered, cut: true }],
      ending: plainAnswer,
      stopsAfterRounds: false,
    }),
  },
  {
    name: 'a cut tool turn stops the loop',
    enters: [STATES[36], STATES[37], STATES[38]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, { ...answered, cut: true }],
      stopsAfterRounds: true,
    }),
  },
  {
    // The streamed structured output sends the run's last RUN_FINISHED, so
    // the cut turn's RUN_FINISHED is dropped.
    name: 'a cut tool turn stops the loop, then a structured output',
    enters: [STATES[30], STATES[36], STATES[37], STATES[38]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, { ...answered, cut: true }],
      ending: { ...plainAnswer, structured: fallbackJson },
      stopsAfterRounds: true,
    }),
  },
  ...[
    { ...plainAnswer, thinking: 'hmm', text: null },
    { ...plainAnswer, redacted: 'data', text: null },
    { ...plainAnswer, thinking: 'hmm' },
  ].map((end, n) => ({
    name: `a plain adapter thinks in every call ${n + 1}`,
    enters: [STATES[4], STATES[7], STATES[39]],
    build: (g: History): History => ({
      ...g,
      rounds: [
        { ...answered, thinking: 'plan', text: null },
        { ...answered, redacted: 'data', thinking: 'more' },
      ],
      ending: end,
      plainIds: true,
    }),
  })),
  {
    name: 'a plain adapter repeats a redacted block in an unnamed turn',
    enters: [STATES[11], STATES[39]],
    build: (g: History): History => ({
      ...g,
      rounds: [{ ...answered, redacted: ' ', text: null }],
      ending: { ...plainAnswer, redacted: ' ', text: null },
      plainIds: true,
    }),
  },
  {
    // A tool-call-only answer named after its call, in a chat whose every
    // message already holds that name or a numbered one (1001 messages).
    name: 'more than 1000 messages are named after the first tool call',
    enters: [STATES[41], STATES[39]],
    build: (g: History): History => ({
      ...g,
      rounds: [{ ...answered, text: null }],
      ending: plainAnswer,
      plainIds: true,
      junk: null,
      foreign: [],
      harnessChild: 'none',
      crowdedIds: true,
    }),
  },
  {
    // A random find: the native outputSchema call is the only model call,
    // and the child runs inside it.
    name: 'a harness child runs in the native outputSchema call',
    enters: [STATES[40], STATES[27]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: {
        ...plainAnswer,
        structured: {
          value: { c: 3 },
          native: true,
          reasoning: null,
          withoutTools: true,
        },
      },
      harnessChild: 'thinking',
    }),
  },
  {
    name: 'a harness child thinks in a tool round',
    enters: [STATES[40]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: plainAnswer,
      harnessChild: 'thinking',
    }),
  },
  {
    name: 'a harness child is the only output of the answer',
    enters: [STATES[40]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: { ...plainAnswer, text: null },
      harnessChild: 'text',
    }),
  },
  {
    name: 'a harness adapter sends its child run finish twice',
    enters: [STATES[40], STATES[86]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: plainAnswer,
      harnessChild: 'repeated finish',
    }),
  },
  {
    // The answer's message holds the card and blank text.
    name: 'a harness child, then a blank answer',
    enters: [STATES[13], STATES[40]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: { ...plainAnswer, text: ' ' },
      harnessChild: 'text',
    }),
  },
  {
    // Neither call sends TEXT_MESSAGE_START or names a tool-call parent.
    name: 'a plain adapter sends a tool call alone, then only thinking',
    enters: [STATES[3], STATES[33], STATES[39], STATES[42]],
    build: (g: History): History => ({
      ...g,
      rounds: [{ ...answered, text: null }],
      ending: { ...plainAnswer, text: null, thinking: 'hmm' },
      plainIds: true,
      crowdedIds: false,
    }),
  },
  {
    name: 'a store loses the tool-call rows and the ids',
    enters: [STATES[43], STATES[44], STATES[45], STATES[47], STATES[48]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, { ...answered, thinking: 'more' }],
      ending: plainAnswer,
      odd: {
        orphans: true,
        emptyAssistant: true,
        ids: 'dropped',
        nullToolContent: true,
        emptyThinking: true,
        blockOrder: false,
      },
    }),
  },
  {
    name: 'a store names the later rows of a turn as its segments',
    enters: [STATES[59]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, { ...answered, text: 'again' }],
      ending: { ...plainAnswer, thinking: 'hmm' },
      odd: {
        orphans: false,
        emptyAssistant: false,
        ids: 'segments',
        nullToolContent: false,
        emptyThinking: false,
        blockOrder: false,
      },
    }),
  },
  {
    name: 'a store gives every row the same id',
    enters: [STATES[44], STATES[46], STATES[48]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, { ...answered, text: 'again' }],
      ending: { ...plainAnswer, thinking: 'hmm' },
      odd: {
        orphans: false,
        emptyAssistant: true,
        ids: 'repeated',
        nullToolContent: false,
        emptyThinking: true,
        blockOrder: false,
      },
    }),
  },
  ...(
    [
      [
        STATES[53],
        {
          decision: 'approved',
          value: 'x',
          via: 'unsent',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[53],
        {
          decision: 'denied',
          value: 'x',
          via: 'unsent',
          afterRound: true,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[54],
        {
          decision: 'approved',
          value: 7,
          via: 'messages',
          afterRound: true,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[54],
        {
          decision: 'cancelled',
          value: 7,
          via: 'resume',
          afterRound: true,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[49],
        {
          decision: 'approved',
          value: '42',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[49],
        {
          decision: 'approved',
          value: { pendingExecution: true },
          via: 'messages',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[50],
        {
          decision: 'denied',
          value: 'unused',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[51],
        {
          decision: 'cancelled',
          value: 'unused',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[50],
        {
          decision: 'denied',
          value: 'unused',
          via: 'messages',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[49],
        {
          decision: 'approved',
          value: [IMAGE_URL],
          via: 'messages',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[55],
        {
          decision: 'approved',
          value: 'run by the client',
          via: 'resume',
          afterRound: false,
          tool: 'client',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[55],
        {
          decision: 'approved',
          value: { done: true },
          via: 'messages',
          afterRound: true,
          tool: 'client',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[55],
        {
          decision: 'denied',
          value: 'unused',
          via: 'resume',
          afterRound: false,
          tool: 'client',
          aside: 'none',
          clientRuns: true,
        },
      ],
      [
        STATES[55],
        {
          decision: 'cancelled',
          value: 'unused',
          via: 'resume',
          afterRound: false,
          tool: 'client',
          aside: 'client before',
          clientRuns: true,
        },
      ],
      [
        STATES[56],
        {
          decision: 'approved',
          value: 'ok',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'client after',
          clientRuns: true,
        },
      ],
      [
        STATES[56],
        {
          decision: 'approved',
          value: 'ok',
          via: 'messages',
          afterRound: true,
          tool: 'server',
          aside: 'client before',
          clientRuns: true,
        },
      ],
      [
        STATES[56],
        {
          decision: 'denied',
          value: 'ok',
          via: 'unsent',
          afterRound: false,
          tool: 'client',
          aside: 'client after',
          clientRuns: true,
        },
      ],
      [
        // The client's error comes before the gate's result, which the run
        // makes, and its row keeps the error object.
        STATES[69],
        {
          decision: 'approved',
          value: 'ran',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'client fails after',
          clientRuns: true,
        },
      ],
      [
        // The client fails its call and passes an output too: the row keeps
        // the error object, not the output string.
        STATES[80],
        {
          decision: 'approved',
          value: 'ran',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'client fails with output',
          clientRuns: true,
        },
      ],
      ...(
        [
          ['approved', 'resume', 'server before'],
          ['denied', 'messages', 'server before'],
          ['cancelled', 'resume', 'server after'],
        ] as const
      ).map(([decision, via, aside]): [string, Approval] => [
        STATES[60],
        {
          decision,
          value: 'ran',
          via,
          afterRound: false,
          tool: 'server',
          aside,
          clientRuns: true,
        },
      ]),
      [
        STATES[61],
        {
          decision: 'approved',
          value: 'later',
          via: 'resume',
          afterRound: false,
          tool: 'client',
          aside: 'none',
          clientRuns: false,
        },
      ],
      [
        STATES[61],
        {
          decision: 'approved',
          value: 'later',
          via: 'messages',
          afterRound: false,
          tool: 'client',
          aside: 'server before',
          clientRuns: false,
        },
      ],
    ] satisfies Array<[string, Approval]>
  ).map(([state, approval], n) => ({
    name: `the user answers an approval ${n + 1}`,
    enters: [
      state,
      ...storedReplies({ approval }).map(({ content }) =>
        content === APPROVED_REPLY ? STATES[62] : STATES[63],
      ),
    ],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: { ...g.ending, fails: false },
      approval,
    }),
  })),
  // The run reads the reply rows the store keeps as the user's answers
  // (decision, 2026-12-21).
  ...(
    [
      ['denied', 'server', 'none'],
      ['denied', 'client', 'none'],
      ['approved', 'server', 'client before'],
    ] as const
  ).map(([decision, tool, aside], n) => ({
    name: `a store keeps the chat that answers the gate ${n + 1}`,
    enters: [STATES[70]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: { ...g.ending, fails: false },
      approval: {
        decision,
        value: 'ran',
        via: 'messages',
        afterRound: false,
        tool,
        aside,
        clientRuns: true,
      },
      storedChat: true,
      // A stray row has histories of its own: here the reply row is the
      // store's only row of the gate.
      strayRow: 'none',
    }),
  })),
  {
    name: 'the user names itself, and the client answers',
    enters: [STATES[52]],
    build: (g: History): History => ({
      ...g,
      userName: 'Dana',
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: 'ok' }],
        answered: true,
      },
    }),
  },
  {
    name: 'the model calls a tool that does not exist',
    enters: [STATES[57]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered, ...g.rounds].slice(0, 2),
      ending: { ...g.ending, fails: false },
      unknownCall: true,
    }),
  },
  ...[[], [answered]].map((rounds, n) => ({
    name: `the client cancels its calls ${n + 1}`,
    enters: [STATES[58]],
    build: (g: History): History => ({
      ...g,
      rounds,
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [
          { input: { q: 0 }, value: 'unused' },
          { input: { q: 1 }, value: 'unused' },
        ].slice(0, n + 1),
        answered: false,
        structured: null,
      },
      cancelClientCalls: true,
    }),
  })),
  {
    name: 'an outputSchema run waits on a client call',
    enters: [STATES[6], STATES[31]],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: {}, value: 'unused' }],
        answered: false,
        structured: fallbackJson,
      },
    }),
  },
  {
    name: 'a foreign stream sends ui-resources for unmapped tool calls',
    enters: [STATES[24], STATES[25], STATES[26], STATES[85]],
    build: (g: History): History => ({
      ...g,
      foreign: [
        foreignUi('f1', 'ui://a'),
        { kind: 'message', call: true, late: true, thinks: true },
        { kind: 'stray', removed: false },
        { kind: 'stray', removed: true },
        foreignUi('f1', 'ui://a'),
        { kind: 'message', call: false, late: false, thinks: false },
        foreignUi('c0', 'ui://b'),
        foreignUi('f2', 'ui://b'),
      ],
    }),
  },
  {
    // The output part, not the block order, is the row's source of truth.
    name: 'a store keeps a block order on a structured-output row',
    enters: [STATES[27], STATES[65]],
    build: (g: History): History => ({
      ...g,
      ending: {
        ...plainAnswer,
        structured: {
          value: { d: 4 },
          native: true,
          reasoning: 'why',
          withoutTools: false,
        },
      },
      odd: {
        orphans: false,
        emptyAssistant: false,
        ids: 'kept',
        nullToolContent: false,
        emptyThinking: false,
        blockOrder: true,
      },
    }),
  },
  {
    // The call lives on the child's card, so the answer must find it there.
    name: 'a harness child calls a client tool in a tool round',
    enters: [STATES[40], STATES[64]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: plainAnswer,
      harnessChild: 'client call',
    }),
  },
  // The stored thread holds what chat() wrote, the client chat what the
  // client saw: each must resume the run the same way.
  ...(
    [
      [
        STATES[49],
        {
          decision: 'approved',
          value: 7,
          via: 'resume',
          afterRound: true,
          tool: 'server',
          aside: 'server after',
          clientRuns: true,
        },
      ],
      [
        STATES[55],
        {
          decision: 'approved',
          value: { done: true },
          via: 'resume',
          afterRound: false,
          tool: 'client',
          aside: 'client before',
          clientRuns: true,
        },
      ],
      [
        STATES[50],
        {
          decision: 'denied',
          value: 'unused',
          via: 'resume',
          afterRound: true,
          tool: 'server',
          aside: 'client after',
          clientRuns: true,
        },
      ],
      [
        // The stored thread has no row for the failed client call: the run
        // writes it from the resume, before the gate's result.
        STATES[69],
        {
          decision: 'approved',
          value: 'ran',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'client fails after',
          clientRuns: true,
        },
      ],
    ] satisfies Array<[string, Approval]>
  ).map(([state, approval], n) => ({
    name: `the user answers an approval in a server thread ${n + 1}`,
    enters: [state, STATES[66]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: { ...g.ending, fails: false },
      approval,
      serverThread: true,
    }),
  })),
  // A takeover replays the start of the first call: before its first output,
  // inside its text, thinking or tool call, or all of it, with a second call
  // after the tools; or only its RUN_STARTED, with a second call after the
  // tools.
  ...(
    [
      [2, [], plainAnswer],
      [1, [], { ...plainAnswer, thinking: 'hmm' }],
      [3, [{ ...answered, text: null }], plainAnswer],
      [12, [answered], { ...plainAnswer, thinking: 'later' }],
      [1, [answered], plainAnswer],
    ] satisfies Array<[number, Array<Round>, Ending]>
  ).map(([takeover, rounds, end], n) => ({
    name: `a takeover replays the first call ${n + 1}`,
    enters: [STATES[67]],
    build: (g: History): History => ({
      ...g,
      rounds,
      ending: end,
      takeover,
      runStarted: true,
    }),
  })),
  // The first host saved STEP_STARTED and died before the chunk that opened
  // it. The log still has that step once.
  {
    name: 'a takeover stops after the saved STEP_STARTED',
    enters: [STATES[67]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: plainAnswer,
      takeover: 1,
      runStarted: true,
      cutAfterStep: true,
      harnessChild: 'none',
      harnessFirst: false,
      adapterSteps: false,
      stopsAfterRounds: false,
    }),
  },
  // The same cut, when the only model call is the native structured stream.
  {
    name: 'a takeover stops after the saved STEP_STARTED of a structured call',
    enters: [STATES[27], STATES[32], STATES[67]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: {
        ...plainAnswer,
        structured: { ...fallbackJson, native: true, withoutTools: true },
      },
      takeover: 1,
      runStarted: true,
      cutAfterStep: true,
      harnessChild: 'none',
      harnessFirst: false,
      adapterSteps: false,
      stopsAfterRounds: false,
    }),
  },
  // The second host replays a stored model-call STEP_FINISHED. chat() drops
  // it, and the live chunk still opens the model-call step.
  {
    name: 'a takeover replays a stored model-call STEP_FINISHED',
    enters: [STATES[27], STATES[32], STATES[67]],
    build: (g: History): History => ({
      ...g,
      rounds: [],
      ending: {
        ...plainAnswer,
        structured: { ...fallbackJson, native: true, withoutTools: true },
      },
      takeover: 1,
      runStarted: true,
      cutAfterStep: false,
      storedForeignStep: true,
      harnessChild: 'none',
      harnessFirst: false,
      adapterSteps: false,
      stopsAfterRounds: false,
    }),
  },
  // The adapter sends no RUN_STARTED: the log's RUN_STARTED is the one the
  // first host's chat() made, before the first stored chunk.
  ...(
    [
      [1, []],
      [2, [answered]],
    ] satisfies Array<[number, Array<Round>]>
  ).map(([takeover, rounds], n) => ({
    name: `a takeover of an adapter that sends no RUN_STARTED ${n + 1}`,
    enters: [STATES[67], STATES[68]],
    build: (g: History): History => ({
      ...g,
      rounds,
      ending: plainAnswer,
      takeover,
      runStarted: false,
    }),
  })),
  {
    name: 'the client cancels its calls in a server thread',
    enters: [STATES[58], STATES[66]],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: {
        ...g.ending,
        fails: false,
        clientCalls: [{ input: { q: 0 }, value: 'unused' }],
        answered: false,
        structured: null,
      },
      cancelClientCalls: true,
      serverThread: true,
    }),
  },
]

/** The histories built to stop the loop early keep their rounds. */
const STOPS_EARLY: ReadonlySet<string> = new Set([
  'the loop stops after a server round',
  'the loop stops after a server round, then a structured output',
  'a cut tool turn, then an answer',
  'a cut tool turn stops the loop',
  'a cut tool turn stops the loop, then a structured output',
])

// Every other constructed history reaches its states through the last agent
// call, so its rounds run in full: none is cut, and the loop does not stop.
// Only the histories built to fail end with a failed call, so the reload laws
// and their calibrations judge the rest.
// Only the histories built with an approval, an unknown tool or a cancel
// have one, so each other history reaches its states in one request. Only
// the crowded history holds 1001 messages: each law reads every message of a
// chat, so a crowded base would make any history slow.
const withApproval = (c: { name: string }, built: History): History => ({
  ...built,
  crowdedIds: c.name.startsWith('more than 1000 messages')
    ? built.crowdedIds
    : false,
  approval:
    c.name.startsWith('the user answers an approval') ||
    c.name.startsWith('a store keeps the chat')
      ? built.approval
      : null,
  unknownCall: c.name.startsWith('the model calls a tool that does not exist')
    ? built.unknownCall
    : false,
  cancelClientCalls: c.name.startsWith('the client cancels its calls')
    ? built.cancelClientCalls
    : false,
  // A takeover runs the first request twice.
  takeover: c.name.startsWith('a takeover') ? built.takeover : null,
  cutAfterStep: c.name.startsWith(
    'a takeover stops after the saved STEP_STARTED',
  ),
  storedForeignStep: c.name.startsWith(
    'a takeover replays a stored model-call STEP_FINISHED',
  ),
  runStarted: c.name.startsWith('a takeover') ? built.runStarted : true,
  storedChat: c.name.startsWith('a store keeps the chat')
    ? built.storedChat
    : false,
})

export const constructed = constructedHistories.map((c) =>
  STOPS_EARLY.has(c.name)
    ? { ...c, build: (g: History): History => withApproval(c, c.build(g)) }
    : {
        ...c,
        build: (g: History): History => {
          const built = withApproval(c, c.build(g))
          const isBuiltToFail = c.name.startsWith('the last model call fails')
          const fails = built.ending.fails && isBuiltToFail
          return {
            ...built,
            stopsAfterRounds: false,
            rounds: built.rounds.map((r) => ({ ...r, cut: false })),
            ending: { ...built.ending, fails },
          }
        },
      },
)

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/** The value a tool passes to `emitCustomEvent('ui-resource', value)`. */
function emittedValue(e: Emission): Record<string, unknown> {
  const value = {
    resource: { uri: e.uri, mimeType: 'text/html', text: 'x' },
    toolName: e.toolName,
    ...(e.extra && { serverId: 'srv', meta: { h: 1 } }),
  }
  switch (e.broken) {
    case null:
      return value
    case 'no mimeType':
      return { ...value, resource: { uri: e.uri } }
    case 'number uri':
      return { ...value, resource: { uri: 1, mimeType: 'text/html' } }
    case 'no toolName': {
      const { toolName: _dropped, ...rest } = value
      return rest
    }
    case 'null resource':
      return { ...value, resource: null }
    case 'array resource':
      return { ...value, resource: [] }
    case 'other type':
      return { ...value, type: 'other' }
  }
}

export const JUNK_CALL = 'junk'

/** A stored `uiResources` entry. Only `valid` has the UIResourcePart shape. */
function storedEntry({ kind, uri }: { kind: JunkKind; uri: string }): unknown {
  const entry = {
    type: 'ui-resource',
    resource: { uri, mimeType: 'text/html' },
    toolCallId: JUNK_CALL,
    toolName: 'w',
  }
  switch (kind) {
    case 'valid':
      return entry
    case 'null':
      return null
    case 'string':
      return uri
    case 'array':
      return [entry]
    case 'no type': {
      const { type: _dropped, ...rest } = entry
      return rest
    }
    case 'other type':
      return { ...entry, type: 'other' }
    case 'number toolCallId':
      return { ...entry, toolCallId: 1 }
    case 'number toolName':
      return { ...entry, toolName: 1 }
    case 'null resource':
      return { ...entry, resource: null }
    case 'array resource':
      return { ...entry, resource: [] }
    case 'number uri':
      return { ...entry, resource: { uri: 1, mimeType: 'text/html' } }
    case 'no mimeType':
      return { ...entry, resource: { uri } }
  }
}

const firstPerKey = <T>(items: Array<T>, key: (item: T) => string) => {
  const seen = new Set<string>()
  return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)))
}

export interface Expected {
  /** Tool call id → the value its tool returned. Throwing tools are absent. */
  outputs: Array<{ id: string; value: Json }>
  /** Tool call id → its ui-resource parts, in emission order. */
  ui: { [id: string]: Array<unknown> }
  /** The reload of the transcript with junk in the stored `uiResources`:
   * the valid entries it adds, and whether the row keeps its own resources. */
  junk: { added: Array<unknown>; keepsStored: boolean } | null
  /** The foreign stream: message id → its ui-resource parts, and how many
   * events found no message. */
  foreign: {
    parts: { [id: string]: Array<unknown> }
    dropped: number
    /** Message id → the model and response id of the call that made it, and
     * the message's whole text. */
    calls: {
      [id: string]: { model: string; responseId: string; text: string }
    }
  }
  /** The finish reason of each model call that sends output, in order. */
  steps: Array<string>
  /** The errors the run reports: one when its last model call fails. */
  runErrors: Array<string>
  /** The model call of the structured output (counted from 1), or null when
   * none runs, and whether the last agent call's row holds it. */
  structured: { call: number; joined: boolean } | null
  /** Tool call id → the exact reply text its stored row holds, for each
   * answered call that has not run. */
  replies: Array<{ id: string; content: string }>
}

/** The model call of `blocks` sends at least one event. */
const sendsOutput = (end: Ending) =>
  end.thinking !== null ||
  end.redacted !== null ||
  end.text !== null ||
  end.after !== null ||
  end.clientCalls.length > 0

export function model(planned: History): Expected {
  const plan = effective(planned)
  const { stored } = plan.junk ?? {}
  return {
    // Tool output keeps its value and type: the expected output of each call
    // is the value the plan has the tool return.
    outputs: [
      // The round before the gate returns 'ok'; an approved gate runs when
      // the next request resumes the run.
      ...(planned.approval?.afterRound ? [{ id: PRE_CALL, value: 'ok' }] : []),
      ...(planned.approval?.decision === 'approved' &&
      !isUnsent(planned) &&
      !waitsOnClientGate(planned)
        ? [{ id: GATE_CALL, value: planned.approval.value }]
        : []),
      // The client answers the client call beside the gate with the
      // approval; a server call beside it runs once the approval is answered.
      // A call that fails has no value.
      ...(planned.approval?.aside === 'client before' ||
      planned.approval?.aside === 'client after'
        ? [{ id: ASIDE_CALL, value: ASIDE_VALUE }]
        : []),
      ...(planned.approval?.aside.startsWith('server') && !isUnsent(planned)
        ? [{ id: SERVER_ASIDE, value: 'ok' }]
        : []),
      ...plan.rounds.flatMap((r, ri) =>
        r.calls.flatMap((c, i) =>
          c.fails || !runsTools(r)
            ? []
            : [{ id: serverCallId(ri, i), value: c.value }],
        ),
      ),
      // A waiting client call has no output yet.
      ...(plan.ending.answered ? plan.ending.clientCalls : []).map((c, i) => ({
        id: clientCallId(i),
        value: c.value,
      })),
    ],
    // A ui-resource part is the emitted value with its type and tool call id
    // (docs/mcp/apps.md), once per key (tool call id, tool name, uri). A
    // value without the UIResourcePart shape gives no part.
    ui: Object.fromEntries(
      plan.rounds.flatMap((r, ri) =>
        (runsTools(r) ? r.calls : []).flatMap((c, i) => {
          const id = serverCallId(ri, i)
          const valid = c.emits.filter((e) => e.broken === null)
          const parts = firstPerKey(valid, emissionKey).map((e) => ({
            type: 'ui-resource',
            toolCallId: id,
            ...emittedValue(e),
          }))
          return parts.length > 0 ? [[id, parts] as const] : []
        }),
      ),
    ),
    // Stored junk adds its valid entries, once per key, in stored order. A
    // stored value that is not an array replaces the row's resources.
    junk:
      stored === undefined || plan.rounds.length === 0
        ? null
        : Array.isArray(stored)
          ? {
              keepsStored: true,
              added: firstPerKey(
                stored.filter((e) => e.kind === 'valid'),
                (e) => e.uri,
              ).map(storedEntry),
            }
          : { keepsStored: false, added: [] },
    foreign: foreignModel(plan.foreign),
    // Each model call that sends output is one step with the call's finish
    // reason: every server round asks for tools, the last agent call asks
    // for client tools or stops, and the structured call stops.
    // A failed call ends the run without a finish reason.
    // The live stream is the last request's: after a cancel, one more call
    // answers.
    steps: cancelsClient(planned)
      ? ['stop']
      : [
          // The live stream of an unsent answer is the first request's.
          ...(isUnsent(planned)
            ? Array.from({ length: gateCalls(planned) }, () => 'tool_calls')
            : []),
          ...plan.rounds.map((r) => (r.cut ? 'length' : 'tool_calls')),
          ...(skipsAgentLoop(plan) ||
          !(sendsOutput(plan.ending) || isFirstCallChild(plan)) ||
          lastCallFails(plan)
            ? []
            : [plan.ending.clientCalls.length > 0 ? 'tool_calls' : 'stop']),
          ...(plan.ending.structured &&
          plan.ending.clientCalls.length === 0 &&
          !lastCallFails(plan)
            ? ['stop']
            : []),
        ],
    runErrors: lastCallFails(plan) ? ['model failed'] : [],
    // The structured call follows every agent call that runs.
    structured:
      plan.ending.structured && plan.ending.clientCalls.length === 0
        ? {
            call:
              gateCalls(planned) +
              plan.rounds.length +
              (endingRuns(planned) ? 1 : 0) +
              1,
            joined: joinsStructured(planned),
          }
        : null,
    // The approval flow's reply, as it writes it, for an answer whose call
    // has not run.
    replies: storedReplies(planned),
  }
}

/**
 * Each well-formed ui-resource event of a foreign stream, with the message
 * that owns its tool call, the active assistant message (the newest one),
 * and its target: the owner, else the active message, else none.
 */
function foreignTargets(steps: Array<ForeignStep>) {
  const owners = new Map<string, string>()
  let active: string | null = null
  let messages = 0
  const targets = []
  for (const step of steps) {
    if (step.kind === 'message') {
      active = `a${messages}`
      if (step.call) owners.set(`c${messages}`, active)
      messages++
    } else if (step.kind === 'ui' && step.broken === null) {
      const owner = owners.get(step.toolCallId)
      targets.push({ step, owner, active, target: owner ?? active })
    }
  }
  return targets
}

// A resource attaches to its target once per key (tool call id, tool name,
// uri); an event with no target is dropped with a warning.
const FOREIGN_RESPONSE = 'foreign-response'
/** The id of a message that the foreign stream ends but never started. */
const STRAY = 'stray'
const REMOVE_STRAY = 'remove the stray message'

function foreignModel(steps: Array<ForeignStep>): Expected['foreign'] {
  const parts: { [id: string]: Array<unknown> } = {}
  const keys = new Set<string>()
  let dropped = 0
  for (const { step, target } of foreignTargets(steps)) {
    if (target === null) {
      dropped++
      continue
    }
    // Every foreign event has tool name 'w', so the uri completes the key.
    const key = `${target}\0${step.toolCallId}\0${step.uri}`
    if (keys.has(key)) continue
    keys.add(key)
    ;(parts[target] ??= []).push({
      type: 'ui-resource',
      toolCallId: step.toolCallId,
      ...emittedValue({
        uri: step.uri,
        toolName: 'w',
        extra: false,
        broken: null,
      }),
    })
  }
  // A stray end of a message the stream never started warns once; the end
  // of a message the app removed is silent. Neither changes the chat.
  // Both kinds use one id, so an end after a removed stray is silent too.
  let strayStarted = false
  for (const step of steps) {
    if (step.kind !== 'stray') continue
    if (step.removed) strayStarted = true
    else if (!strayStarted) dropped++
  }
  // RUN_FINISHED puts the call's model and response id on each message the
  // call made. A step that chat() did not make (a graph node) neither ends a
  // message nor drops the call's metadata: each message keeps its whole
  // text, 'hi' once more for each node step inside it.
  // Each message keeps the metadata of its own events: the `ended` of its
  // TEXT_MESSAGE_END, and the `thought` of the reasoning that joined it.
  const texts: Array<string> = []
  const thought: Array<string | undefined> = []
  for (const step of steps) {
    if (step.kind === 'message') {
      const n = texts.length
      texts.push('hi')
      // The reasoning joins the open message; a later reasoning wins.
      if (step.thinks) thought[Math.max(n - 1, 0)] = `a${n}`
    } else if (step.kind === 'node' && step.inside && texts.length > 0)
      texts[texts.length - 1] += 'hi'
  }
  const calls = Object.fromEntries(
    texts.map((text, n) => [
      `a${n}`,
      {
        model: 'foreign',
        responseId: FOREIGN_RESPONSE,
        text,
        ended: `a${n}`,
        thought: thought[n],
      },
    ]),
  )
  return { parts, dropped, calls }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function responses(plan: History): Array<FakeResponse> {
  const step = (
    r: { thinking: string | null; text: string | null; cut?: boolean },
    toolCalls: FakeResponse['toolCalls'],
  ): FakeResponse => ({
    ...(r.thinking !== null && { thinking: r.thinking }),
    ...(r.text !== null && { text: r.text }),
    ...(toolCalls && toolCalls.length > 0 && { toolCalls }),
    ...(r.cut && { finishReason: 'length' as const }),
  })
  // With no agent loop, or when the loop stops early, the later calls never
  // happen. The fallback structured output reads the next queued answer.
  const run = effective(plan)
  const loop =
    skipsAgentLoop(plan) ||
    roundsBeforeStop(plan) !== null ||
    stopsAfterResume(plan)
      ? []
      : [plan.ending]
  return [
    // The first request: a server round when planned, then the gate call.
    ...(plan.approval?.afterRound
      ? [{ toolCalls: [{ id: PRE_CALL, name: 'echo', input: {} }] }]
      : []),
    ...(plan.approval ? [{ toolCalls: gateTurn(plan.approval) }] : []),
    ...run.rounds.map((r, ri) =>
      step(r, [
        ...r.calls.map((c, i) => ({
          id: serverCallId(ri, i),
          name: c.fails ? 'fail' : 'echo',
          input: c.input,
        })),
        ...(ri === 0 && callsUnknownTool(plan)
          ? [{ id: UNKNOWN_CALL, name: 'nowhere', input: {} }]
          : []),
      ]),
    ),
    ...loop.map((end) =>
      step(
        end,
        end.clientCalls.map((c, i) => ({
          id: clientCallId(i),
          name: 'ask',
          input: c.input,
        })),
      ),
    ),
    // chat() falls back to `adapter.structuredOutput`, which reads the queue.
    ...(plan.ending.structured && !plan.ending.structured.native
      ? [{ text: JSON.stringify(plan.ending.structured.value) }]
      : []),
    // After the client cancels its calls, the model answers once more.
    ...(cancelsClient(plan) ? [{ text: 'stopped' }] : []),
  ]
}

const CHILD = { subagentRunId: 'sa-1' }

export const CHILD_TEXT = 'Child says hi.'

export const CHILD_THINKING = 'Child thinks.'

/** The child's stop reason. No parent run in these histories stops so. */
export const CHILD_STOP = 'aborted'

/** The child's call of the client tool, and the client's answer to it. */
export const CHILD_CALL = 'sa-call'

export const CHILD_ANSWER = 'The client answers the child.'

/** A child run as a harness adapter passes it through its own stream. */
function childRun(kind: History['harnessChild'], threadId: string | undefined) {
  const thinks = kind === 'thinking'
  const asks = kind === 'client call'
  const at = { model: 'child-model', timestamp: 0, ...CHILD }
  const run = { runId: 'sa-run', threadId: threadId ?? 'thread' }
  // The child's own call data, which the parent's message must not take.
  const childCall = {
    metadata: { tanstack: { stopReason: CHILD_STOP as typeof CHILD_STOP } },
  }
  const thinking: Array<StreamChunk> = [
    { ...at, type: EventType.REASONING_START, messageId: 'sa-thinking' },
    {
      ...at,
      type: EventType.REASONING_MESSAGE_START,
      messageId: 'sa-thinking',
      role: 'reasoning',
    },
    {
      ...at,
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId: 'sa-thinking',
      delta: CHILD_THINKING,
    },
    { ...at, type: EventType.REASONING_MESSAGE_END, messageId: 'sa-thinking' },
    { ...at, type: EventType.REASONING_END, messageId: 'sa-thinking' },
  ]
  // A call of the client tool, after the child's text.
  const clientCall: Array<StreamChunk> = [
    {
      ...at,
      type: EventType.TOOL_CALL_START,
      toolCallId: CHILD_CALL,
      toolCallName: 'ask',
      parentMessageId: 'sa-msg',
    },
    {
      ...at,
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: CHILD_CALL,
      delta: '{}',
    },
    { ...at, type: EventType.TOOL_CALL_END, toolCallId: CHILD_CALL },
  ]
  const finishReason = asks ? 'tool_calls' : 'stop'
  const finished: StreamChunk = { ...at, type: EventType.SUBAGENT_FINISHED }
  const events: Array<StreamChunk> = [
    {
      ...at,
      type: EventType.SUBAGENT_STARTED,
      name: 'helper',
      description: 'Helps',
    },
    { ...at, ...run, type: EventType.RUN_STARTED },
    // The child's own model call is its own step. Only chat() sends steps,
    // so the child's step is a chat() model call's, named as chat() names it.
    { ...at, type: EventType.STEP_STARTED, stepName: 'model-call-1' },
    ...(thinks ? thinking : []),
    {
      ...at,
      ...childCall,
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'sa-msg',
      role: 'assistant',
    },
    {
      ...at,
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'sa-msg',
      delta: CHILD_TEXT,
    },
    { ...at, type: EventType.TEXT_MESSAGE_END, messageId: 'sa-msg' },
    ...(asks ? clientCall : []),
    {
      ...at,
      type: EventType.STEP_FINISHED,
      stepName: 'model-call-1',
      metadata: { tanstack: { finishReason } },
    },
    { ...at, ...run, type: EventType.RUN_FINISHED, finishReason },
    finished,
    // A resend (after a reconnect) of the finish changes nothing.
    ...(kind === 'repeated finish' ? [finished] : []),
  ]
  return events
}

/**
 * The adapter as real providers send it: each model call has its own message
 * ids (fakeText derives them from the run id, which every call of one run
 * shares), and tool calls name that call's text message. It adds the blocks
 * fakeText cannot send, as the Anthropic adapter sends them: a redacted
 * thinking block first (its own reasoning message, whose id prefix marks the
 * data as redacted), the thinking signature before its reasoning message
 * ends, and text after the tool calls in the same text message. A native
 * structured output streams as the OpenAI adapter streams it: reasoning, the
 * JSON as text, `structured-output.complete`, then `RUN_FINISHED`. Each
 * model call has its own response id.
 */
/** The clock moves one second at the start of each model call, so each
 * message chat() stores has a time of its own, and half a second when a
 * streamed call ends, so a time read after the call is not its start. */
const tick = () => vi.setSystemTime(Date.now() + 1000)

const tock = () => vi.setSystemTime(Date.now() + 500)

function asRealAdapter(
  fake: ReturnType<typeof fakeText>,
  steps: ReadonlyArray<Blocks & { fails?: boolean }>,
  structured: Structured | null,
  adapterSteps: boolean,
  plainIds: boolean,
  harnessChild: History['harnessChild'],
  /** The first model call of the plan: a gate call can come before it. */
  firstCall: number,
  /** The harness child comes before the call's own output. */
  harnessFirst: boolean,
  /** Gets the messages each model call sends to the model. */
  onInput: (messages: ReadonlyArray<ModelMessage>) => void,
) {
  let call = 0
  const adapter: typeof fake & Pick<AnyTextAdapter, 'structuredOutputStream'> =
    Object.create(fake)
  if (structured?.native)
    adapter.structuredOutputStream = async function* ({ chatOptions }) {
      tick()
      const run = {
        runId: chatOptions.runId ?? 'structured',
        threadId: chatOptions.threadId ?? 'thread',
      }
      const at = { model: fake.model, timestamp: 0 }
      const raw = JSON.stringify(structured.value)
      yield { ...at, ...run, type: EventType.RUN_STARTED }
      if (adapterSteps)
        yield {
          ...at,
          type: EventType.STEP_STARTED,
          stepName: 'adapter-structured',
        }
      if (structured.reasoning !== null) {
        const messageId = `${run.runId}-structured-thinking`
        yield { ...at, type: EventType.REASONING_START, messageId }
        yield {
          ...at,
          type: EventType.REASONING_MESSAGE_START,
          messageId,
          role: 'reasoning',
        }
        // Two deltas, as a provider streams it.
        const half = Math.ceil(structured.reasoning.length / 2)
        const deltas = [
          structured.reasoning.slice(0, half),
          structured.reasoning.slice(half),
        ].filter((delta) => delta !== '')
        for (const delta of deltas)
          yield {
            ...at,
            type: EventType.REASONING_MESSAGE_CONTENT,
            messageId,
            delta,
          }
        yield { ...at, type: EventType.REASONING_MESSAGE_END, messageId }
        yield { ...at, type: EventType.REASONING_END, messageId }
      }
      // With no agent call before it, this is the first model call: it
      // passes the child run through, before its JSON.
      if (call === firstCall - 1 && harnessChild !== 'none')
        yield* childRun(harnessChild, chatOptions.threadId)
      const messageId = `${run.runId}-structured`
      yield {
        ...at,
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: 'assistant',
      }
      yield {
        ...at,
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta: raw,
      }
      yield { ...at, type: EventType.TEXT_MESSAGE_END, messageId }
      yield {
        ...at,
        type: EventType.CUSTOM,
        name: 'structured-output.complete',
        value: {
          object: structured.value,
          raw,
          ...(structured.reasoning !== null && {
            reasoning: structured.reasoning,
          }),
        },
      }
      if (adapterSteps)
        yield {
          ...at,
          type: EventType.STEP_FINISHED,
          stepName: 'adapter-structured',
        }
      yield {
        ...at,
        ...run,
        type: EventType.RUN_FINISHED,
        finishReason: 'stop',
        responseId: 'resp-structured',
      }
    }
  adapter.structuredOutput = (options) => {
    tick()
    onInput(options.chatOptions.messages)
    return fake.structuredOutput(options)
  }
  adapter.chatStream = async function* (options) {
    const n = ++call
    tick()
    const step: Blocks & { fails?: boolean } = steps[n - 1] ?? noBlocks
    // One model call's text and tool calls share its message id.
    const textMessageId = `${options.runId}-text-${n}`
    const at = { model: fake.model, timestamp: 0 }
    for await (const event of fake.chatStream(options)) {
      if (event.type === 'RUN_STARTED') {
        yield event
        if (adapterSteps)
          yield {
            ...at,
            type: EventType.STEP_STARTED,
            stepName: `adapter-${n}`,
          }
        if (step.redacted !== null) {
          const messageId = `${REDACTED_THINKING_ID_PREFIX}${plainIds ? 0 : n}`
          yield { ...at, type: EventType.REASONING_START, messageId }
          yield {
            ...at,
            type: EventType.REASONING_MESSAGE_START,
            messageId,
            role: 'reasoning',
          }
          yield {
            ...at,
            type: EventType.REASONING_ENCRYPTED_VALUE,
            subtype: 'message',
            entityId: messageId,
            encryptedValue: step.redacted,
          }
          yield { ...at, type: EventType.REASONING_MESSAGE_END, messageId }
          yield { ...at, type: EventType.REASONING_END, messageId }
        }
        if (n === firstCall && harnessFirst && harnessChild !== 'none')
          yield* childRun(harnessChild, options.threadId)
        continue
      }
      if (event.type === 'REASONING_MESSAGE_END' && step.signature !== null)
        yield {
          ...at,
          type: EventType.REASONING_ENCRYPTED_VALUE,
          subtype: 'message',
          entityId: plainIds ? event.messageId : `${event.messageId}-${n}`,
          encryptedValue: step.signature,
        }
      if (event.type === 'RUN_FINISHED' && step.after !== null) {
        const messageId = textMessageId
        yield {
          ...at,
          type: EventType.TEXT_MESSAGE_START,
          messageId,
          role: 'assistant',
        }
        yield {
          ...at,
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: step.after,
        }
        yield { ...at, type: EventType.TEXT_MESSAGE_END, messageId }
      }
      if (
        event.type === 'RUN_FINISHED' &&
        n === firstCall &&
        !harnessFirst &&
        harnessChild !== 'none'
      )
        yield* childRun(harnessChild, options.threadId)
      if (event.type === 'RUN_FINISHED' && adapterSteps)
        yield { ...at, type: EventType.STEP_FINISHED, stepName: `adapter-${n}` }
      if (event.type === 'RUN_FINISHED' && step.fails) {
        const message = 'model failed'
        yield { ...at, type: EventType.RUN_ERROR, message, error: { message } }
        continue
      }
      // A plain adapter names no tool-call parent and reuses its reasoning id.
      const isReasoning = event.type.startsWith('REASONING')
      if (event.type === 'TOOL_CALL_START')
        yield plainIds ? event : { ...event, parentMessageId: textMessageId }
      else if (plainIds && isReasoning) yield event
      else if ('messageId' in event && typeof event.messageId === 'string')
        yield { ...event, messageId: `${event.messageId}-${n}` }
      // Each model call has its own response id.
      else if (event.type === 'RUN_FINISHED')
        yield { ...event, responseId: `resp-${n}` }
      else yield event
    }
  }
  // Each streamed call records what the model gets. The clock moves when
  // the call ends, also when chat() stops reading it early.
  const { chatStream, structuredOutputStream } = adapter
  adapter.chatStream = async function* (options) {
    onInput(options.messages)
    try {
      yield* chatStream.call(this, options)
    } finally {
      tock()
    }
  }
  if (structuredOutputStream)
    adapter.structuredOutputStream = async function* (options) {
      onInput(options.chatOptions.messages)
      try {
        yield* structuredOutputStream.call(this, options)
      } finally {
        tock()
      }
    }
  if (plainIds) {
    // A plain adapter also writes its optional keys, unset, on its own
    // chunks: `subagentRunId: undefined` names no child.
    const own = adapter.chatStream
    adapter.chatStream = async function* (options) {
      for await (const chunk of own.call(this, options))
        yield 'subagentRunId' in chunk
          ? chunk
          : { ...chunk, subagentRunId: undefined }
    }
  }
  return adapter
}

/** An adapter that tells `note` each event it sends. */
function firstEventOf(
  adapter: AnyTextAdapter,
  note: (chunk: StreamChunk) => void,
) {
  const watched: AnyTextAdapter = Object.create(adapter)
  watched.chatStream = async function* (options) {
    for await (const chunk of adapter.chatStream.call(this, options)) {
      note(chunk)
      yield chunk
    }
  }
  const { structuredOutputStream } = adapter
  if (structuredOutputStream)
    watched.structuredOutputStream = async function* (options) {
      for await (const chunk of structuredOutputStream.call(this, options)) {
        note(chunk)
        yield chunk
      }
    }
  return watched
}

/** A takeover's adapter that sends no RUN_STARTED, as the plan says. */
function withoutRunStarted(plan: History, adapter: AnyTextAdapter) {
  if (plan.runStarted || !replaysFirstCall(plan)) return adapter
  const silent: AnyTextAdapter = Object.create(adapter)
  silent.chatStream = async function* (options) {
    for await (const chunk of adapter.chatStream.call(this, options))
      if (chunk.type !== EventType.RUN_STARTED) yield chunk
  }
  return silent
}

/** Middleware that ends the run at its next tool phase. */
const STOP_AFTER_TOOLS: ChatMiddleware = {
  name: 'stop-after-tools',
  onShouldContinue: () => false,
}

/** The middleware of a takeover's second host: a chunk marked as the replay
 * of a stored one is in the log already, so the stream drops it, as
 * `withSandbox` does. */
export const DROP_STORED_REPLAYS: ChatMiddleware = {
  name: 'drop-stored-replays',
  onChunk: (_ctx, chunk) => (isStoredReplayChunk(chunk) ? null : undefined),
}

/** A takeover's second host: the first `stored` chunks of its first model
 * call come again marked as stored replays, as alignment sends them.
 * `cutAfterStep`: the log also holds the STEP_STARTED of the next chunk,
 * so that step is replayed marked, before the chunk, as alignment yields it.
 * `foreignStep`: a stored model-call STEP_FINISHED, which alignment can
 * yield and chat() must not adopt. */
function replaying(
  adapter: AnyTextAdapter,
  stored: number,
  cutAfterStep: boolean,
  foreignStep: boolean,
) {
  let calls = 0
  const replay: AnyTextAdapter = Object.create(adapter)
  // One counter: the first call, chat or structured, is the stored prefix.
  async function* prefix(
    source: AsyncIterable<StreamChunk>,
  ): AsyncGenerator<StreamChunk> {
    const first = ++calls === 1
    let sent = 0
    let opened = false
    let foreign = false
    for await (const chunk of source) {
      if (first && ++sent <= stored) {
        yield asStoredReplay(chunk)
        continue
      }
      if (first && foreignStep && !foreign) {
        foreign = true
        yield asStoredReplay({
          type: EventType.STEP_FINISHED,
          stepName: 'model-call-1',
          timestamp: chunk.timestamp ?? 1,
        })
      }
      if (first && cutAfterStep && !opened) {
        opened = true
        yield asStoredReplay({
          type: EventType.STEP_STARTED,
          stepName: 'model-call-1',
          timestamp: chunk.timestamp ?? 1,
        })
      }
      yield chunk
    }
  }
  replay.chatStream = async function* (options) {
    yield* prefix(adapter.chatStream.call(this, options))
  }
  const structured = adapter.structuredOutputStream
  if (structured)
    replay.structuredOutputStream = async function* (options) {
      yield* prefix(structured.call(this, options))
    }
  return replay
}

/**
 * The event log of a takeover's first host: each chunk its stream sent
 * until it stopped, right after the log held `stored` chunks of its first
 * model call. `cutAfterStep` also keeps the STEP_STARTED that the next
 * chunk opens, and stops before that chunk.
 */
async function firstHostLog(
  adapter: AnyTextAdapter,
  stored: number,
  cutAfterStep: boolean,
  run: (adapter: AnyTextAdapter) => AsyncIterable<StreamChunk>,
) {
  let calls = 0
  let sent = 0
  let firstCallEnded = false
  const counted: AnyTextAdapter = Object.create(adapter)
  async function* count(
    source: AsyncIterable<StreamChunk>,
  ): AsyncGenerator<StreamChunk> {
    const first = ++calls === 1
    try {
      for await (const chunk of source) {
        if (first) sent++
        yield chunk
      }
    } finally {
      if (first) firstCallEnded = true
    }
  }
  counted.chatStream = async function* (options) {
    yield* count(adapter.chatStream.call(this, options))
  }
  const structured = adapter.structuredOutputStream
  if (structured)
    counted.structuredOutputStream = async function* (options) {
      yield* count(structured.call(this, options))
    }
  const log: Array<StreamChunk> = []
  let cut = false
  for await (const chunk of run(counted)) {
    if (firstCallEnded || cut) break
    if (sent <= stored) {
      log.push(chunk)
      continue
    }
    const parentStep =
      chunk.type === EventType.STEP_STARTED &&
      !('subagentRunId' in chunk && chunk.subagentRunId !== undefined)
    if (cutAfterStep && parentStep) {
      log.push(chunk)
      cut = true
      continue
    }
    break
  }
  return log
}

/**
 * Observations are data: Dates become ISO strings. A key whose value is
 * `undefined` stays, so `{ name: undefined }` and `{}` are different chats.
 */
export const data = (value: unknown): unknown =>
  Object.prototype.toString.call(value) === '[object Date]'
    ? (value as Date).toISOString()
    : Array.isArray(value)
      ? value.map(data)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, data(v)]),
          )
        : value

const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)

/** A createdAt as data that keeps its type: a Date's instant, an Invalid
 * Date, nothing, or a value that is not a Date. */
const stampOf = (value: unknown) =>
  value === undefined
    ? 'none'
    : value instanceof Date
      ? Number.isNaN(value.getTime())
        ? 'Invalid Date'
        : `Date ${value.toISOString()}`
      : `${typeof value} ${String(value)}`

/** Where a stored row's createdAt shows after reload: on the message the row
 * becomes, or, for a tool row, on its tool-result part. */
/**
 * The approval flow's reply for a call that has not run: an approved reply
 * carries `toolResultKind: 'approval'`, a denied one a denied outcome with
 * no error text. It is the call's approval, not a result.
 */
export const isApprovalAnswer = (row: {
  error?: string
  metadata?: Record<string, unknown>
}) => {
  const tanstack: unknown = row.metadata?.tanstack
  if (tanstack === null || typeof tanstack !== 'object') return false
  return 'toolResultKind' in tanstack && tanstack.toolResultKind === 'approval'
    ? true
    : row.error === undefined &&
        'toolResultOutcome' in tanstack &&
        tanstack.toolResultOutcome === 'denied'
}

const holderOf = (row: ModelMessage) =>
  row.role !== 'tool'
    ? `message ${row.id}`
    : isApprovalAnswer(row)
      ? `approval ${row.toolCallId}`
      : `result ${row.toolCallId}`

const storedTimesOf = (rows: Array<ModelMessage>) =>
  rows.map((row) => [holderOf(row), stampOf(row.createdAt)])

/** Holder → the createdAt it shows after reload. */
function timesOf(messages: Array<UIMessage>) {
  const times: Record<string, string> = {}
  for (const message of messages) {
    times[`message ${message.id}`] ??= stampOf(message.createdAt)
    for (const part of message.parts)
      if (part.type === 'tool-result')
        times[`result ${part.toolCallId}`] ??= stampOf(part.createdAt)
  }
  return times
}

/**
 * The createdAt of each stored row, and of the reloads that only the
 * createdAt laws read: the transcript kept as JSON (each Date becomes ISO
 * text), and the transcript with the planned times written over it.
 */
function observeStoredTimes(
  plan: History,
  transcript: Array<ModelMessage>,
  observe: (checkpoint: string, value: unknown) => void,
) {
  observe('stored times', storedTimesOf(transcript))
  if (!plan.rewrite) return
  const rewritten = rewrittenTranscript(transcript, plan.rewrite)
  observe('rewritten times', storedTimesOf(rewritten))
  try {
    const reloaded = modelMessagesToUIMessages(rewritten)
    observe('rewritten reload times', timesOf(reloaded))
    observe(
      'rewritten reload twice times',
      timesOf(
        modelMessagesToUIMessages(convertMessagesToModelMessages(reloaded)),
      ),
    )
  } catch (error) {
    observe('rewritten reload error', errorText(error))
  }
}

/** The value a planned time writes; a time is 2030-01-01 plus n seconds. */
function storedValue(time: StoredTime, n: number, kept: Date | undefined) {
  const at = new Date(Date.UTC(2030, 0, 1) + n * 1000)
  switch (time.kind) {
    case 'kept':
      return kept
    case 'date':
      return at
    case 'iso':
      return at.toISOString()
    case 'invalid date':
      return new Date(Number.NaN)
    case 'null':
      return null
    case 'text':
      return time.text
    case 'number':
      return time.value
  }
}

/** The transcript as a store that chat() did not write could hold it: with
 * or without the assistant rows that hold tool calls, and every row of the
 * n-th message (by holder, in stored order) with time entry n mod length. */
function rewrittenTranscript(
  transcript: Array<ModelMessage>,
  { times, orphans }: Rewrite,
) {
  const rows = orphans
    ? transcript.filter(
        (row) => !(row.role === 'assistant' && row.toolCalls?.length),
      )
    : transcript
  const holders = new Map<string, number>()
  for (const row of rows)
    if (!holders.has(holderOf(row))) holders.set(holderOf(row), holders.size)
  return rows.map((row) => {
    const n = holders.get(holderOf(row)) ?? 0
    const copy = { ...row }
    // The value is not always a Date: the store did not come from chat().
    Reflect.set(
      copy,
      'createdAt',
      storedValue(
        times[n % times.length] ?? { kind: 'kept' },
        n,
        row.createdAt,
      ),
    )
    return copy
  })
}

/** Whether a law reads any of these checkpoints. A run skips the work of the
 * checkpoints no law reads: it changes nothing that a law reads. */
export type Reads = (...checkpoints: Array<string>) => boolean

const readsAll: Reads = () => true

/** Runs one history. With `times`, it also records the createdAt of each
 * stored row and of each reload, which only the createdAt laws read. */
export async function drive(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
  { times, reads = readsAll }: { times: boolean; reads?: Reads },
) {
  const calls = new Map<string, ServerCall>([
    [PRE_CALL, serve([])],
    [SERVER_ASIDE, serve([])],
  ])
  plan.rounds.forEach((r, ri) =>
    r.calls.forEach((c, i) => calls.set(serverCallId(ri, i), c)),
  )
  // Each tool emits its planned ui-resources and sets its planned result
  // metadata, then returns or throws.
  const planned = (context?: ToolExecutionContext) => {
    const c = calls.get(context?.toolCallId ?? '')
    for (const e of c?.emits ?? [])
      context?.emitCustomEvent('ui-resource', emittedValue(e))
    if (c?.meta) context?.setResultMetadata?.(c.meta)
    return c
  }
  const tools: Array<Tool> = [
    {
      name: 'echo',
      description: 'Returns its planned value',
      execute: (_input: unknown, context?: ToolExecutionContext) =>
        planned(context)?.value,
    },
    {
      name: 'fail',
      description: 'Throws',
      execute: (_input: unknown, context?: ToolExecutionContext) => {
        planned(context)
        throw new Error('tool failed')
      },
    },
    { name: 'ask', description: 'A client tool' },
    {
      name: 'guarded',
      description: 'Runs once the user approves it',
      needsApproval: true,
      execute: () => plan.approval?.value,
    },
    {
      name: 'guardedAsk',
      description: 'A client tool that runs once the user approves it',
      needsApproval: true,
    },
  ]
  // Each host that runs the plan has a fake of its own.
  const host = () => {
    const fake = fakeText()
    fake.setResponses(responses(plan))
    return fake
  }

  // A fixed user id, run id, a fake clock that starts at 0 and moves only at
  // each model call, and a Math.random that steps by the golden ratio (for
  // the ids chat() and the reload make up: no two draws of a run are alike)
  // keep two runs of one history equal.
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  let draw = 0
  const random = vi
    .spyOn(Math, 'random')
    .mockImplementation(() => (draw = (draw + 0.6180339887498949) % 1))
  // A second host starts where the first one did.
  const rewind = () => {
    const at = { draw, now: Date.now() }
    return () => {
      draw = at.draw
      vi.setSystemTime(at.now)
    }
  }
  try {
    await runAndReload(plan, observe, tools, { host, rewind }, times, reads)
    if (reads('foreign chat', 'foreign error', 'foreign warnings'))
      runForeign(plan.foreign, observe)
  } finally {
    random.mockRestore()
    vi.useRealTimers()
  }
}

/** 1001 names: the first tool call's id, then its numbered names. */
const crowdedNames = () => [
  serverCallId(0, 0),
  ...Array.from({ length: 1000 }, (_, i) => `${serverCallId(0, 0)}-${i + 2}`),
]

/** Any JSON object: the oracle compares the reload with the live chat, not
 * the value with a schema. */
const OUTPUT_SCHEMA = { type: 'object' }

const driver = (
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
) => drive(plan, observe, { times: false })

async function runAndReload(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
  tools: Array<Tool>,
  {
    host,
    rewind,
  }: { host: () => ReturnType<typeof fakeText>; rewind: () => () => void },
  times: boolean,
  reads: Reads,
) {
  // The chat a UI shows is the last onMessagesChange payload. Right after a
  // tool result arrives, it must show that result's output.
  let shown: Array<UIMessage> | undefined
  const shownOutputs: Record<string, unknown> = {}
  const showOutput = (id: string) => {
    const part = shown
      ?.flatMap((m) => m.parts)
      .find((p) => p.type === 'tool-call' && p.id === id)
    shownOutputs[id] = data(
      part?.type === 'tool-call' ? part.output : undefined,
    )
  }
  // Right after a tool's last ui-resource event, the shown chat has its parts.
  const shownUi: Record<string, unknown> = {}
  const readsShownUi = reads('shown ui-resources')
  const showUi = (id: string) => {
    if (readsShownUi)
      shownUi[id] = uiPartsOf(data(shown ?? []) as Chat)[id] ?? []
  }
  // onMessagesChange fires only on a change; onStreamEnd gets the last
  // assistant message the chat shows, while the processor reads a chunk (by
  // its type) or at a stream's close.
  let shownText = ''
  let unchangedChanges = 0
  const readsChanges = reads('unchanged changes')
  let firesAt = STREAM_CLOSE
  const streamEnds: Array<{
    id: string
    lastShown: string | undefined
    at: string
  }> = []
  const events: StreamProcessorEvents = {
    onMessagesChange: (messages) => {
      if (readsChanges) {
        const json = JSON.stringify(data(messages))
        if (json === shownText) unchangedChanges++
        shownText = json
      }
      shown = messages
    },
    onStreamEnd: (message) =>
      streamEnds.push({
        id: message.id,
        lastShown: shown?.findLast((m) => m.role === 'assistant')?.id,
        at: firesAt,
      }),
  }
  let processor = new StreamProcessor({ events })
  // The processor reads a chunk. Outside a read, only a stream's close fires
  // onStreamEnd.
  const feed = (chunk: StreamChunk) => {
    firesAt = chunk.type
    processor.processChunk(chunk)
    firesAt = STREAM_CLOSE
  }
  // A crowded chat: its messages hold the first tool call's id and the
  // numbered names after it, the prompt too.
  const crowded = plan.crowdedIds ? crowdedNames() : []
  processor.setMessages(
    crowded.slice(0, -1).map((id) => ({
      id,
      role: 'user' as const,
      parts: [{ type: 'text' as const, content: 'earlier' }],
    })),
  )
  // The request sends the prompt with the time the client gave it.
  const prompt = processor.addUserMessage(
    plan.user,
    crowded.at(-1) ?? 'user-1',
    undefined,
    plan.userName ?? undefined,
  )
  let transcript: Array<ModelMessage> = []
  const runErrors: Array<string> = []
  const lifecycle: Array<string> = []
  // The stream state right after a late snapshot: what the run left.
  let lateState: unknown

  // The model on each request's RUN_STARTED: the adapter's, when its
  // RUN_STARTED is the first event of the request, and the stream's.
  const runStarts: Array<{ adapter: unknown; stream: unknown }> = []
  let requestEvents = 0
  type FirstEvent = { type: string; model: unknown; before: number }
  let adapterFirst: FirstEvent | undefined
  let streamStart: { model: unknown } | undefined
  // Read in a function, so the type is not narrowed to the reset value.
  const noted = () => ({ first: adapterFirst, start: streamStart })
  // Each model call's tool rows, as the model gets them.
  const modelInputs: Array<Array<string>> = []
  try {
    const adapterOf = (
      fake: ReturnType<typeof fakeText>,
      onInput: (messages: ReadonlyArray<ModelMessage>) => void,
    ) =>
      withoutRunStarted(
        plan,
        asRealAdapter(
          fake,
          [
            ...Array.from({ length: gateCalls(plan) }, () => noBlocks),
            ...plan.rounds,
            plan.ending,
            ...(cancelsClient(plan) ? [noBlocks] : []),
          ],
          plan.ending.structured,
          plan.adapterSteps,
          plan.plainIds,
          plan.harnessChild,
          gateCalls(plan) + 1,
          plan.harnessFirst,
          onInput,
        ),
      )
    // The tool rows the model gets, by tool call id.
    const ownAdapter = adapterOf(host(), (messages) =>
      modelInputs.push(
        messages.flatMap((m) =>
          m.role === 'tool' ? [m.toolCallId ?? ''] : [],
        ),
      ),
    )
    // Only the law on the run's start reads the adapter's first event.
    const live = reads('run starts')
      ? firstEventOf(
          ownAdapter,
          (chunk) =>
            (adapterFirst ??= {
              type: chunk.type,
              model: 'model' in chunk ? chunk.model : undefined,
              before: requestEvents,
            }),
        )
      : ownAdapter
    const options = {
      threadId: 'thread',
      runId: 'run-1',
      // A takeover's host sends the stored chunks of its first call again.
      adapter: replaysFirstCall(plan)
        ? replaying(
            live,
            plan.takeover ?? 0,
            cutsAfterSavedStep(plan),
            plan.storedForeignStep,
          )
        : live,
      messages: [
        ...crowded
          .slice(0, -1)
          .map((id) => ({ role: 'user' as const, content: 'earlier', id })),
        {
          role: 'user' as const,
          content: plan.user,
          id: prompt.id,
          createdAt: prompt.createdAt,
          // The name the client gave the message.
          ...(plan.userName !== null && { name: plan.userName }),
        },
      ],
      tools: skipsAgentLoop(plan) ? [] : tools,
      ...(stopsLoop(plan) && {
        agentLoopStrategy: maxIterations(plan.rounds.length),
      }),
      middleware: [
        {
          name: 'capture-transcript',
          onFinish(ctx: { messages: ReadonlyArray<ModelMessage> }) {
            transcript = [...ctx.messages]
          },
        },
      ],
    }
    // The interrupts of the last request that ended on one.
    let interrupts: Array<{ id: string; reason: string; toolCallId?: string }> =
      []
    // The thread the server stores at the end of each request: its
    // ctx.messages, kept as JSON.
    let thread: Array<ModelMessage> = []
    const storeThread = (messages: ReadonlyArray<ModelMessage>) => {
      if (plan.serverThread) thread = JSON.parse(JSON.stringify(messages))
    }
    type Overrides = {
      runId?: string
      parentRunId?: string
      messages?: Array<UIMessage | ModelMessage>
      resume?: Array<RunAgentResumeItem>
      middleware?: Array<ChatMiddleware>
      adapter?: AnyTextAdapter
    }
    const streamOf = (overrides: Overrides) => {
      const run = { ...options, ...overrides }
      return plan.ending.structured
        ? chat({ ...run, outputSchema: OUTPUT_SCHEMA, stream: true })
        : chat(run)
    }
    // The last RUN_FINISHED of the parent that the client read.
    let lastRunFinished: StreamChunk | undefined
    // The client reads each chunk of the stream, or of the event log.
    const read = (chunk: StreamChunk) => {
      requestEvents++
      const isOwn = !('subagentRunId' in chunk && chunk.subagentRunId)
      // chat() moves the adapter's model to metadata.tanstack.
      if (chunk.type === 'RUN_STARTED' && isOwn)
        streamStart ??= { model: chunk.metadata?.tanstack?.model }
      if (chunk.type === 'RUN_ERROR') runErrors.push(chunk.message)
      if (chunk.type === 'RUN_FINISHED' && chunk.outcome?.type === 'interrupt')
        interrupts = chunk.outcome.interrupts
      if (chunk.type === 'RUN_FINISHED' && isOwn) lastRunFinished = chunk
      const event = lifecycleEvent(chunk)
      const repeats =
        (event === 'output' || event === 'event') && lifecycle.at(-1) === event
      if (!repeats) lifecycle.push(event)
      feed(chunk)
      if (chunk.type === 'TOOL_CALL_RESULT') showOutput(chunk.toolCallId)
      if (chunk.type === 'CUSTOM' && chunk.name === 'ui-resource')
        showUi(String(chunk.value?.toolCallId))
    }
    // One request: the live chat takes its stream, then the stream ends.
    const request = async (overrides: Overrides) => {
      for await (const chunk of streamOf(overrides)) read(chunk)
      processor.finalizeStream()
    }
    // A request counts its own events, and notes how its run started.
    const counted = async (go: () => Promise<void>) => {
      requestEvents = 0
      adapterFirst = undefined
      streamStart = undefined
      await go()
      const { first, start } = noted()
      runStarts.push({
        adapter:
          first?.type === 'RUN_STARTED' && first.before === 0
            ? (first.model ?? null)
            : null,
        stream: start ? (start.model ?? null) : 'no RUN_STARTED',
      })
    }
    /**
     * The first request. On a takeover, the first host runs it until the log
     * holds `takeover` chunks of its first call; the second host starts from
     * the same clock and ids, and the client reads the log: the first host's
     * chunks, then each chunk the second host does not mark as stored.
     */
    const firstRequest = (middleware: Array<ChatMiddleware>) =>
      counted(async () => {
        if (!replaysFirstCall(plan)) return request({ middleware })
        const back = rewind()
        const log = await firstHostLog(
          adapterOf(host(), () => {}),
          plan.takeover ?? 0,
          cutsAfterSavedStep(plan),
          (adapter) => streamOf({ adapter, middleware: [] }),
        )
        back()
        for (const chunk of log) read(chunk)
        await request({ middleware: [DROP_STORED_REPLAYS, ...middleware] })
      })
    // The interrupt of a client call that the last request ended on.
    const clientInterrupt = (toolCallId: string) =>
      interrupts.find(
        (i) =>
          i.toolCallId === toolCallId &&
          i.reason === 'tanstack:client_tool_execution',
      )?.id ?? ''
    // Each request is a stream of its own, as ChatClient sends it.
    const nextRequest = async (
      runId: string,
      parentRunId: string,
      resume: Array<RunAgentResumeItem> | undefined,
    ) => {
      processor.prepareAssistantMessage()
      lifecycle.length = 0
      streamEnds.length = 0
      // A server-authoritative thread sends what the server stored; an older
      // client, whose answers are only in its chat, sends the chat.
      // An older store sends its rows with the resume entries.
      const oldStore = storesChat(plan) && plan.oldRows && resume !== undefined
      const fromStore = (storesChat(plan) && resume === undefined) || oldStore
      const fromServer = plan.serverThread && resume !== undefined && !oldStore
      const clientChat = processor.getMessages()
      await counted(() =>
        request({
          runId,
          parentRunId,
          messages: fromServer
            ? thread
            : fromStore && strayOf(plan) === 'answer'
              ? [...clientChat, otherAnswerRow(plan)]
              : fromStore
                ? storedRows(
                    convertMessagesToModelMessages(clientChat),
                    oldStore,
                    strayOf(plan),
                  )
                : clientChat,
          ...(resume && { resume }),
          // Middleware ends the run after the gate's result.
          ...(stopsAfterResume(plan) && {
            middleware: [...options.middleware, STOP_AFTER_TOOLS],
          }),
        }),
      )
      // The rows the run stores after it answered from the store's rows.
      if (fromStore && reads('stored rows after the store'))
        observe('stored rows after the store', data(transcript))
      storeThread(transcript)
    }
    const answerApproval = async (approval: Approval) => {
      const { decision, via, aside, value } = approval
      // A later client call waits for a request after the approval. A resume
      // must answer every interrupt of the batch, so only a chat sent with
      // no resume entry can leave it for later.
      const answersLater = aside === 'client later' && via === 'messages'
      const answersAside = aside.startsWith('client') && !answersLater
      const gate = processor
        .getMessages()
        .flatMap((m) => m.parts)
        .find((p) => p.type === 'tool-call' && p.id === GATE_CALL)
      const interruptId =
        gate?.type === 'tool-call' ? (gate.approval?.id ?? '') : ''
      if (decision !== 'cancelled')
        processor.addToolApprovalResponse(interruptId, decision === 'approved')
      const fails = asideFails(aside)
      if (answersAside && fails)
        processor.addToolResult(
          ASIDE_CALL,
          aside === 'client fails with output' ? ASIDE_VALUE : undefined,
          ASIDE_ERROR,
        )
      if (answersAside && !fails) {
        processor.addToolResult(ASIDE_CALL, ASIDE_VALUE)
        showOutput(ASIDE_CALL)
      }
      // The chat reloads before a next request, from the client's own chat.
      if (via === 'unsent') {
        transcript = convertMessagesToModelMessages(processor.getMessages())
        return
      }
      // An older client sends its answers only in the chat's messages.
      const answers: Array<RunAgentResumeItem> = [
        decision === 'cancelled'
          ? { interruptId, status: 'cancelled' }
          : {
              interruptId,
              status: 'resolved',
              payload: decision === 'approved',
            },
        ...(answersAside
          ? [
              fails
                ? {
                    interruptId: clientInterrupt(ASIDE_CALL),
                    status: 'resolved' as const,
                    payload: { error: ASIDE_ERROR },
                    metadata: { tanstack: { state: 'output-error' } },
                  }
                : {
                    interruptId: clientInterrupt(ASIDE_CALL),
                    status: 'resolved' as const,
                    payload: ASIDE_VALUE,
                  },
            ]
          : []),
      ]
      await nextRequest(
        'run-2',
        'run-1',
        via === 'messages' ? undefined : answers,
      )
      // The client answers its call beside the gate in the next request.
      const asideAnswer = () => {
        processor.addToolResult(ASIDE_CALL, ASIDE_VALUE)
        showOutput(ASIDE_CALL)
        return [
          {
            interruptId: clientInterrupt(ASIDE_CALL),
            status: 'resolved' as const,
            payload: ASIDE_VALUE,
          },
        ]
      }
      if (!runsClientGate(plan) || waitsOnClientGate(plan)) {
        if (answersLater && !waitsOnClientGate(plan)) {
          const later = asideAnswer()
          await nextRequest(
            'run-3',
            'run-2',
            via === 'messages' ? undefined : later,
          )
        }
        return
      }
      // The client runs the approved gate, and the next request goes on.
      const ran = clientInterrupt(GATE_CALL)
      processor.addToolResult(GATE_CALL, value)
      showOutput(GATE_CALL)
      const later = answersLater ? asideAnswer() : []
      await nextRequest(
        'run-3',
        'run-2',
        via === 'messages'
          ? undefined
          : [
              { interruptId: ran, status: 'resolved', payload: value },
              ...later,
            ],
      )
    }
    if (plan.approval) {
      // The first request ends on the approval of the gate call. The user
      // answers it, and the next request resumes the run: the gate's result
      // belongs to a call of the run before. Its transcript is only the
      // thread the server stores.
      await firstRequest([
        {
          name: 'store-thread',
          onFinish: (ctx) => storeThread(ctx.messages),
        },
      ])
      await answerApproval(plan.approval)
    } else {
      await firstRequest(options.middleware)
      storeThread(transcript)
      // The client cancels the calls the run waits on, in the next request.
      if (cancelsClient(plan))
        await nextRequest(
          'run-2',
          'run-1',
          plan.ending.clientCalls.map((_, i) => ({
            interruptId: clientInterrupt(clientCallId(i)),
            status: 'cancelled',
          })),
        )
    }
    // The client answers the child's call on the child's card.
    if (hasHarnessChild(plan) && plan.harnessChild === 'client call')
      processor.addToolResult(CHILD_CALL, CHILD_ANSWER)
    // The client answers its tool calls; the next request stores its chat.
    const end = effective(plan).ending
    if (end.answered && end.clientCalls.length > 0) {
      end.clientCalls.forEach((c, i) => {
        processor.addToolResult(clientCallId(i), c.value)
        showOutput(clientCallId(i))
      })
      transcript = convertMessagesToModelMessages(processor.getMessages())
    }
    // A stream end replayed after a reconnect: the same loop-stopped
    // RUN_FINISHED of the request that middleware ended, again.
    if (replaysEnd(plan) && lastRunFinished !== undefined) feed(lastRunFinished)
    // The user sends another message, as ChatClient does, and the model
    // answers it blank: the chat drops the blank answer, so this request
    // writes no assistant message, and its stream end is the one judged.
    if (takesBlankTurn(plan)) {
      // The chat reopens: a new processor loads the messages, a load and not
      // a turn.
      const saved = processor.getMessages()
      // A reopened chat is a new view: its first load is a change.
      if (plan.reopens !== 'no') shownText = ''
      if (plan.reopens === 'initialMessages')
        processor = new StreamProcessor({ events, initialMessages: saved })
      else if (plan.reopens !== 'no') {
        processor = new StreamProcessor({ events })
        if (plan.reopens === 'setMessages')
          processor.setMessages(structuredClone(saved))
        else processor.prependMessages(structuredClone(saved))
      }
      processor.addUserMessage('again')
      processor.prepareAssistantMessage()
      streamEnds.length = 0
      const blank = fakeText()
      blank.setResponses([{ text: '\n' }])
      await request({
        runId: 'run-blank',
        adapter: blank,
        messages: processor.getMessages(),
        middleware: [],
      })
    }
    // A client that joins late gets the chat as a snapshot with no run open,
    // and then the stream ends.
    if (joinsLate(plan)) {
      feed({
        type: EventType.MESSAGES_SNAPSHOT,
        messages: uiMessagesToWire(processor.getMessages()),
        timestamp: 0,
      })
      const { content, finishReason } = processor.getState()
      lateState = {
        assistant: processor.getCurrentAssistantMessageId(),
        content,
        finishReason,
      }
      processor.finalizeStream()
    }
  } catch (error) {
    runErrors.push(errorText(error))
  }
  observe('run errors', runErrors)
  if (reads('stored transcript')) observe('stored transcript', data(transcript))
  observe('unchanged changes', unchangedChanges)
  observe('stream ends', streamEnds)
  if (lateState !== undefined) observe('late snapshot state', lateState)
  observe('stream lifecycle', lifecycle)
  if (reads('run starts')) observe('run starts', runStarts)
  observe('model inputs', modelInputs)
  if (reads('live chat')) observe('live chat', data(processor.getMessages()))
  // The user's message as the client's chat sends it back.
  // A user message that the conversion drops reads as missing, not as null.
  const lastUserContent = (rows: Array<ModelMessage>) => {
    const users = rows.filter((m) => m.role === 'user')
    return users.length === 0 ? { missing: true } : users.at(-1)?.content
  }
  if (reads('chat user content'))
    observe(
      'chat user content',
      data(
        lastUserContent(
          convertMessagesToModelMessages(processor.getMessages()),
        ),
      ),
    )
  // The chat the client sends back on the AG-UI wire (the HTTP body), as
  // the server reads it, and the rows it makes. Only a chat with a harness
  // card is judged on its rows.
  const sendsBack = reads('chat sent back') && hasHarnessChild(plan)
  if (reads('wire user content') || sendsBack) {
    const sentChat = processor.getMessages()
    try {
      const body = await chatParamsFromRequestBody({
        threadId: 'thread',
        runId: 'run-next',
        messages: uiMessagesToWire(sentChat),
        tools: [],
        context: [],
      })
      const wire = convertMessagesToModelMessages(body.messages)
      if (reads('wire user content'))
        observe('wire user content', data(lastUserContent(wire)))
      if (sendsBack)
        observe(
          'chat sent back',
          data({ ui: convertMessagesToModelMessages(sentChat), wire }),
        )
    } catch (error) {
      observe('chat sent back', { error: errorText(error) })
    }
  }
  // A failed run stores no transcript: the client's chat, sent back, is the
  // stored row of the failed call.
  if (lastCallFails(plan) && reads('failed chat reload'))
    observe(
      'failed chat reload',
      data(
        modelMessagesToUIMessages(
          convertMessagesToModelMessages(processor.getMessages()),
        ),
      ),
    )
  // The chat a UI shows is the last onMessagesChange payload.
  if (reads('shown chat')) observe('shown chat', data(shown ?? []))
  observe('shown outputs', shownOutputs)
  observe('shown ui-resources', shownUi)
  if (times) observeStoredTimes(plan, transcript, observe)
  const readsOdd = reads(
    'odd transcript',
    'odd reload chat',
    'odd reload twice',
    'odd reload error',
  )
  if (plan.odd && transcript.length > 0 && readsOdd) {
    try {
      const rows = oddTranscript(transcript, plan.odd)
      observe('odd transcript', data(rows))
      const reloaded = modelMessagesToUIMessages(rows)
      observe('odd reload chat', data(reloaded))
      observe(
        'odd reload twice',
        data(
          modelMessagesToUIMessages(convertMessagesToModelMessages(reloaded)),
        ),
      )
    } catch (error) {
      observe('odd reload error', errorText(error))
    }
  }

  // A store keeps the transcript as JSON: each Date becomes ISO text, and a
  // key whose value is undefined goes.
  if (reads('json reload chat', 'json reload error', 'json reload times'))
    try {
      const json: Array<ModelMessage> = JSON.parse(JSON.stringify(transcript))
      const reloadedJson = modelMessagesToUIMessages(json)
      observe('json reload chat', data(reloadedJson))
      if (times) observe('json reload times', timesOf(reloadedJson))
    } catch (error) {
      observe('json reload error', errorText(error))
    }
  const readsTwice = reads('reload twice', 'reload error', 'reload twice times')
  if (readsTwice || reads('reload chat', 'reload times')) {
    let reloaded
    try {
      reloaded = modelMessagesToUIMessages(transcript)
      observe('reload chat', data(reloaded))
      if (times) observe('reload times', timesOf(reloaded))
    } catch (error) {
      observe('reload error', errorText(error))
      return
    }
    if (readsTwice)
      try {
        const twice = modelMessagesToUIMessages(
          convertMessagesToModelMessages(reloaded),
        )
        observe('reload twice', data(twice))
        if (times) observe('reload twice times', timesOf(twice))
      } catch (error) {
        observe('reload error', errorText(error))
      }
  }
  const readsJunk = reads('junk reload chat', 'junk reload error')
  if (plan.junk && plan.rounds.length > 0 && readsJunk) {
    try {
      observe(
        'junk reload chat',
        data(modelMessagesToUIMessages(withJunk(transcript, plan.junk))),
      )
    } catch (error) {
      observe('junk reload error', errorText(error))
    }
  }
}

/** The model's own events: each must sit inside the step of its call. */
const MODEL_OUTPUT: ReadonlySet<string> = new Set([
  EventType.TEXT_MESSAGE_START,
  EventType.TEXT_MESSAGE_CONTENT,
  EventType.TEXT_MESSAGE_END,
  EventType.REASONING_START,
  EventType.REASONING_MESSAGE_START,
  EventType.REASONING_MESSAGE_CONTENT,
  EventType.REASONING_MESSAGE_END,
  EventType.REASONING_END,
  EventType.REASONING_ENCRYPTED_VALUE,
  EventType.TOOL_CALL_START,
  EventType.TOOL_CALL_ARGS,
  EventType.TOOL_CALL_END,
])

/**
 * A public chunk as the step law reads it: the run and step events with
 * their names and the step's finish reason, `output` for a model event, and
 * `event` for the rest (tool results, custom events, a child's events).
 */
function lifecycleEvent(chunk: StreamChunk) {
  // A child's events are the child's lifecycle, not the parent run's steps.
  if ('subagentRunId' in chunk && chunk.subagentRunId !== undefined)
    return 'event'
  switch (chunk.type) {
    case EventType.RUN_STARTED:
    case EventType.RUN_FINISHED:
    case EventType.RUN_ERROR:
      return chunk.type
    case EventType.STEP_STARTED:
      return `${chunk.type} ${chunk.stepName}`
    case EventType.STEP_FINISHED: {
      const finishReason: unknown = chunk.metadata?.tanstack?.finishReason
      return `${chunk.type} ${chunk.stepName} ${String(finishReason)}`
    }
    default:
      return MODEL_OUTPUT.has(chunk.type) ? 'output' : 'event'
  }
}

const toolCall = (toolCallId: string, parentMessageId: string) => {
  const at = { model: 'foreign', timestamp: 0 }
  const events: Array<StreamChunk> = [
    {
      ...at,
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName: 't',
      parentMessageId,
    },
    { ...at, type: EventType.TOOL_CALL_END, toolCallId },
  ]
  return events
}

/**
 * Feed a foreign AG-UI stream to its own StreamProcessor, as a server that is
 * not `chat()` sends it: ui-resource events carry their own tool call id, and
 * nothing stamps or maps it. Warnings are recorded for this stream only.
 */
function runForeign(
  steps: Array<ForeignStep>,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const at = { model: 'foreign', timestamp: 0 }
  let messages = 0
  // REMOVE_STRAY: the app removes the stray message here (setMessages).
  const events: Array<StreamChunk | typeof REMOVE_STRAY> = []
  const node = (): Array<StreamChunk> => [
    { ...at, type: EventType.STEP_STARTED, stepName: 'node' },
    { ...at, type: EventType.STEP_FINISHED, stepName: 'node' },
  ]
  for (const step of steps) events.push(...eventsOf(step))
  function eventsOf(
    step: ForeignStep,
  ): Array<StreamChunk | typeof REMOVE_STRAY> {
    if (step.kind === 'node') {
      // Inside the last message: the node's step, then more of its text,
      // before its TEXT_MESSAGE_END.
      const end = events.findLastIndex(
        (e) =>
          e !== REMOVE_STRAY &&
          e.type === EventType.TEXT_MESSAGE_END &&
          e.messageId !== STRAY,
      )
      if (!step.inside || end === -1) return node()
      const messageId = `a${messages - 1}`
      events.splice(end, 0, ...node(), {
        ...at,
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta: 'hi',
      })
      return []
    }
    if (step.kind === 'stray') {
      const end: StreamChunk = {
        ...at,
        type: EventType.TEXT_MESSAGE_END,
        messageId: STRAY,
        metadata: { stray: true },
      }
      if (!step.removed) return [end]
      const start: StreamChunk = {
        ...at,
        type: EventType.TEXT_MESSAGE_START,
        messageId: STRAY,
        role: 'assistant',
      }
      return [start, REMOVE_STRAY, end]
    }
    if (step.kind === 'ui')
      return [
        {
          ...at,
          type: EventType.CUSTOM,
          name: 'ui-resource',
          value: {
            ...emittedValue({ ...step, toolName: 'w', extra: false }),
            toolCallId: step.toolCallId,
          },
        },
      ]
    const n = messages++
    const messageId = `a${n}`
    const start: StreamChunk = {
      ...at,
      type: EventType.TEXT_MESSAGE_START,
      messageId,
      role: 'assistant',
    }
    const content: StreamChunk = {
      ...at,
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId,
      delta: 'hi',
    }
    const reasoningId = `r${n}`
    const thinking: Array<StreamChunk> = [
      { ...at, type: EventType.REASONING_START, messageId: reasoningId },
      {
        ...at,
        type: EventType.REASONING_MESSAGE_START,
        messageId: reasoningId,
        role: 'reasoning',
      },
      {
        ...at,
        type: EventType.REASONING_MESSAGE_CONTENT,
        messageId: reasoningId,
        delta: 'think',
        metadata: { tanstack: { thought: messageId } },
      },
      { ...at, type: EventType.REASONING_MESSAGE_END, messageId: reasoningId },
      { ...at, type: EventType.REASONING_END, messageId: reasoningId },
    ]
    // A late start: the text arrives before TEXT_MESSAGE_START names it.
    return [
      ...(step.thinks ? thinking : []),
      ...(step.late ? [content, start] : [start, content]),
      {
        ...at,
        type: EventType.TEXT_MESSAGE_END,
        messageId,
        metadata: { tanstack: { ended: messageId } },
      },
      ...(step.call ? toolCall(`c${n}`, messageId) : []),
    ]
  }
  const warnings: Array<unknown> = []
  const warn = vi.spyOn(console, 'warn').mockImplementation((message) => {
    warnings.push(message)
  })
  try {
    const processor = new StreamProcessor()
    processor.addUserMessage('q', 'foreign-user')
    const run = { threadId: 'foreign', runId: 'foreign-run' }
    processor.processChunk({ ...at, ...run, type: EventType.RUN_STARTED })
    for (const event of events) {
      if (event === REMOVE_STRAY)
        processor.setMessages(
          processor.getMessages().filter((m) => m.id !== STRAY),
        )
      else processor.processChunk(event)
    }
    // The call's model is on every event; its response id comes at the end.
    // A call that ends on tool calls says so, with no TanStack metadata.
    const callsTools = events.some(
      (event) =>
        event !== REMOVE_STRAY && event.type === EventType.TOOL_CALL_START,
    )
    processor.processChunk({
      ...at,
      ...run,
      type: EventType.RUN_FINISHED,
      responseId: FOREIGN_RESPONSE,
      ...(callsTools && { finishReason: 'tool_calls' as const }),
    })
    observe('foreign chat', data(processor.getMessages()))
  } catch (error) {
    observe('foreign error', errorText(error))
  } finally {
    warn.mockRestore()
  }
  observe('foreign warnings', warnings.length)
}

/** The transcript in the odd shapes of a store that chat() did not write. */
function oddTranscript(transcript: Array<ModelMessage>, odd: Odd) {
  const kept = odd.orphans
    ? transcript.filter(
        (row) => !(row.role === 'assistant' && row.toolCalls?.length),
      )
    : transcript
  const empty: ModelMessage = { role: 'assistant', content: null }
  const rows = odd.emptyAssistant
    ? [...kept.slice(0, 1), empty, ...kept.slice(1)]
    : kept
  const firstId = rows[0]?.id
  // The assistant row that opens a turn, and the segments named after it.
  let opener: string | undefined
  let segments = 0
  return rows.map((row) => {
    const copy: ModelMessage = { ...row }
    if (row.role === 'user') opener = undefined
    if (odd.ids === 'dropped') delete copy.id
    if (odd.ids === 'repeated' && firstId !== undefined) copy.id = firstId
    if (odd.ids === 'segments' && row.role === 'assistant') {
      if (opener === undefined) {
        opener = row.id
        segments = 0
      } else copy.id = `${opener}-segment-${++segments}`
    }
    if (odd.nullToolContent && copy.role === 'tool') copy.content = null
    if (odd.emptyThinking && copy.role === 'assistant')
      copy.thinking = copy.thinking?.length
        ? [...copy.thinking, { content: '' }]
        : []
    // A valid map of the row's blocks: its text, then each thinking entry.
    const content = typeof copy.content === 'string' ? copy.content : ''
    if (odd.blockOrder && copy.structuredOutput !== undefined && content !== '')
      copy.blockOrder = [
        { type: 'text', length: content.length },
        ...(copy.thinking ?? []).map((_, index) => ({
          type: 'thinking' as const,
          index,
        })),
      ]
    return copy
  })
}

/** The transcript with junk in the stored `uiResources` of the assistant row
 * that owns the first server call: a transcript `chat()` did not write. */
function withJunk(transcript: Array<ModelMessage>, { stored }: Junk) {
  return transcript.map((m) => {
    if (!m.toolCalls?.some((c) => c.id === serverCallId(0, 0))) return m
    const own: unknown = m.metadata?.tanstack?.uiResources
    const uiResources = Array.isArray(stored)
      ? [...(Array.isArray(own) ? own : []), ...stored.map(storedEntry)]
      : stored
    return {
      ...m,
      metadata: {
        ...m.metadata,
        tanstack: { ...m.metadata?.tanstack, uiResources },
      },
    }
  })
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

export type Chat = Array<{
  id: string
  role: string
  metadata?: { tanstack?: Record<string, unknown> }
  parts: Array<{
    type: string
    id?: string
    output?: unknown
    metadata?: { tanstack?: Record<string, unknown> }
    [k: string]: unknown
  }>
  [k: string]: unknown
}>

export const seen = (
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
) => observations.find((o) => o.checkpoint === checkpoint)

/** Setup: the run itself must not fail, or no law can be judged. */
export function setupFailure(
  observations: ReadonlyArray<Observation>,
  law: string,
  expected: Expected,
): Verdict | undefined {
  return differs(
    'run errors',
    law,
    seen(observations, 'run errors')?.value,
    expected.runErrors,
    'the chat() run failed other than planned',
  )
}

/**
 * The shared histories. The crowded chat (1001 messages named after one id)
 * is a boundary of message naming, and every law that reads a chat reads all
 * of its messages, so only the laws on message ids run its constructed
 * history (`withCrowdedChat`); the others measure it when the random campaign
 * draws one, and state so in their limits (`CROWDED_CHAT_LIMIT`).
 */
const CROWDED = STATES[41]
/** A user message with no parts: only the user-content law runs it. */
const NO_PARTS = STATES[71]
/** A user message with an empty text part beside another part: only the
 * user-content law runs it. */
const EMPTY_BESIDE = STATES[81]
/** Middleware that ends the run after the resumed tools: only reload
 * equals live runs it. */
const STOPS_AFTER_RESUME = STATES[72]
/** A harness child before its call's output: only the harness-child law
 * runs it. */
const HARNESS_FIRST = STATES[73]
/** An older store's rows: only the denied-row law runs them. */
const OLD_ROWS = STATES[74]
/** A client call beside the gate answered in a later request: only reload
 * equals live runs it. */
const ASIDE_LATER = STATES[75]
/** A stray row in the store's rows: only the denied-row law runs it. */
const STRAY_ROW = STATES[76]
/** A late snapshot after the run: only the stream-end law runs it. */
const LATE_SNAPSHOT = STATES[77]
/** A stream end that comes twice: only the stream-end law runs it. */
const REPLAYED_END = STATES[78]
/** A blank answer to a later message: only the stream-end law runs it. */
const BLANK_TURN = STATES[79]
/** The chat reopens before a blank answer, one state for each way it
 * loads: only the stream-end law runs them. */
const REOPENED = [STATES[82], STATES[83], STATES[84]] as const
/** The states only one law's own histories enter. */
const ONE_LAW_STATES: ReadonlyArray<string> = [
  NO_PARTS,
  EMPTY_BESIDE,
  STOPS_AFTER_RESUME,
  HARNESS_FIRST,
  OLD_ROWS,
  ASIDE_LATER,
  STRAY_ROW,
  LATE_SNAPSHOT,
  REPLAYED_END,
  BLANK_TURN,
  ...REOPENED,
]

const history$ = {
  arbitrary: history,
  states: STATES.filter(
    (state) => state !== CROWDED && !ONE_LAW_STATES.includes(state),
  ),
  measured: [CROWDED, ...ONE_LAW_STATES],
  runs: 40,
  fixedSeeds: [20261112],
  constructed: constructed.filter((c) => !c.name.startsWith('more than 1000')),
}
/** The user-content law's own history: a user message with no parts. */
export const noPartsUser = {
  name: 'a user message with no parts',
  enters: [NO_PARTS],
  build: (g: History): History => ({
    ...g,
    user: [],
    ending: { ...g.ending, fails: false },
  }),
}

/** The user-content law's own history: an empty text part before a text
 * part, so the model gets one string. */
export const emptyTextUser = {
  name: 'a user message with an empty text part before a text part',
  enters: [EMPTY_BESIDE],
  build: (g: History): History => ({
    ...g,
    user: [EMPTY_TEXT, TEXT_PART],
    ending: { ...g.ending, fails: false },
  }),
}

/** The limit of every law that does not run the crowded chat's constructed
 * history. */
export const CROWDED_CHAT_LIMIT =
  'The chat of more than 1000 messages named after one id is a required state only of the two laws on message ids (reload equals live, message ids); here no constructed history enters it, and the random campaign draws it only by chance. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: a stated limit, since that history exists to test id numbering.'

/** The shared histories with the crowded chat, for the laws on message ids. */
export const withCrowdedChat = {
  ...history$,
  states: STATES.filter((state) => !ONE_LAW_STATES.includes(state)),
  measured: [...ONE_LAW_STATES],
  constructed,
}

/** The histories of the harness-child law: also a harness child that the
 * adapter passes through before its call's own output (decision,
 * 2026-12-21). */
export const withHarnessFirst = {
  ...history$,
  arbitrary: historyWithHarnessFirst,
  states: [...history$.states, HARNESS_FIRST],
  measured: history$.measured.filter((state) => state !== HARNESS_FIRST),
  constructed: [
    ...history$.constructed,
    {
      // The call's blank text names the message after the card started.
      name: 'a harness child before a blank answer',
      enters: [STATES[13], STATES[40], HARNESS_FIRST],
      build: (g: History): History => ({
        ...g,
        rounds: [],
        ending: { ...plainAnswer, text: ' ' },
        harnessChild: 'text',
        harnessFirst: true,
        plainIds: false,
        approval: null,
        takeover: null,
      }),
    },
    {
      // The call's first tool call names the message: it names no parent.
      name: 'a harness child before a client call with no parent',
      enters: [STATES[40], HARNESS_FIRST],
      build: (g: History): History => ({
        ...g,
        rounds: [],
        ending: {
          ...plainAnswer,
          text: null,
          clientCalls: [{ input: {}, value: 'x' }],
          answered: false,
        },
        harnessChild: 'text',
        harnessFirst: true,
        plainIds: true,
        approval: null,
        takeover: null,
      }),
    },
    {
      // The call's thinking joins the message the card opened.
      name: 'a harness child before thinking and a tool round',
      enters: [STATES[40], HARNESS_FIRST],
      build: (g: History): History => ({
        ...g,
        rounds: [{ ...answered, thinking: 'hmm' }],
        ending: plainAnswer,
        harnessChild: 'text',
        harnessFirst: true,
        plainIds: false,
        approval: null,
        takeover: null,
      }),
    },
  ],
}

/** The histories of the denied-row law: the stores that keep the chat that
 * answers the gate, also an older store whose rows have no reply marks and
 * whose request sends the denial as a resume entry (decision, 2026-12-21). */
export const withOldRows = {
  ...enteringOnly('a store keeps the chat that answers the gate'),
  arbitrary: historyWithOldRows,
  states: ['a store keeps the chat that answers the gate', OLD_ROWS, STRAY_ROW],
  measured: STATES.filter(
    (state) =>
      state !== 'a store keeps the chat that answers the gate' &&
      state !== OLD_ROWS &&
      state !== STRAY_ROW,
  ),
  constructed: [
    ...enteringOnly('a store keeps the chat that answers the gate').constructed,
    // A row of another role that carries the gate call's id is no answer
    // and no result of that call (decision, 2026-12-21, twentieth round).
    ...(['plain', 'reply', 'answer'] as const).map((stray, n) => ({
      name: `a store keeps a stray row before the denial of the gate ${n + 1}`,
      enters: [STRAY_ROW],
      build: (g: History): History => ({
        ...g,
        rounds: [answered],
        ending: { ...g.ending, fails: false },
        approval: {
          decision: 'denied',
          value: 'ran',
          via: 'messages',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
        storedChat: true,
        oldRows: false,
        strayRow: stray,
      }),
    })),
    {
      // A denied client gate waits at the boundary pause beside the client's
      // call; the boundary writes its denied result (decision, 2026-12-21,
      // twenty-first round).
      name: 'a store keeps the chat that denies the client gate beside a later client call',
      enters: ['a store keeps the chat that answers the gate'],
      build: (g: History): History => ({
        ...g,
        rounds: [answered],
        ending: { ...g.ending, fails: false },
        approval: {
          decision: 'denied',
          value: 'ran',
          via: 'messages',
          afterRound: false,
          tool: 'client',
          aside: 'client later',
          clientRuns: true,
        },
        storedChat: true,
        oldRows: false,
        strayRow: 'none',
      }),
    },
    ...(['server', 'client'] as const).map((tool, n) => ({
      name: `an older store keeps the chat that denies the gate ${n + 1}`,
      enters: [OLD_ROWS],
      build: (g: History): History => ({
        ...g,
        rounds: [answered],
        ending: { ...g.ending, fails: false },
        approval: {
          decision: 'denied',
          value: 'ran',
          via: 'resume',
          afterRound: false,
          tool,
          aside: 'none',
          clientRuns: true,
        },
        storedChat: true,
        oldRows: true,
      }),
    })),
  ],
}

/** The id of the message of the model call that passed the harness child
 * through, where the plan names it: a run with no gate, no takeover and no
 * rounds, whose call sends text with the ids it names. */
export function harnessCallMessageId(plan: History): string | undefined {
  const run = effective(plan)
  if (
    !hasHarnessChild(plan) ||
    plan.plainIds ||
    plan.approval !== null ||
    plan.takeover !== null ||
    run.rounds.length > 0 ||
    run.ending.structured?.native === true ||
    run.ending.text === null
  )
    return undefined
  return 'run-1-text-1'
}

/** The histories of the stream-end law: also a late snapshot after the
 * run, and the stream end of a request that middleware ends, twice
 * (decision, 2026-12-21, twenty-first round). */
export const withStreamEnds = {
  ...history$,
  arbitrary: historyWithStreamEnds,
  states: [
    ...STATES.filter(
      (state) => state !== CROWDED && !ONE_LAW_STATES.includes(state),
    ),
    LATE_SNAPSHOT,
    REPLAYED_END,
    BLANK_TURN,
    ...REOPENED,
  ],
  measured: [
    CROWDED,
    ...ONE_LAW_STATES.filter(
      (state) =>
        state !== LATE_SNAPSHOT &&
        state !== REPLAYED_END &&
        state !== BLANK_TURN &&
        !(REOPENED as ReadonlyArray<string>).includes(state),
    ),
  ],
  constructed: [
    ...history$.constructed.map((c) => ({
      ...c,
      build: (g: History): History => ({
        ...c.build(g),
        lateSnapshot: false,
        replaysEnd: false,
        blankTurn: false,
        reopens: 'no',
      }),
    })),
    {
      name: 'a late snapshot after the run, then the stream ends',
      enters: [LATE_SNAPSHOT],
      build: (g: History): History => ({
        ...g,
        ending: { ...g.ending, fails: false },
        lateSnapshot: true,
      }),
    },
    {
      name: 'the user sends another message and the model answers blank',
      enters: [BLANK_TURN],
      build: (g: History): History => ({
        ...g,
        ending: plainAnswer,
        approval: null,
        harnessChild: 'none',
        lateSnapshot: false,
        replaysEnd: false,
        blankTurn: true,
        reopens: 'no',
      }),
    },
    {
      name: 'the chat reopens from initialMessages, then the model answers blank',
      enters: [BLANK_TURN, REOPENED[0]],
      build: (g: History): History => ({
        ...g,
        ending: plainAnswer,
        approval: null,
        harnessChild: 'none',
        lateSnapshot: false,
        replaysEnd: false,
        blankTurn: true,
        reopens: 'initialMessages',
      }),
    },
    {
      name: 'the chat reopens through setMessages, then the model answers blank',
      enters: [BLANK_TURN, REOPENED[1]],
      build: (g: History): History => ({
        ...g,
        ending: plainAnswer,
        approval: null,
        harnessChild: 'none',
        lateSnapshot: false,
        replaysEnd: false,
        blankTurn: true,
        reopens: 'setMessages',
      }),
    },
    {
      name: 'the chat reopens as an older page, then the model answers blank',
      enters: [BLANK_TURN, REOPENED[2]],
      build: (g: History): History => ({
        ...g,
        ending: plainAnswer,
        approval: null,
        harnessChild: 'none',
        lateSnapshot: false,
        replaysEnd: false,
        blankTurn: true,
        reopens: 'prependMessages',
      }),
    },
    {
      name: 'the stream end of a request that middleware ends comes twice',
      enters: [REPLAYED_END],
      build: (g: History): History => ({
        ...g,
        rounds: [answered],
        ending: { ...g.ending, fails: false },
        stopsAfterResume: true,
        replaysEnd: true,
        approval: {
          decision: 'approved',
          value: 'ran',
          via: 'resume',
          afterRound: false,
          tool: 'server',
          aside: 'none',
          clientRuns: true,
        },
      }),
    },
  ],
}

/** The histories of reload equals live: the crowded chat, and middleware
 * that ends the request that answers a server gate after the gate's result
 * (decision, 2026-12-21). */
export const withStopAfterResume = {
  ...withCrowdedChat,
  arbitrary: historyStoppingAfterResume,
  states: STATES.filter(
    (state) =>
      !ONE_LAW_STATES.includes(state) ||
      state === STOPS_AFTER_RESUME ||
      state === ASIDE_LATER,
  ),
  measured: ONE_LAW_STATES.filter(
    (state) => state !== STOPS_AFTER_RESUME && state !== ASIDE_LATER,
  ),
  constructed: [
    ...constructed,
    ...(
      [
        ['approved', 'resume', 'none'],
        ['denied', 'messages', 'client after'],
        ['cancelled', 'resume', 'server before'],
      ] as const
    ).map(([decision, via, aside], n) => ({
      name: `middleware ends the run after the gate's result ${n + 1}`,
      enters: [STOPS_AFTER_RESUME],
      build: (g: History): History => ({
        ...g,
        rounds: [answered],
        ending: { ...g.ending, fails: false },
        stopsAfterResume: true,
        approval: {
          decision,
          value: 'ran',
          via,
          afterRound: false,
          tool: 'server',
          aside,
          clientRuns: true,
        },
      }),
    })),
    // The client answers its call beside the gate in the request after the
    // approval (decision, 2026-12-21).
    ...(
      [
        ['approved', 'server'],
        ['denied', 'server'],
        ['approved', 'client'],
        // A denied client gate waits at the boundary pause beside the
        // client's call (decision, 2026-12-21, twenty-first round).
        ['denied', 'client'],
      ] as const
    ).map(([decision, tool], n) => ({
      name: `the client answers a call beside the gate later ${n + 1}`,
      enters: [ASIDE_LATER],
      build: (g: History): History => ({
        ...g,
        rounds: [answered],
        ending: { ...g.ending, fails: false },
        stopsAfterResume: false,
        approval: {
          decision,
          value: 'ran',
          via: 'messages',
          afterRound: false,
          tool,
          aside: 'client later',
          clientRuns: true,
        },
      }),
    })),
  ],
}

/**
 * The shared grammar for a law whose premise only some states reach: the
 * constructed histories that enter them, and the random campaign over the
 * whole grammar, which measures every other state.
 */
export function enteringOnly(...wanted: Array<(typeof STATES)[number]>) {
  const isWanted = (state: string) => wanted.some((w) => w === state)
  return {
    ...history$,
    states: wanted,
    measured: STATES.filter((state) => !isWanted(state)),
    constructed: constructed.flatMap((c) =>
      c.enters.some(isWanted)
        ? [{ ...c, enters: c.enters.filter(isWanted) }]
        : [],
    ),
  }
}

/** The states of a stored approval reply. */
export const REPLY_STATES = [STATES[62], STATES[63]] as const

export const shared = {
  histories: history$,
  model,
  driver,
  reached: (plan: History) => reachedStates(plan),
}

/** A driver that records only the named checkpoints, and skips the reloads
 * and encodings of the others: no law pays for an observation it never
 * reads. */
export function recordingOnly(
  checkpoints: ReadonlyArray<string>,
  run: (
    plan: History,
    observe: (checkpoint: string, value: unknown) => void,
    reads: Reads,
  ) => Promise<void>,
) {
  const keep = new Set(checkpoints)
  const reads: Reads = (...named) => named.some((c) => keep.has(c))
  return (
    plan: History,
    observe: (checkpoint: string, value: unknown) => void,
  ) =>
    run(
      plan,
      (checkpoint, value) => {
        if (keep.has(checkpoint)) observe(checkpoint, value)
      },
      reads,
    )
}

/** The shared histories and model, with a driver that records only the
 * checkpoints a law reads. */
export const reading = (...checkpoints: Array<string>) => ({
  ...shared,
  driver: recordingOnly(checkpoints, (plan, observe, reads) =>
    drive(plan, observe, { times: false, reads }),
  ),
})

/** Tool call id → the ui-resource parts that name it, in chat order. */
export function uiPartsOf(messages: Chat) {
  const byCall: Record<string, Array<unknown>> = {}
  for (const part of messages.flatMap((m) => m.parts)) {
    if (part.type !== 'ui-resource') continue
    ;(byCall[String(part.toolCallId)] ??= []).push(part)
  }
  return byCall
}
