/**
 * This oracle owns the promise that a reloaded chat is the chat the user saw
 * live: `modelMessagesToUIMessages` over the transcript the server stores
 * gives the same `UIMessage[]` that `StreamProcessor` built from the stream,
 * each tool-call part's `output` is the value the tool returned, and each
 * MCP Apps widget shows once. It owns the reload in `messages.ts`, the
 * tool-output, ui-resource and stream-end paths in `processor.ts`, and the
 * transcript rows `chat()` writes at the end of a run (`index.ts`).
 *
 * ```ts
 * // a tool returns '42'
 * part.output                                   // → '42' (live)
 * modelMessagesToUIMessages(transcript)         // → the live chat
 * part.output                                   // → '42' (after reload)
 * modelMessagesToUIMessages(convertMessagesToModelMessages(reloaded)) // → reloaded
 * modelMessagesToUIMessages(transcript)         // → returns, never throws
 * ctx.emitCustomEvent('ui-resource', value)     // → one part per key; none when malformed
 * modelMessagesToUIMessages(withJunkUiResources) // → only the valid stored parts
 * processor.processChunk(foreignUiResource)        // → on the owner, else the active message, once per key
 * chat({ outputSchema, stream: true })          // → RUN_STARTED first; one STEP_STARTED … STEP_FINISHED per model call
 * new StreamProcessor({ events })               // → onMessagesChange only on a change; onStreamEnd gets the last shown assistant message
 * onFinish(ctx) → ctx.messages                  // → no empty thinking list; each assistant row: the time its call started
 * modelMessagesToUIMessages(oddTranscript)      // → returns; ids unique, stable; every row's content shows
 * addToolApprovalResponse(id, false), next request // → after reload: the same part.approval
 * processor.addUserMessage(text, id, undefined, 'Dana') // → name 'Dana', live and after reload
 * modelMessagesToUIMessages(JSON.parse(JSON.stringify(transcript))) // → each stored time: the same Date
 * modelMessagesToUIMessages(withCreatedAt('not-a-date'))            // → no createdAt
 * ```
 *
 * Why does a tool that returns the string `'42'` show the number `42`? The
 * wire's `TOOL_CALL_RESULT.content` and a stored `role: 'tool'` message both
 * hold the result as one string, and `normalizeToolResult` writes the string
 * `'42'` and the number `42` as the same text. A reader that parses the
 * content as JSON cannot tell them apart, so every string result that is
 * also JSON text (`'42'`, `'true'`, `'null'`, `'"x"'`, `'[1]'`, `'{"a":1}'`)
 * changes type. A tool value with `pendingExecution: true` is the same trap:
 * it is a normal output, not an approval reply.
 *
 * Three moving parts make the promise hard. The live chat is built from
 * events by `StreamProcessor`. The transcript is the server's own
 * `ModelMessage[]`: `ctx.messages` at the end of a `chat()` run, or, after
 * the client answers a client tool, the client's chat converted by
 * `convertMessagesToModelMessages`, which `chat()` stores as its messages
 * on the next request. The reload is `modelMessagesToUIMessages` over that
 * transcript.
 *
 * Reload equals live: for every `chat()` run (text or multimodal user
 * content with an optional sender name, thinking, text, server tools that
 * succeed or throw and emit ui-resources, over one to three model calls,
 * optionally after a call whose approval the user gave, denied or cancelled
 * in the request before, and ending in client tool calls that the client
 * answers, or in a structured output when the run has an `outputSchema`),
 * the reload equals the live chat. The stored tool row keeps the approval,
 * so the reload rebuilds the call's `approval` (decision, 2026-12-17).
 * `ModelMessage.id` documents that "a hydrated message keeps the same
 * identity as its live stream"; the whole message is decision by Alem Tuzlak
 * (GitHub AlemTuzlak), 2026-11-12. The comparison leaves out `createdAt`,
 * and these live-only hints, by the same decision: `metadata.tanstack.model`
 * and `metadata.tanstack.index` on tool-call parts, `metadata.tanstack.index`
 * on assistant messages, and `metadata.tanstack.state: 'output-error'` on a
 * failed tool result. A thinking part has no `stepId` (decision, 2026-11-13).
 * Parts are the source of truth: `metadata.tanstack.uiResources` and
 * `.structuredOutput` do not stay on a message once they are parts
 * (decision, 2026-12-15). Tool output keeps its value and type: for every
 * JSON value a tool returns, ContentPart arrays included, `part.output`
 * deep-equals it, live, in the chat shown when the result arrives, and after
 * reload, for server and client tools (`docs/tools/client-tools.md`, "typed
 * `part.input` and `part.output`"; decisions 2026-11-13 and 2026-12-15). A
 * second reload changes nothing. The reload never throws on a transcript
 * that `chat()` wrote. A ui-resource emission shows as one part per key
 * (tool call id, tool name, uri) when it has the `UIResourcePart` shape of
 * `docs/mcp/apps.md`, and never when it is malformed, live and after reload.
 * Stored junk in `uiResources` (a transcript `chat()` did not write) gives
 * only the valid parts, leaves the rest of the chat, and never throws
 * (decisions by Alem Tuzlak, GitHub AlemTuzlak, 2026-12-15). On a foreign
 * AG-UI stream, where nothing stamps or maps the tool call id, a ui-resource
 * attaches to the message that owns its tool call, else to the active
 * assistant message, once per key; with no message it is dropped with a
 * warning (decision, 2026-12-15). Each model call that sends output is one
 * AG-UI step: the stream starts with its one `RUN_STARTED`, and
 * `STEP_STARTED` / `STEP_FINISHED` (same name, the call's finish reason)
 * wrap the call's model events; `StreamProcessor` seals an assistant message
 * at `STEP_FINISHED`, so a later call's thinking or structured output opens
 * its own message; chat() drops the step events an adapter sends itself
 * (decisions, 2026-12-15 and 2026-12-16). The stream end reports the chat
 * the user sees: `onMessagesChange` fires only when the messages changed,
 * and `onStreamEnd` fires exactly once with the last assistant message the
 * chat shows (never a dropped blank one) whenever it shows one, also when
 * the last model call fails (decision, 2026-12-16). A message that no text
 * or tool-call parent names takes the id of its first reasoning message or
 * tool call (without a redacted marker, numbered when taken), live and
 * stored. No stored row has an empty `thinking` list (decision, 2026-12-16).
 * Each stored assistant row has the time its model call started, the
 * structured-output row too; a thinking-only answer that holds the
 * structured output after it keeps the time of its own call (decisions,
 * 2026-12-17 and 2026-12-15). A whitespace-only assistant answer never
 * shows, live, at the end or after reload (`isWhitespaceOnlyMessage`;
 * decision, 2026-12-15). Every reload gives each message an id of its own,
 * the same on a second reload, with no promise on its form; it never throws
 * on the odd shapes of a store that chat() did not write: tool rows without
 * their assistant row, an empty assistant row, rows without ids or all with
 * one id, null tool content, empty thinking (decisions, 2026-12-15). On
 * those shapes each stored row's content shows, and assistant rows that
 * share a stored id with no user row between are one message (decision,
 * 2026-12-17).
 * A stored `createdAt` that is a time (a valid `Date`, or the ISO-8601 text
 * JSON writes for one) comes back as a `Date` of the same instant on the
 * message its row became, or on a tool row's tool-result part, in process,
 * after a JSON round trip and on the second reload (`ModelMessage.createdAt`:
 * converters "preserve it across persist → hydrate round-trips"); one that
 * is an Invalid Date, text that does not parse, `null` or a number is
 * dropped, with no epoch-ms reading (decisions, 2026-12-15).
 *
 * The model reads the plan: the planned tool values are the expected
 * outputs, and the valid emissions, first per key, are the expected parts.
 * Reload equality, the second reload and the junk reload are relations
 * between production results; calibrations show each one rejects a changed
 * chat. The driver runs the real `chat()` with `fakeText`, wrapped to act as
 * the OpenAI, Anthropic and Gemini adapters do: `parentMessageId` on
 * `TOOL_CALL_START`, and a new message id for each model call. The wrapper
 * also sends a thinking signature, a redacted thinking block, and text after
 * the tool calls (so `chat()` stores a block order). A run that ends on
 * client calls ends with a `MESSAGES_SNAPSHOT`, so the live chat then comes
 * from the snapshot path; a plain answer keeps a live chat built from events
 * alone. A structured output comes from the adapter's own stream (with
 * optional reasoning, as OpenAI sends it) or from chat()'s fallback around
 * `adapter.structuredOutput`; Math.random counts, so the ids chat() makes up
 * repeat. The clock moves one second at the start of each model call and
 * half a second when a streamed call ends, so each stored message has a time
 * of its own and a time read after a call is not its start; the request
 * sends the prompt with the time the client gave it. Math.random steps by
 * the golden ratio, so no two ids a run makes up are alike. A history can
 * also reload the transcript in odd shapes, and reload that again. The createdAt laws also reload
 * the transcript kept as JSON, and as a store chat() did not write could
 * hold it: planned values written over its rows, with or without the
 * assistant rows that hold tool calls (so tool rows stand alone). They
 * record each createdAt with its type. Observations keep keys whose value
 * is `undefined`. Constructed histories reach each state in `STATES` and
 * `TIME_STATES`, each malformed emission and each kind of stored junk.
 *
 * Limits: the HTTP wire between client and server (`uiMessagesToWire`,
 * `chatParamsFromRequest`) is not exercised; the transcript goes in
 * process. Tool values are JSON values without `-0`, since JSON has no
 * `-0` (decision, 2026-11-12), and not the exact approval reply object,
 * which an unmarked row reads as a reply (decision, 2026-12-15). Only the
 * last model call of a run fails, and a failed run stores no transcript, so
 * the reload laws judge runs that finish. Loop stops come from
 * `maxIterations` and from an answer cut at the output limit. An approval
 * is one gate call before the plan. A failed structured output is not
 * generated. Stored junk
 * goes into the assistant row of the first server call only. Warnings are counted only on foreign streams.
 * The live `createdAt` is never compared: in an app the live chat stamps the
 * client clock and `chat()` the server clock. Text that parses as a date but
 * is not ISO-8601 is not generated.
 */
import fc from 'fast-check'
import { vi } from 'vitest'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { chat } from '../src/activities/chat/index'
import { defineAgent } from '../src/activities/chat/agents/define-agent'
import type { DefinedAgent } from '../src/activities/chat/agents/define-agent'
import { maxIterations } from '../src/activities/chat/agent-loop-strategies'
import type { AnyTextAdapter } from '../src/activities/chat/adapter'
import {
  convertMessagesToModelMessages,
  modelMessagesToUIMessages,
} from '../src/activities/chat/messages'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { uiMessagesToWire } from '../src/utilities/ag-ui-wire'
import { chatParamsFromRequestBody } from '../src/utilities/chat-params'
import { fakeText } from '../src/testing'
import type { FakeResponse } from '../src/testing'
import { EventType } from '../src/types'
import type {
  ContentPart,
  ModelMessage,
  RunAgentResumeItem,
  Tool,
  StreamChunk,
  ToolExecutionContext,
  UIMessage,
} from '../src/types'
import { REDACTED_THINKING_ID_PREFIX } from '../src/utilities/reasoning-encrypted-value'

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
type StoredTime =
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
  ids: 'kept' | 'dropped' | 'repeated'
  /** Tool rows hold null content. */
  nullToolContent: boolean
  /** Each assistant row holds an empty thinking entry, or an empty list. */
  emptyThinking: boolean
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
interface History {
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
   * subagentRunId (with or without thinking), SUBAGENT_FINISHED. */
  harnessChild: 'none' | 'text' | 'thinking'
  /** `agentLoopStrategy: maxIterations(rounds)`: the loop stops after the
   * server rounds, before the last agent call. */
  stopsAfterRounds: boolean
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
}
/**
 * One step of a foreign AG-UI stream (a server that is not `chat()`): a new
 * assistant message `a<n>` that may own tool call `c<n>`, or a ui-resource
 * event that names its own tool call id. `c0` and `c1` are mapped once
 * message 0 or 1 owns them; `f1` and `f2` are never mapped.
 */
type ForeignStep =
  | { kind: 'message'; call: boolean; late: boolean }
  | { kind: 'ui'; toolCallId: string; uri: string; broken: Broken | null }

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
    ),
    nullToolContent: fc.boolean(),
    emptyThinking: fc.boolean(),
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
)
const history: fc.Arbitrary<History> = fc.record({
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
      arbitrary: fc.constantFrom('text' as const, 'thinking' as const),
      weight: 1,
    },
  ),
  stopsAfterRounds: fc.boolean(),
  // Rare: a crowded chat makes every run slow.
  crowdedIds: fc.oneof(
    { arbitrary: fc.constant(false), weight: 99 },
    { arbitrary: fc.constant(true), weight: 1 },
  ),
  odd: oddShapes,
  approval: fc.option(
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
      }),
      fc.record({
        decision: fc.constant('cancelled' as const),
        value: toolValue,
        via: fc.constant('resume' as const),
        afterRound: fc.boolean(),
      }),
    ),
    { nil: null },
  ),
})

const serverCallId = (r: number, i: number) => `call-${r}-${i}`
const clientCallId = (i: number) => `ask-${i}`
/** The tool call that waits on the user's approval. */
const GATE_CALL = 'gate-0'
/** The server call of the round before the gate call. */
const PRE_CALL = 'pre-0'
/** The model calls of the first request of an approval history. */
const gateCalls = (plan: History) =>
  plan.approval === null ? 0 : plan.approval.afterRound ? 2 : 1
/** The chat reloads after the user answers, before any next request. */
const isUnsent = (plan: History) => plan.approval?.via === 'unsent'
/** chat() skips the agent loop: an outputSchema run with no tools. A run
 * with an approval has tools. */
const skipsAgentLoop = (plan: History) =>
  plan.approval === null &&
  plan.ending.structured?.withoutTools === true &&
  plan.rounds.length === 0 &&
  plan.ending.clientCalls.length === 0
/** A first model call runs and passes a child run through. */
const hasHarnessChild = (plan: History) =>
  plan.harnessChild !== 'none' &&
  !isUnsent(plan) &&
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
/** The tool calls of the round run (a cut answer's calls never run). */
const runsTools = (r: Round) => !r.cut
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
function effective(plan: History): History {
  // An answer the client never sent runs nothing of the plan.
  if (isUnsent(plan))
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
  const stop = roundsBeforeStop(plan)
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
const lastCallFails = (plan: History) =>
  plan.ending.fails && !skipsAgentLoop(plan) && !isUnsent(plan)
/** The last agent call runs: the run has an agent loop that does not stop
 * early. */
const endingRuns = (plan: History) =>
  !skipsAgentLoop(plan) && roundsBeforeStop(plan) === null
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
] as const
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
  if (!plan.ending.answered) states.push(STATES[6])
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
  if (plan.rounds.some((r) => r.cut)) states.push(STATES[37])
  if (roundsBeforeStop(planned) !== null && plan.rounds.at(-1)?.cut)
    states.push(STATES[38])
  return [...new Set(states)]
}

// The createdAt laws have states of their own.
const TIME_STATES = [
  'stored createdAt that is a time',
  'stored createdAt that is an Invalid Date',
  'stored createdAt text that does not parse',
  'stored createdAt that is null',
  'stored createdAt that is a number',
  'stored tool row with no assistant row before it',
] as const
/** A run that finishes stores the user's prompt with the time the request
 * sent; the first stored message takes the first rewritten time. A server
 * round that runs stores an assistant row with tool calls. */
function reachedTimeStates(plan: History): Array<string> {
  if (lastCallFails(plan)) return []
  const states: Array<string> = [TIME_STATES[0]]
  switch (plan.rewrite?.times[0]?.kind) {
    case 'invalid date':
      states.push(TIME_STATES[1])
      break
    case 'text':
      states.push(TIME_STATES[2])
      break
    case 'null':
      states.push(TIME_STATES[3])
      break
    case 'number':
      states.push(TIME_STATES[4])
      break
  }
  if (plan.rewrite?.orphans && effective(plan).rounds.some(runsTools))
    states.push(TIME_STATES[5])
  return states
}

const noBlocks: Blocks = {
  thinking: null,
  signature: null,
  redacted: null,
  text: null,
  after: null,
}
const answered: Round = {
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
      },
    }),
  },
  ...(
    [
      [
        STATES[53],
        { decision: 'approved', value: 'x', via: 'unsent', afterRound: false },
      ],
      [
        STATES[53],
        { decision: 'denied', value: 'x', via: 'unsent', afterRound: true },
      ],
      [
        STATES[54],
        { decision: 'approved', value: 7, via: 'messages', afterRound: true },
      ],
      [
        STATES[54],
        { decision: 'cancelled', value: 7, via: 'resume', afterRound: true },
      ],
      [
        STATES[49],
        { decision: 'approved', value: '42', via: 'resume', afterRound: false },
      ],
      [
        STATES[49],
        {
          decision: 'approved',
          value: { pendingExecution: true },
          via: 'messages',
          afterRound: false,
        },
      ],
      [
        STATES[50],
        {
          decision: 'denied',
          value: 'unused',
          via: 'resume',
          afterRound: false,
        },
      ],
      [
        STATES[51],
        {
          decision: 'cancelled',
          value: 'unused',
          via: 'resume',
          afterRound: false,
        },
      ],
      [
        STATES[50],
        {
          decision: 'denied',
          value: 'unused',
          via: 'messages',
          afterRound: false,
        },
      ],
      [
        STATES[49],
        {
          decision: 'approved',
          value: [IMAGE_URL],
          via: 'messages',
          afterRound: false,
        },
      ],
    ] satisfies Array<[string, Approval]>
  ).map(([state, approval], n) => ({
    name: `the user answers an approval ${n + 1}`,
    enters: [state],
    build: (g: History): History => ({
      ...g,
      rounds: [answered],
      ending: { ...g.ending, fails: false },
      approval,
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
    enters: [STATES[24], STATES[25], STATES[26]],
    build: (g: History): History => ({
      ...g,
      foreign: [
        foreignUi('f1', 'ui://a'),
        { kind: 'message', call: true, late: true },
        foreignUi('f1', 'ui://a'),
        foreignUi('f1', 'ui://a'),
        { kind: 'message', call: false, late: false },
        foreignUi('c0', 'ui://b'),
        foreignUi('f2', 'ui://b'),
        foreignUi('f1', 'ui://b', 'no mimeType'),
      ],
    }),
  },
]
/** The histories built to stop the loop early keep their rounds. */
const STOPS_EARLY: ReadonlySet<string> = new Set([
  'the loop stops after a server round',
  'the loop stops after a server round, then a structured output',
  'a cut tool turn, then an answer',
  'a cut tool turn stops the loop',
])
// Every other constructed history reaches its states through the last agent
// call, so its rounds run in full: none is cut, and the loop does not stop.
// Only the histories built to fail end with a failed call, so the reload laws
// and their calibrations judge the rest.
// Only the histories built with an approval have one, so each other history
// reaches its states in one request.
const withApproval = (c: { name: string }, built: History): History => ({
  ...built,
  approval: c.name.startsWith('the user answers an approval')
    ? built.approval
    : null,
})
const constructed = constructedHistories.map((c) =>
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

/** Shared histories whose stored rows the createdAt laws read most: tool
 * rows, a client-answered chat, structured-output rows. */
const TIME_SHARED: ReadonlySet<string> = new Set([
  'a server tool returns the string 42',
  'two server rounds',
  'the client answers with a JSON object string',
  'the chat reloads while a client call waits',
  'a native structured output with reasoning follows a server round',
  'thinking with no text before a structured output',
])
const timeConstructed = [
  ...constructed
    .filter((c) => TIME_SHARED.has(c.name))
    .map((c) => ({ ...c, enters: [TIME_STATES[0]] })),
  // The first stored message takes the first time; a time and a value that
  // is not one alternate over the messages after it.
  ...(
    [
      [TIME_STATES[1], [{ kind: 'invalid date' }, { kind: 'date' }]],
      [TIME_STATES[2], [{ kind: 'text', text: 'not-a-date' }, { kind: 'iso' }]],
      [
        TIME_STATES[2],
        [{ kind: 'text', text: '2026-13-45T00:00:00.000Z' }, { kind: 'kept' }],
      ],
      [TIME_STATES[3], [{ kind: 'null' }, { kind: 'kept' }]],
      [TIME_STATES[4], [{ kind: 'number', value: Date.UTC(2026, 0, 1) }]],
    ] satisfies Array<[string, Array<StoredTime>]>
  ).map(([state, times]) => ({
    name: `the stored messages get createdAt values: ${times.map((t) => t.kind).join(', ')}`,
    enters: [TIME_STATES[0], state],
    build: (g: History): History => ({
      ...g,
      approval: null,
      rounds: [answered],
      ending: { ...g.ending, fails: false },
      rewrite: { times, orphans: false },
    }),
  })),
  {
    name: 'the store lost the assistant row of a server round',
    enters: [TIME_STATES[0], TIME_STATES[5]],
    build: (g: History): History => ({
      ...g,
      approval: null,
      rounds: [answered],
      stopsAfterRounds: false,
      ending: { ...g.ending, fails: false },
      rewrite: { times: [{ kind: 'kept' }, { kind: 'iso' }], orphans: true },
    }),
  },
]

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

const JUNK_CALL = 'junk'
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

interface Expected {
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
    /** Message id → the model and response id of the call that made it. */
    calls: { [id: string]: { model: string; responseId: string } }
  }
  /** The finish reason of each model call that sends output, in order. */
  steps: Array<string>
  /** The errors the run reports: one when its last model call fails. */
  runErrors: Array<string>
  /** The model call of the structured output (counted from 1), or null when
   * none runs, and whether the last agent call's row holds it. */
  structured: { call: number; joined: boolean } | null
}

/** The model call of `blocks` sends at least one event. */
const sendsOutput = (end: Ending) =>
  end.thinking !== null ||
  end.redacted !== null ||
  end.text !== null ||
  end.after !== null ||
  end.clientCalls.length > 0

function model(planned: History): Expected {
  const plan = effective(planned)
  const { stored } = plan.junk ?? {}
  return {
    // Tool output keeps its value and type: the expected output of each call
    // is the value the plan has the tool return.
    outputs: [
      // The round before the gate returns 'ok'; an approved gate runs when
      // the next request resumes the run.
      ...(planned.approval?.afterRound ? [{ id: PRE_CALL, value: 'ok' }] : []),
      ...(planned.approval?.decision === 'approved' && !isUnsent(planned)
        ? [{ id: GATE_CALL, value: planned.approval.value }]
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
    steps: [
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
    } else if (step.broken === null) {
      const owner = owners.get(step.toolCallId)
      targets.push({ step, owner, active, target: owner ?? active })
    }
  }
  return targets
}

// A resource attaches to its target once per key (tool call id, tool name,
// uri); an event with no target is dropped with a warning.
const FOREIGN_RESPONSE = 'foreign-response'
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
  // RUN_FINISHED puts the call's model and response id on each message the
  // call made.
  const messages = steps.filter((step) => step.kind === 'message')
  const calls = Object.fromEntries(
    messages.map((_, n) => [
      `a${n}`,
      { model: 'foreign', responseId: FOREIGN_RESPONSE },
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
    skipsAgentLoop(plan) || roundsBeforeStop(plan) !== null ? [] : [plan.ending]
  return [
    // The first request: a server round when planned, then the gate call.
    ...(plan.approval?.afterRound
      ? [{ toolCalls: [{ id: PRE_CALL, name: 'echo', input: {} }] }]
      : []),
    ...(plan.approval
      ? [{ toolCalls: [{ id: GATE_CALL, name: 'guarded', input: {} }] }]
      : []),
    ...run.rounds.map((r, ri) =>
      step(
        r,
        r.calls.map((c, i) => ({
          id: serverCallId(ri, i),
          name: c.fails ? 'fail' : 'echo',
          input: c.input,
        })),
      ),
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
  ]
}

const CHILD = { subagentRunId: 'sa-1' }
const CHILD_TEXT = 'Child says hi.'
const CHILD_THINKING = 'Child thinks.'
/** The child's stop reason. No parent run in these histories stops so. */
const CHILD_STOP = 'aborted'
/** A child run as a harness adapter passes it through its own stream. */
function childRun(thinks: boolean, threadId: string | undefined) {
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
  const events: Array<StreamChunk> = [
    {
      ...at,
      type: EventType.SUBAGENT_STARTED,
      name: 'helper',
      description: 'Helps',
    },
    { ...at, ...run, type: EventType.RUN_STARTED },
    // The child's own model call is its own step.
    { ...at, type: EventType.STEP_STARTED, stepName: 'sa-step' },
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
    {
      ...at,
      type: EventType.STEP_FINISHED,
      stepName: 'sa-step',
      metadata: { tanstack: { finishReason: 'stop' } },
    },
    { ...at, ...run, type: EventType.RUN_FINISHED, finishReason: 'stop' },
    { ...at, type: EventType.SUBAGENT_FINISHED },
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
        yield* childRun(harnessChild === 'thinking', chatOptions.threadId)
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
        harnessChild !== 'none'
      )
        yield* childRun(harnessChild === 'thinking', options.threadId)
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
  // The clock moves when a streamed call ends, also when chat() stops
  // reading it early.
  const { chatStream, structuredOutputStream } = adapter
  adapter.chatStream = async function* (options) {
    try {
      yield* chatStream.call(this, options)
    } finally {
      tock()
    }
  }
  if (structuredOutputStream)
    adapter.structuredOutputStream = async function* (options) {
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

/**
 * Observations are data: Dates become ISO strings. A key whose value is
 * `undefined` stays, so `{ name: undefined }` and `{}` are different chats.
 */
const data = (value: unknown): unknown =>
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
const isApprovalAnswer = (row: {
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
  try {
    const json: Array<ModelMessage> = JSON.parse(JSON.stringify(transcript))
    observe('json reload times', timesOf(modelMessagesToUIMessages(json)))
  } catch (error) {
    observe('json reload error', errorText(error))
  }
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

/** Runs one history. With `times`, it also records the createdAt of each
 * stored row and of each reload, which only the createdAt laws read. */
async function drive(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
  { times }: { times: boolean },
) {
  const calls = new Map<string, ServerCall>([[PRE_CALL, serve([])]])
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
  ]
  const fake = fakeText()
  fake.setResponses(responses(plan))

  // A fixed user id, run id, a fake clock that starts at 0 and moves only at
  // each model call, and a Math.random that steps by the golden ratio (for
  // the ids chat() and the reload make up: no two draws of a run are alike)
  // keep two runs of one history equal.
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  let draw = 0
  const random = vi
    .spyOn(Math, 'random')
    .mockImplementation(() => (draw = (draw + 0.6180339887498949) % 1))
  try {
    await runAndReload(plan, observe, tools, fake, times)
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
const timeDriver = (
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
) => drive(plan, observe, { times: true })

async function runAndReload(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
  tools: Array<Tool>,
  fake: ReturnType<typeof fakeText>,
  times: boolean,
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
  const showUi = (id: string) => {
    shownUi[id] = uiPartsOf(data(shown ?? []) as Chat)[id] ?? []
  }
  // onMessagesChange fires only on a change; onStreamEnd gets the last
  // assistant message the chat shows.
  let shownText = ''
  let unchangedChanges = 0
  const streamEnds: Array<{ id: string; lastShown: string | undefined }> = []
  const processor = new StreamProcessor({
    events: {
      onMessagesChange: (messages) => {
        const json = JSON.stringify(data(messages))
        if (json === shownText) unchangedChanges++
        shownText = json
        shown = messages
      },
      onStreamEnd: (message) =>
        streamEnds.push({
          id: message.id,
          lastShown: shown?.findLast((m) => m.role === 'assistant')?.id,
        }),
    },
  })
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
  try {
    const options = {
      threadId: 'thread',
      runId: 'run-1',
      adapter: asRealAdapter(
        fake,
        [
          ...Array.from({ length: gateCalls(plan) }, () => noBlocks),
          ...plan.rounds,
          plan.ending,
        ],
        plan.ending.structured,
        plan.adapterSteps,
        plan.plainIds,
        plan.harnessChild,
        gateCalls(plan) + 1,
      ),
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
    // One request: the live chat takes its stream, then the stream ends.
    const request = async (overrides: {
      runId?: string
      parentRunId?: string
      messages?: Array<UIMessage>
      resume?: Array<RunAgentResumeItem>
      middleware?: []
    }) => {
      const run = { ...options, ...overrides }
      const stream = plan.ending.structured
        ? chat({ ...run, outputSchema: OUTPUT_SCHEMA, stream: true })
        : chat(run)
      for await (const chunk of stream) {
        if (chunk.type === 'RUN_ERROR') runErrors.push(chunk.message)
        const event = lifecycleEvent(chunk)
        if (
          event !== undefined &&
          !(event === 'output' && lifecycle.at(-1) === event)
        )
          lifecycle.push(event)
        processor.processChunk(chunk)
        if (chunk.type === 'TOOL_CALL_RESULT') showOutput(chunk.toolCallId)
        if (chunk.type === 'CUSTOM' && chunk.name === 'ui-resource')
          showUi(String(chunk.value?.toolCallId))
      }
      processor.finalizeStream()
    }
    const answerApproval = async ({ decision, via }: Approval) => {
      const gate = processor
        .getMessages()
        .flatMap((m) => m.parts)
        .find((p) => p.type === 'tool-call' && p.id === GATE_CALL)
      const interruptId =
        gate?.type === 'tool-call' ? (gate.approval?.id ?? '') : ''
      if (decision !== 'cancelled')
        processor.addToolApprovalResponse(interruptId, decision === 'approved')
      // The chat reloads before a next request, from the client's own chat.
      if (via === 'unsent') {
        transcript = convertMessagesToModelMessages(processor.getMessages())
        return
      }
      // Each request is a stream of its own, as ChatClient sends it.
      processor.prepareAssistantMessage()
      lifecycle.length = 0
      streamEnds.length = 0
      const answer = {
        runId: 'run-2',
        parentRunId: 'run-1',
        messages: processor.getMessages(),
      }
      await request(
        via === 'messages'
          ? answer
          : {
              ...answer,
              resume: [
                decision === 'cancelled'
                  ? { interruptId, status: 'cancelled' as const }
                  : {
                      interruptId,
                      status: 'resolved' as const,
                      payload: decision === 'approved',
                    },
              ],
            },
      )
    }
    if (plan.approval) {
      // The first request ends on the approval of the gate call. The user
      // answers it, and the next request resumes the run: the gate's result
      // belongs to a call of the run before.
      await request({ middleware: [] })
      await answerApproval(plan.approval)
    } else await request({})
    // The client answers its tool calls; the next request stores its chat.
    const end = effective(plan).ending
    if (end.answered && end.clientCalls.length > 0) {
      end.clientCalls.forEach((c, i) => {
        processor.addToolResult(clientCallId(i), c.value)
        showOutput(clientCallId(i))
      })
      transcript = convertMessagesToModelMessages(processor.getMessages())
    }
  } catch (error) {
    runErrors.push(errorText(error))
  }
  observe('run errors', runErrors)
  observe('stored transcript', data(transcript))
  observe('unchanged changes', unchangedChanges)
  observe('stream ends', streamEnds)
  observe('stream lifecycle', lifecycle)
  observe('live chat', data(processor.getMessages()))
  // The chat a UI shows is the last onMessagesChange payload.
  observe('shown chat', data(shown ?? []))
  observe('shown outputs', shownOutputs)
  observe('shown ui-resources', shownUi)
  if (times) observeStoredTimes(plan, transcript, observe)
  if (plan.odd && transcript.length > 0) {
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

  let reloaded
  try {
    reloaded = modelMessagesToUIMessages(transcript)
    observe('reload chat', data(reloaded))
    if (times) observe('reload times', timesOf(reloaded))
  } catch (error) {
    observe('reload error', errorText(error))
    return
  }
  try {
    const twice = modelMessagesToUIMessages(
      convertMessagesToModelMessages(reloaded),
    )
    observe('reload twice', data(twice))
    if (times) observe('reload twice times', timesOf(twice))
  } catch (error) {
    observe('reload error', errorText(error))
  }
  if (plan.junk && plan.rounds.length > 0) {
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
 * nothing for the rest (tool results, custom events).
 */
function lifecycleEvent(chunk: StreamChunk): string | undefined {
  // A child's events are the child's lifecycle, not the parent run's.
  if ('subagentRunId' in chunk && chunk.subagentRunId !== undefined)
    return undefined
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
      return MODEL_OUTPUT.has(chunk.type) ? 'output' : undefined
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
  const events = steps.flatMap((step): Array<StreamChunk> => {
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
    // A late start: the text arrives before TEXT_MESSAGE_START names it.
    return [
      ...(step.late ? [content, start] : [start, content]),
      { ...at, type: EventType.TEXT_MESSAGE_END, messageId },
      ...(step.call ? toolCall(`c${n}`, messageId) : []),
    ]
  })
  const warnings: Array<unknown> = []
  const warn = vi.spyOn(console, 'warn').mockImplementation((message) => {
    warnings.push(message)
  })
  try {
    const processor = new StreamProcessor()
    processor.addUserMessage('q', 'foreign-user')
    const run = { threadId: 'foreign', runId: 'foreign-run' }
    processor.processChunk({ ...at, ...run, type: EventType.RUN_STARTED })
    for (const event of events) processor.processChunk(event)
    // The call's model is on every event; its response id comes at the end.
    processor.processChunk({
      ...at,
      ...run,
      type: EventType.RUN_FINISHED,
      responseId: FOREIGN_RESPONSE,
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
  return rows.map((row) => {
    const copy: ModelMessage = { ...row }
    if (odd.ids === 'dropped') delete copy.id
    if (odd.ids === 'repeated' && firstId !== undefined) copy.id = firstId
    if (odd.nullToolContent && copy.role === 'tool') copy.content = null
    if (odd.emptyThinking && copy.role === 'assistant')
      copy.thinking = copy.thinking?.length
        ? [...copy.thinking, { content: '' }]
        : []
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

type Chat = Array<{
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

const seen = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((o) => o.checkpoint === checkpoint)

/** Setup: the run itself must not fail, or no law can be judged. */
function setupFailure(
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

/** Drop the live-only hints that the decision leaves out of the comparison. */
function withoutLiveOnlyHints(messages: Chat): unknown {
  const prune = (
    holder: { metadata?: { tanstack?: Record<string, unknown> } },
    keys: Array<string>,
  ) => {
    const tanstack = holder.metadata?.tanstack
    if (!tanstack) return
    for (const key of keys) {
      if (key === 'state' && tanstack.state !== 'output-error') continue
      delete tanstack[key]
    }
    if (Object.keys(tanstack).length === 0) delete holder.metadata!.tanstack
    if (Object.keys(holder.metadata!).length === 0) delete holder.metadata
  }
  // ai-persistence restores subagent cards; the transcript holds none.
  // Without its card, a message whose other parts are blank text is a blank
  // answer, which the reload does not show.
  const isOnlyCards = (message: Chat[number]) =>
    message.parts.some((part) => part.type === 'subagent') &&
    message.parts.every(
      (part) =>
        part.type === 'subagent' ||
        (part.type === 'text' && String(part.content).trim() === ''),
    )
  const copy = structuredClone(messages).filter((m) => !isOnlyCards(m))
  for (const message of copy)
    message.parts = message.parts.filter((part) => part.type !== 'subagent')
  for (const message of copy) {
    delete message.createdAt
    if (message.role === 'assistant') prune(message, ['index'])
    for (const part of message.parts) {
      delete part.createdAt
      if (part.type === 'tool-call') prune(part, ['model', 'index'])
      if (part.type === 'tool-result') prune(part, ['state'])
    }
  }
  return copy
}

const outputsOf = (messages: Chat) =>
  new Map(
    messages
      .flatMap((m) => m.parts)
      .filter((p) => p.type === 'tool-call')
      .map((p) => [p.id, p.output]),
  )

const RELOAD_EQUALS_LIVE = 'reload equals live'
const OUTPUT_KEEPS_TYPE = 'tool output keeps its value and type'
const SECOND_RELOAD = 'a second reload changes nothing'
const NO_THROW = 'reload never throws'

const history$ = {
  arbitrary: history,
  states: [...STATES],
  runs: 40,
  fixedSeeds: [20261112],
  constructed,
}

const shared = {
  histories: history$,
  model,
  driver,
  reached: (plan: History) => reachedStates(plan),
}

oracleProperty<History, Expected>({
  id: 'chat-reload/reload-equals-live',
  law: {
    statement:
      'For every chat() run, modelMessagesToUIMessages over the stored transcript equals the chat StreamProcessor built live, leaving out createdAt and the live-only hints (tool-call metadata.tanstack.model and .index, assistant metadata.tanstack.index, tool-result metadata.tanstack.state "output-error").',
    authority:
      'ModelMessage.id: "a hydrated message keeps the same identity as its live stream" (docs/reference/interfaces/ModelMessage.md). Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-11-12: the whole message survives the reload; the listed metadata hints are live-only. 2026-11-13: ThinkingPart has no stepId. 2026-12-15: the domain includes multimodal user content, ContentPart[] tool results, ui-resource emissions and structured-output (outputSchema) endings; message parts are the source of truth, so metadata.tanstack.uiResources and .structuredOutput do not stay on a message once they are parts.',
    limits:
      'In-process transcript, not the HTTP wire. A run whose last model call fails stores no transcript (chat() calls onError, not onFinish), so the reload laws judge runs that finish. No subagents or failed structured outputs. An approval is one gate call before the plan, answered in the next request.',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleUiResourceEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.finalizeStream',
    'src/activities/chat/stream/processor.ts#StreamProcessor.addToolResult',
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
    'src/activities/chat/index.ts#TextEngine.runStructuredFinalization',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, RELOAD_EQUALS_LIVE, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    const live = seen(observations, 'live chat')?.value as Chat
    const reload = seen(observations, 'reload chat')?.value as Chat | undefined
    if (!reload)
      return violation(
        'reload chat',
        'the reload produced no chat',
        RELOAD_EQUALS_LIVE,
      )
    return (
      differs(
        'shown chat',
        RELOAD_EQUALS_LIVE,
        seen(observations, 'shown chat')?.value,
        live,
        'the chat the UI shows at the end is not the live chat',
      ) ??
      differs(
        'reload chat',
        RELOAD_EQUALS_LIVE,
        withoutLiveOnlyHints(reload),
        withoutLiveOnlyHints(live),
        'the reloaded chat differs from the live chat',
      ) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'the UI misses the last change of the chat',
      law: RELOAD_EQUALS_LIVE,
      history: {
        constructed: 'tools set result metadata, then the model answers',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'shown chat'
            ? { ...o, value: (o.value as Chat).slice(0, -1) }
            : o,
        ),
    },
    {
      name: 'the reload loses the last part of a message',
      law: RELOAD_EQUALS_LIVE,
      history: { constructed: 'a server tool returns the string 42' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'reload chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m, i, all) =>
                  i === all.length - 1
                    ? { ...m, parts: m.parts.slice(0, -1) }
                    : m,
                ),
              }
            : o,
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'chat-reload/output-keeps-type',
  law: {
    statement:
      "For every JSON value a server or client tool returns, the tool-call part's output deep-equals that value, with the same type, in the live chat and after reload.",
    authority:
      'docs/tools/client-tools.md, "Show the tool call in your UI": a check on part.name "gives you typed part.input and part.output". Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-11-13: a server tool that returns a string keeps that string; chat() does not parse JSON text. 2026-12-15: a ContentPart[] result is in the domain, and a value with pendingExecution is a normal output (only the approval flow writes an approval reply).',
    limits:
      'JSON values without -0: decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-11-12, since JSON has no -0. The exact approval reply {"approved":true,"pendingExecution":true,"message":"User approved this action"} is left out: a row without the toolResultKind mark that holds exactly it reads as an approval reply (decision, 2026-12-15, so rows stored before the mark keep working).',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.addToolResult',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, OUTPUT_KEEPS_TYPE, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    for (const checkpoint of ['live chat', 'reload chat']) {
      const messages = seen(observations, checkpoint)?.value as Chat | undefined
      if (!messages)
        return violation(
          checkpoint,
          'no chat to read outputs from',
          OUTPUT_KEEPS_TYPE,
        )
      const outputs = outputsOf(messages)
      for (const { id, value } of expected.outputs) {
        const verdict = differs(
          checkpoint,
          OUTPUT_KEEPS_TYPE,
          outputs.get(id),
          value,
          `tool call ${id}: output differs from the value the tool returned`,
        )
        if (verdict) return verdict
      }
    }
    // Live also means at once: the chat shown right after the result came.
    const shown = seen(observations, 'shown outputs')?.value as
      | Record<string, unknown>
      | undefined
    for (const { id, value } of expected.outputs) {
      const verdict = differs(
        'shown outputs',
        OUTPUT_KEEPS_TYPE,
        shown?.[id],
        value,
        `tool call ${id}: the chat shown when the result came has another output`,
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'a string output arrives parsed',
      law: OUTPUT_KEEPS_TYPE,
      history: { constructed: 'a server tool returns the string 42' },
      corrupt: (trace, plan) => {
        const target = model(plan).outputs[0]
        if (!target) return undefined
        return trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: m.parts.map((p) =>
                    p.id === target.id
                      ? { ...p, output: { wrapped: target.value } }
                      : p,
                  ),
                })),
              }
            : o,
        )
      },
    },
    {
      // NaN and null write the same JSON text, so the check must compare types.
      name: 'a null answer shows as NaN',
      law: OUTPUT_KEEPS_TYPE,
      history: { constructed: 'the client answers null' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: m.parts.map((p) =>
                    p.id === clientCallId(0) ? { ...p, output: Number.NaN } : p,
                  ),
                })),
              }
            : o,
        ),
    },
    {
      name: 'the chat shows a tool output only later',
      law: OUTPUT_KEEPS_TYPE,
      history: {
        constructed: 'tools set result metadata, then the model answers',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'shown outputs' ? { ...o, value: {} } : o,
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'chat-reload/second-reload',
  law: {
    statement:
      'For every transcript chat() wrote, modelMessagesToUIMessages(convertMessagesToModelMessages(reloaded)) equals the reloaded chat.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-11-12: a second reload changes nothing.',
    limits: 'Same histories as reload equals live.',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, SECOND_RELOAD, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    const once = seen(observations, 'reload chat')?.value
    const twice = seen(observations, 'reload twice')?.value
    if (twice === undefined)
      return violation(
        'reload twice',
        'the second reload produced no chat',
        SECOND_RELOAD,
      )
    return (
      differs(
        'reload twice',
        SECOND_RELOAD,
        twice,
        once,
        'the second reload differs from the first',
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'the second reload drops a message',
      law: SECOND_RELOAD,
      history: { constructed: 'two server rounds' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'reload twice'
            ? { ...o, value: (o.value as Chat).slice(0, -1) }
            : o,
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'chat-reload/no-throw',
  law: {
    statement:
      'For every transcript chat() wrote, and for that transcript in the odd shapes of a store chat() did not write (tool rows without their assistant row, an assistant row with no parts, rows without ids or all with one id, null tool content, empty thinking), modelMessagesToUIMessages and a second reload return without throwing.',
    authority:
      'The reload path of @tanstack/ai-persistence (reconstruct.ts) calls it on every stored thread; its contract returns UIMessage[]. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: the domain includes transcripts chat() did not write, with orphan tool messages, assistant messages with no parts, repeated ids, null tool content and empty thinking; the reload never throws.',
    limits:
      'The odd shapes are made from transcripts chat() stored, one change of each kind at a time per row.',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, NO_THROW, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    const error =
      seen(observations, 'reload error') ??
      seen(observations, 'odd reload error')
    return error
      ? violation(
          error.checkpoint,
          `the reload threw: ${String(error.value)}`,
          NO_THROW,
        )
      : pass
  },
  calibrations: [
    {
      name: 'the reload throws',
      law: NO_THROW,
      history: { constructed: 'the chat reloads while a client call waits' },
      corrupt: (trace) => [
        ...trace,
        { checkpoint: 'reload error', value: 'TypeError: boom' },
      ],
    },
    {
      name: 'the reload of odd shapes throws',
      law: NO_THROW,
      history: { constructed: 'a store loses the tool-call rows and the ids' },
      corrupt: (trace) => [
        ...trace.filter((o) => !o.checkpoint.startsWith('odd reload')),
        { checkpoint: 'odd reload error', value: 'TypeError: boom' },
      ],
    },
  ],
})

const BLANK = 'a whitespace-only assistant answer is never shown'
/** An assistant message whose parts are all whitespace-only text. */
const isBlankAnswer = (message: Chat[number]) =>
  message.role === 'assistant' &&
  message.parts.length > 0 &&
  message.parts.every(
    (part) => part.type === 'text' && String(part.content).trim() === '',
  )

oracleProperty<History, Expected>({
  id: 'chat-reload/blank-answer',
  law: {
    statement:
      'For every chat() run that finishes, no assistant message whose parts are only whitespace text shows in the live chat, in the chat the UI shows at the end, after reload, or after a second reload.',
    authority:
      'isWhitespaceOnlyMessage (src/activities/chat/messages.ts): "StreamProcessor drops one at the end of a stream (some models, such as Gemini, answer only a newline during auto-continuation), so the reload drops it too." Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: a whitespace-only assistant answer is never shown, live or after reload.',
    limits:
      'A run whose last model call fails keeps its messages, so the UI can show the error state (finalizeStream), and stores no transcript; such runs are not judged.',
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.finalizeStream',
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, BLANK, expected)
    if (failed) return failed
    if (lastCallFails(plan)) return pass
    for (const checkpoint of [
      'live chat',
      'shown chat',
      'reload chat',
      'reload twice',
    ]) {
      const messages = seen(observations, checkpoint)?.value as Chat | undefined
      const shown = messages?.find(isBlankAnswer)
      if (shown)
        return violation(
          checkpoint,
          `assistant message ${shown.id} shows only whitespace text`,
          BLANK,
        )
    }
    return pass
  },
  calibrations: [
    {
      name: 'the reload shows a blank answer',
      law: BLANK,
      history: {
        constructed: 'the model answers a blank message with only blank text',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'reload chat'
            ? {
                ...o,
                value: [
                  ...(o.value as Chat),
                  {
                    id: 'blank',
                    role: 'assistant',
                    parts: [{ type: 'text', content: '\n' }],
                  },
                ],
              }
            : o,
        ),
    },
  ],
})

const ODD_ROWS = "every stored row's content shows in the reload"
const SAME_ID = 'consecutive assistant rows with one stored id are one message'

/** A stored row as the odd-shape laws read it. */
type StoredRow = {
  id?: string
  role: string
  content: unknown
  error?: string
  metadata?: Record<string, unknown>
  toolCalls?: Array<{ id: string }>
  toolCallId?: string
  thinking?: Array<{ content: string }>
  structuredOutput?: unknown
}
const textOf = (message: Chat[number]) =>
  message.parts
    .filter((part) => part.type === 'text')
    .map((part) => String(part.content))
    .join('')
/** The reloaded message that holds a tool call, by its id. */
const holderOfCall = (messages: Chat, id: string) =>
  messages.find((m) =>
    m.parts.some((part) => part.type === 'tool-call' && part.id === id),
  )

/**
 * What a stored row leaves in the reload: a user message with its content;
 * its tool calls, thinking, structured output and its text (when it is not
 * whitespace only, which no answer shows) on an assistant message; a tool
 * row's tool-result part. Undefined when it is all there.
 */
function lostContent(row: StoredRow, messages: Chat): string | undefined {
  const parts = messages.flatMap((m) => m.parts)
  if (row.role === 'user') {
    const users = messages.filter((m) => m.role === 'user')
    const shows =
      typeof row.content === 'string'
        ? users.some((m) => textOf(m) === row.content)
        : users.some(
            (m) => JSON.stringify(m.parts) === JSON.stringify(row.content),
          )
    return shows ? undefined : 'its user content'
  }
  // An approval answer shows as its call's approval, or as a result when
  // the store lost the call.
  const isApprovalShown = parts.some(
    (part) =>
      part.type === 'tool-call' &&
      part.id === row.toolCallId &&
      part.approval !== undefined,
  )
  if (row.role === 'tool' && isApprovalAnswer(row) && isApprovalShown)
    return undefined
  if (row.role === 'tool')
    return parts.some(
      (part) =>
        part.type === 'tool-result' && part.toolCallId === row.toolCallId,
    )
      ? undefined
      : `the result of ${String(row.toolCallId)}`
  const lostCall = row.toolCalls?.find(
    (call) => !holderOfCall(messages, call.id),
  )
  if (lostCall) return `tool call ${lostCall.id}`
  const lostThinking = row.thinking?.find(
    (t) =>
      t.content !== '' &&
      !parts.some(
        (part) => part.type === 'thinking' && part.content === t.content,
      ),
  )
  if (lostThinking) return 'its thinking'
  if (row.structuredOutput !== undefined)
    return parts.some((part) => part.type === 'structured-output')
      ? undefined
      : 'its structured output'
  const own = typeof row.content === 'string' ? row.content : ''
  const answers = messages
    .filter((m) => m.role === 'assistant')
    .map(textOf)
    .join('')
  return own.trim() === '' || answers.includes(own) ? undefined : 'its text'
}

/** The odd transcript and its reload, for a run that finishes. */
function oddReload(plan: History, observations: ReadonlyArray<Observation>) {
  if (lastCallFails(plan)) return undefined
  const rows = seen(observations, 'odd transcript')?.value as
    | Array<StoredRow>
    | undefined
  const messages = seen(observations, 'odd reload chat')?.value as
    | Chat
    | undefined
  return rows && messages ? { rows, messages } : undefined
}

oracleProperty<History, Expected>({
  id: 'chat-reload/odd-rows-show',
  law: {
    statement:
      "For every transcript in the odd shapes of a store chat() did not write, each stored row's content shows in the reload: a user row's content on a user message, an assistant row's tool calls, thinking, structured output and text on an assistant message, and a tool row's result as a tool-result part. Whitespace-only text is no answer, so it does not show.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: for odd stored transcripts, every stored row's content shows in the reload. 2026-12-15: the domain includes transcripts chat() did not write, with orphan tool messages, assistant messages with no parts, repeated ids, null tool content and empty thinking; a whitespace-only assistant answer is never shown.",
    limits:
      'The odd shapes are made from transcripts chat() stored. Text is found in the joined text of the assistant messages, so a row whose text another row repeats is not told apart.',
  },
  owns: ['src/activities/chat/messages.ts#modelMessagesToUIMessages'],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, ODD_ROWS, expected)
    if (failed) return failed
    const odd = oddReload(plan, observations)
    if (!odd) return pass
    for (const [n, row] of odd.rows.entries()) {
      const lost = lostContent(row, odd.messages)
      if (lost)
        return violation(
          'odd reload chat',
          `stored row ${n} (${row.role}) lost ${lost}`,
          ODD_ROWS,
        )
    }
    return pass
  },
  calibrations: [
    {
      name: 'the reload drops a tool row that stands alone',
      law: ODD_ROWS,
      history: { constructed: 'a store loses the tool-call rows and the ids' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'odd reload chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: m.parts.filter((part) => part.type !== 'tool-result'),
                })),
              }
            : o,
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'chat-reload/odd-same-id',
  law: {
    statement:
      'For every transcript in the odd shapes of a store chat() did not write, assistant rows that share a stored id, with no user row between them, show as one message.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: consecutive assistant rows that share a stored id show as one message. 2026-12-15: the domain includes transcripts chat() did not write, with repeated ids.',
    limits:
      'The check finds a row by its tool calls, so it judges rows that hold tool calls. Tool rows between assistant rows belong to the message before them.',
  },
  owns: ['src/activities/chat/messages.ts#modelMessagesToUIMessages'],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, SAME_ID, expected)
    if (failed) return failed
    const odd = oddReload(plan, observations)
    if (!odd) return pass
    let previous: StoredRow | undefined
    for (const row of odd.rows) {
      if (row.role === 'user') previous = undefined
      if (row.role !== 'assistant' || !row.toolCalls?.length) continue
      const isSameMessage =
        previous !== undefined && row.id !== undefined && previous.id === row.id
      if (isSameMessage) {
        const first = holderOfCall(odd.messages, previous!.toolCalls![0]!.id)
        const next = holderOfCall(odd.messages, row.toolCalls[0]!.id)
        if (first?.id !== next?.id)
          return violation(
            'odd reload chat',
            `rows with stored id ${String(row.id)} show as messages ${String(first?.id)} and ${String(next?.id)}`,
            SAME_ID,
          )
      }
      previous = row
    }
    return pass
  },
  calibrations: [
    {
      name: 'the reload splits a message at a repeated id',
      law: SAME_ID,
      history: { constructed: 'a store gives every row the same id' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'odd reload chat') return o
          // Move the second tool call into a message of its own.
          const messages = o.value as Chat
          const moved = serverCallId(1, 0)
          return {
            ...o,
            value: [
              ...messages.map((m) => ({
                ...m,
                parts: m.parts.filter((p) => p.id !== moved),
              })),
              {
                id: 'split',
                role: 'assistant',
                parts: messages
                  .flatMap((m) => m.parts)
                  .filter((p) => p.id === moved),
              },
            ],
          }
        }),
    },
  ],
})

const IDS = 'every reloaded message id is unique and stable'
/** Each reload beside its second reload, when the driver makes one. */
const ID_PAIRS = [
  ['reload chat', 'reload twice'],
  ['odd reload chat', 'odd reload twice'],
  ['junk reload chat', null],
] as const

oracleProperty<History, Expected>({
  id: 'chat-reload/message-ids',
  law: {
    statement:
      'For every reload of a stored transcript, every message has an id, no two messages share one, and a second reload gives the same ids in the same order. The id format is not promised.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: for every reload, every message id is unique and is stable across a second reload; no format promise. The domain includes transcripts chat() did not write (decision, 2026-12-15).',
    limits:
      'The stored junk reload has no second reload. The odd shapes are made from transcripts chat() stored.',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/messages.ts#convertMessagesToModelMessages',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, IDS, expected)
    if (failed) return failed
    if (lastCallFails(plan)) return pass
    for (const [once, twice] of ID_PAIRS) {
      const messages = seen(observations, once)?.value as Chat | undefined
      if (!messages) continue
      const ids: Array<unknown> = messages.map((m) => m.id)
      const missing = ids.findIndex((id) => typeof id !== 'string' || id === '')
      if (missing !== -1)
        return violation(once, `message ${missing} has no id`, IDS)
      const repeated = ids.find((id, i) => ids.indexOf(id) !== i)
      if (repeated !== undefined)
        return violation(once, `two messages have id ${String(repeated)}`, IDS)
      if (twice === null) continue
      const again = seen(observations, twice)?.value as Chat | undefined
      const verdict = differs(
        twice,
        IDS,
        again?.map((m) => m.id),
        ids,
        'the second reload changes the message ids',
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'two reloaded messages share an id',
      law: IDS,
      history: { constructed: 'two server rounds' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'reload chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m, i, all) =>
                  i === all.length - 1 ? { ...m, id: all[0]!.id } : m,
                ),
              }
            : o,
        ),
    },
    {
      name: 'the second reload renames a message',
      law: IDS,
      history: { constructed: 'a store loses the tool-call rows and the ids' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'odd reload twice'
            ? {
                ...o,
                value: (o.value as Chat).map((m, i, all) =>
                  i === all.length - 1 ? { ...m, id: `${m.id}-renamed` } : m,
                ),
              }
            : o,
        ),
    },
  ],
})

const CREATED_AT = 'a stored createdAt survives the reload'
const BAD_CREATED_AT = 'a stored createdAt that is not a time is dropped'

/** The ISO-8601 text JSON writes for a Date. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
/**
 * What a stored createdAt reloads as: a time stays the same instant, as a
 * Date, and the ISO-8601 text of a valid Date is that time; anything else
 * (an Invalid Date, text that does not parse, null, a number) is dropped.
 */
function reloadedStamp(stored: string) {
  if (stored.startsWith('Date ')) return stored
  const iso = stored.startsWith('string ') ? stored.slice(7) : ''
  return ISO_DATE.test(iso) && !Number.isNaN(Date.parse(iso))
    ? `Date ${iso}`
    : 'none'
}
/** Each reload beside the stored rows it reads. */
const TIME_PAIRS = [
  ['stored times', 'reload times'],
  ['stored times', 'json reload times'],
  ['stored times', 'reload twice times'],
  ['rewritten times', 'rewritten reload times'],
  ['rewritten times', 'rewritten reload twice times'],
] as const
/**
 * For each reload and each message of its stored rows that the reload
 * shows: the stored createdAt, what it must reload as, and what it did. The
 * first row of a message decides (rows of one message share one time).
 */
function reloadedTimes(observations: ReadonlyArray<Observation>) {
  return TIME_PAIRS.flatMap(([from, to]) => {
    const stored = seen(observations, from)?.value as
      | Array<[string, string]>
      | undefined
    const reloaded = seen(observations, to)?.value as
      | Record<string, string>
      | undefined
    if (!stored || !reloaded) return []
    const first = new Map<string, string>()
    for (const [holder, stamp] of stored)
      if (!first.has(holder)) first.set(holder, stamp)
    return [...first].flatMap(([holder, stamp]) => {
      // A blank answer's message can go; a tool row always becomes a
      // tool-result part, so its time has a holder to come back on.
      const got =
        reloaded[holder] ??
        (holder.startsWith('result ') ? 'missing' : undefined)
      return got === undefined
        ? []
        : [{ checkpoint: to, holder, stamp, want: reloadedStamp(stamp), got }]
    })
  })
}
// The createdAt laws read their own observations, over histories that reach
// each kind of stored createdAt.
const timeShared = {
  histories: {
    arbitrary: history,
    states: [...TIME_STATES],
    runs: 40,
    fixedSeeds: [20261215],
    constructed: timeConstructed,
  },
  model,
  driver: timeDriver,
  reached: reachedTimeStates,
}
const timeVerdict = (
  law: string,
  judged: (stamp: string, want: string) => boolean,
  observations: ReadonlyArray<Observation>,
) =>
  reloadedTimes(observations)
    .filter(({ stamp, want }) => judged(stamp, want))
    .map(({ checkpoint, holder, stamp, want, got }) =>
      differs(
        checkpoint,
        law,
        got,
        want,
        `${holder}: the stored createdAt (${stamp}) reloads as ${got}`,
      ),
    )
    .find((verdict) => verdict !== undefined)

oracleProperty<History, Expected>({
  id: 'chat-reload/created-at-survives',
  law: {
    statement:
      'For every reload of a stored transcript (in process, after a JSON round trip that turns each Date into ISO-8601 text, and the second reload), a stored createdAt that is a time, as a valid Date or as the ISO-8601 text of one, comes back as a Date of the same instant on the message its row became, or, for a tool row, on its tool-result part.',
    authority:
      'ModelMessage.createdAt (src/types.ts): "When present, message converters preserve it across persist → hydrate round-trips." docs/protocol/metadata.md: a wire createdAt is an ISO-8601 string. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: a stored createdAt survives the reload as the same Date, for in-process and JSON-stored transcripts; the live createdAt is still not compared (decision, 2026-11-12). The domain includes transcripts chat() did not write (decision, 2026-12-15).',
    limits:
      'The live createdAt is not compared: the live chat stamps the client clock, chat() the server clock. chat() stores no createdAt on a tool row, so only a rewritten transcript has one there. Text that parses as a date but is not the ISO-8601 text of a Date is not generated. The rows of one message get one rewritten time.',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/messages.ts#convertMessagesToModelMessages',
  ],
  ...timeShared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, CREATED_AT, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    const error = seen(observations, 'json reload error')
    if (error)
      return violation(
        'json reload error',
        `the reload of the JSON-stored transcript threw: ${String(error.value)}`,
        CREATED_AT,
      )
    return (
      timeVerdict(
        CREATED_AT,
        (_stamp, want) => want !== 'none',
        observations,
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'a JSON-stored time comes back as text',
      law: CREATED_AT,
      history: { constructed: 'a server tool returns the string 42' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'json reload times'
            ? {
                ...o,
                value: Object.fromEntries(
                  Object.entries(o.value as Record<string, string>).map(
                    ([holder, stamp]) => [
                      holder,
                      stamp.replace(/^Date /, 'string '),
                    ],
                  ),
                ),
              }
            : o,
        ),
    },
    {
      name: 'the reload moves a time to another message',
      law: CREATED_AT,
      history: { constructed: 'two server rounds' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'reload times') return o
          const times = Object.entries(o.value as Record<string, string>)
          const stamps = times.map(([, stamp]) => stamp).reverse()
          return {
            ...o,
            value: Object.fromEntries(
              times.map(([holder], i) => [holder, stamps[i]]),
            ),
          }
        }),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'chat-reload/created-at-dropped',
  law: {
    statement:
      'For every stored row whose createdAt is an Invalid Date, text that does not parse as a date, null, or a number, the reloaded message and its tool-result part have no createdAt, and the reload does not throw.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: a stored createdAt that is an Invalid Date or an unparseable string is dropped; null and numbers are dropped too, with no epoch-ms reading. The domain includes transcripts chat() did not write (decision, 2026-12-15).',
    limits:
      'The values are written over a transcript chat() stored. Text that parses as a date but is not ISO-8601 is not generated.',
  },
  owns: ['src/activities/chat/messages.ts#modelMessagesToUIMessages'],
  ...timeShared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, BAD_CREATED_AT, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    const error = seen(observations, 'rewritten reload error')
    if (error)
      return violation(
        'rewritten reload error',
        `the reload threw: ${String(error.value)}`,
        BAD_CREATED_AT,
      )
    return (
      timeVerdict(
        BAD_CREATED_AT,
        (stamp, want) => want === 'none' && stamp !== 'none',
        observations,
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'an Invalid Date stays on the message',
      law: BAD_CREATED_AT,
      history: {
        constructed:
          'the stored messages get createdAt values: invalid date, date',
      },
      corrupt: (trace) => {
        const rows = seen(trace, 'rewritten times')?.value as
          | Array<[string, string]>
          | undefined
        const first = rows?.[0]?.[0]
        if (first === undefined) return undefined
        return trace.map((o) =>
          o.checkpoint === 'rewritten reload times'
            ? {
                ...o,
                value: { ...(o.value as object), [first]: 'Invalid Date' },
              }
            : o,
        )
      },
    },
  ],
})

const UI_PARTS = 'a malformed ui-resource emission never shows'
const STORED_JUNK = 'stored junk in uiResources gives only the valid parts'

/** Tool call id → the ui-resource parts that name it, in chat order. */
function uiPartsOf(messages: Chat) {
  const byCall: Record<string, Array<unknown>> = {}
  for (const part of messages.flatMap((m) => m.parts)) {
    if (part.type !== 'ui-resource') continue
    ;(byCall[String(part.toolCallId)] ??= []).push(part)
  }
  return byCall
}

oracleProperty<History, Expected>({
  id: 'chat-reload/ui-resource-parts',
  law: {
    statement:
      'For every ui-resource value a server tool emits, the chat shows one ui-resource part per key (tool call id, tool name, uri) for a value with the UIResourcePart shape, and no part for a malformed value, live and after reload.',
    authority:
      'docs/mcp/apps.md: TanStack AI "puts it on the assistant message as a ui-resource part", and "The UIResourcePart shape". Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: a malformed emission (no mimeType, no toolName, an array resource, or any shape isUiResourcePart rejects) never shows, live or after reload; one ui-resource part per key, live and after reload.',
    limits:
      'The executor stamps toolCallId, so an emission cannot break it (stored junk covers it). Same runs as reload equals live.',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleUiResourceEvent',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, UI_PARTS, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    for (const checkpoint of ['live chat', 'reload chat']) {
      const messages = seen(observations, checkpoint)?.value as Chat | undefined
      if (!messages)
        return violation(checkpoint, 'no chat to read parts from', UI_PARTS)
      const verdict = differs(
        checkpoint,
        UI_PARTS,
        uiPartsOf(messages),
        expected.ui,
        'the ui-resource parts differ from the valid emissions, one per key',
      )
      if (verdict) return verdict
    }
    // Live also means at once: the chat shown after a tool's last emission.
    const shown = seen(observations, 'shown ui-resources')?.value as
      | Record<string, unknown>
      | undefined
    for (const [id, parts] of Object.entries(shown ?? {})) {
      const verdict = differs(
        'shown ui-resources',
        UI_PARTS,
        parts,
        expected.ui[id] ?? [],
        `tool call ${id}: the chat shown after its emissions has other ui-resource parts`,
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'the chat shows a ui-resource only later',
      law: UI_PARTS,
      history: {
        constructed: 'tools emit valid, repeated and malformed ui-resources',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'shown ui-resources'
            ? {
                ...o,
                value: Object.fromEntries(
                  Object.keys(o.value as object).map((id) => [id, []]),
                ),
              }
            : o,
        ),
    },
    {
      name: 'the live chat shows a malformed emission',
      law: UI_PARTS,
      history: {
        constructed: 'tools emit valid, repeated and malformed ui-resources',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: m.parts.some((p) => p.type === 'ui-resource')
                    ? [
                        ...m.parts,
                        {
                          type: 'ui-resource',
                          toolCallId: serverCallId(0, 0),
                          toolName: 'w',
                          resource: { uri: 'ui://a' },
                        },
                      ]
                    : m.parts,
                })),
              }
            : o,
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'chat-reload/stored-junk',
  law: {
    statement:
      'For every stored transcript whose assistant metadata.tanstack.uiResources is not an array, or holds entries without the UIResourcePart shape, the reload shows one ui-resource part per key for each valid entry, in stored order, leaves the rest of the chat as it is, and does not throw. A value that is not an array holds no entries.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: stored junk in uiResources (transcripts chat() did not write) gives only the valid parts and never throws; one ui-resource part per key. The reload path of @tanstack/ai-persistence (reconstruct.ts) calls modelMessagesToUIMessages on every stored thread.',
    limits:
      'The junk goes into the assistant row that owns the first server call of a chat() transcript; other rows and roles are not changed.',
  },
  owns: ['src/activities/chat/messages.ts#modelMessagesToUIMessages'],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, STORED_JUNK, expected)
    if (failed) return failed
    // A failed run calls onError, not onFinish: it stores no transcript.
    if (lastCallFails(plan)) return pass
    if (expected.junk === null) return pass
    const error = seen(observations, 'junk reload error')
    if (error)
      return violation(
        'junk reload error',
        `the reload threw: ${String(error.value)}`,
        STORED_JUNK,
      )
    const junked = seen(observations, 'junk reload chat')?.value as
      | Chat
      | undefined
    const clean = seen(observations, 'reload chat')?.value as Chat | undefined
    if (!junked || !clean)
      return violation('junk reload chat', 'no chat to compare', STORED_JUNK)
    const isJunk = (p: Chat[number]['parts'][number]) =>
      p.type === 'ui-resource' && p.toolCallId === JUNK_CALL
    const ownsFirstCall = (m: Chat[number]) =>
      m.parts.some((p) => p.type === 'tool-call' && p.id === serverCallId(0, 0))
    const { added, keepsStored } = expected.junk
    return (
      differs(
        'junk reload chat',
        STORED_JUNK,
        junked.flatMap((m) => m.parts).filter(isJunk),
        added,
        'the parts for the stored entries are not the valid ones, once per key',
      ) ??
      differs(
        'junk reload chat',
        STORED_JUNK,
        junked.map((m) => ({ ...m, parts: m.parts.filter((p) => !isJunk(p)) })),
        clean.map((m) =>
          keepsStored || !ownsFirstCall(m)
            ? m
            : { ...m, parts: m.parts.filter((p) => p.type !== 'ui-resource') },
        ),
        'the junk changed the rest of the chat',
      ) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'the reload shows a malformed stored entry',
      law: STORED_JUNK,
      history: { constructed: 'stored uiResources hold junk entries 1' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'junk reload chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m, i, all) =>
                  i === all.length - 1
                    ? {
                        ...m,
                        parts: [
                          ...m.parts,
                          {
                            type: 'ui-resource',
                            toolCallId: JUNK_CALL,
                            toolName: 'w',
                            resource: null,
                          },
                        ],
                      }
                    : m,
                ),
              }
            : o,
        ),
    },
  ],
})

const FOREIGN = 'a foreign ui-resource attaches to the active assistant message'

oracleProperty<History, Expected>({
  id: 'chat-reload/foreign-ui-resource',
  law: {
    statement:
      'For every ui-resource event of an AG-UI stream, the resource attaches once per key (tool call id, tool name, uri) to the message that owns its tool call, or, when no message owns it, to the active assistant message; with no message to attach to, the event is dropped with a console warning. Each assistant message of the stream carries the model and response id that its call RUN_FINISHED names.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: keep the fallback; a ui-resource event of a foreign AG-UI stream whose tool call is unmapped attaches to the active assistant message, once per key; the fallback paths, including the warning for a dropped event, are covered. docs/mcp/apps.md: the widget goes on the assistant message as a ui-resource part. 2026-12-16: the foreign-stream law checks the per-call message metadata (model, responseId) merged from RUN_FINISHED.',
    limits:
      'Foreign streams have one run (one call) with plain text messages and tool-call starts; every event has tool name "w". The warning is counted, not read.',
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleUiResourceEvent',
  ],
  ...shared,
  check: (_plan, observations, expected) => {
    const error = seen(observations, 'foreign error')
    if (error)
      return violation(
        'foreign error',
        `the processor threw: ${String(error.value)}`,
        FOREIGN,
      )
    const messages = seen(observations, 'foreign chat')?.value as Chat
    const parts: Record<string, Array<unknown>> = {}
    for (const m of messages) {
      const ui = m.parts.filter((p) => p.type === 'ui-resource')
      if (ui.length > 0) parts[m.id] = ui
    }
    return (
      differs(
        'foreign chat',
        FOREIGN,
        parts,
        expected.foreign.parts,
        'the ui-resource parts are not on the owner or active message, once per key',
      ) ??
      differs(
        'foreign warnings',
        FOREIGN,
        seen(observations, 'foreign warnings')?.value,
        expected.foreign.dropped,
        'each dropped event warns once, and no other event warns',
      ) ??
      differs(
        'foreign chat',
        FOREIGN,
        Object.fromEntries(
          messages
            .filter((m) => m.role === 'assistant')
            .map((m) => [
              m.id,
              {
                model: m.metadata?.tanstack?.model,
                responseId: m.metadata?.tanstack?.responseId,
              },
            ]),
        ),
        expected.foreign.calls,
        'a message lacks the model or response id of the call that made it',
      ) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'an unmapped resource goes to the first message',
      law: FOREIGN,
      history: {
        constructed:
          'a foreign stream sends ui-resources for unmapped tool calls',
      },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'foreign chat') return o
          const messages = o.value as Chat
          const moved = messages.flatMap((m) =>
            m.parts.filter((p) => p.type === 'ui-resource'),
          )
          return {
            ...o,
            value: messages.map((m) => ({
              ...m,
              parts:
                m.id === 'a0'
                  ? [
                      ...m.parts.filter((p) => p.type !== 'ui-resource'),
                      ...moved,
                    ]
                  : m.parts.filter((p) => p.type !== 'ui-resource'),
            })),
          }
        }),
    },
    {
      name: 'a message loses the response id of its call',
      law: FOREIGN,
      history: {
        constructed:
          'a foreign stream sends ui-resources for unmapped tool calls',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'foreign chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) =>
                  m.role === 'assistant' ? { ...m, metadata: undefined } : m,
                ),
              }
            : o,
        ),
    },
    {
      name: 'a dropped resource does not warn',
      law: FOREIGN,
      history: {
        constructed:
          'a foreign stream sends ui-resources for unmapped tool calls',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'foreign warnings' ? { ...o, value: 0 } : o,
        ),
    },
  ],
})

const STEPS = 'each model call is one step'

oracleProperty<History, Expected>({
  id: 'chat-reload/model-call-steps',
  law: {
    statement:
      'For every chat() run, the public stream starts with its one RUN_STARTED, and each model call that sends output is one AG-UI step: STEP_STARTED before its first model event, its model events inside, and STEP_FINISHED with the same stepName and the call finish reason before the next step or RUN_FINISHED.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: this law is adopted; chat() emits STEP_STARTED / STEP_FINISHED around each model call, with that call finishReason, model and responseId on STEP_FINISHED, drops the step events an adapter sends itself, and StreamProcessor seals an assistant message on STEP_FINISHED. 2026-12-15: RUN_STARTED comes first, also in outputSchema runs.',
    limits:
      'A failed model call ends the run with RUN_ERROR and no STEP_FINISHED; only the last model call of a run fails in these histories.',
  },
  owns: ['src/activities/chat/index.ts#TextEngine.modelStep'],
  ...shared,
  check: (_plan, observations, expected) => {
    const failed = setupFailure(observations, STEPS, expected)
    if (failed) return failed
    const events = seen(observations, 'stream lifecycle')
      ?.value as Array<string>
    const fail = (why: string) => violation('stream lifecycle', why, STEPS)
    const starts = events.filter((event) => event === 'RUN_STARTED').length
    if (events[0] !== 'RUN_STARTED' || starts !== 1)
      return fail('the stream does not start with its one RUN_STARTED')
    let open: string | null = null
    const names = new Set<string>()
    const reasons: Array<string> = []
    for (const event of events) {
      const [type, name = '', reason = ''] = event.split(' ')
      if (type === 'STEP_STARTED') {
        if (open !== null || names.has(name))
          return fail(`step ${name} starts inside a step, or twice`)
        open = name
        names.add(name)
      } else if (type === 'STEP_FINISHED') {
        if (open !== name)
          return fail(`step ${name} finishes while ${open} is open`)
        reasons.push(reason)
        open = null
      } else if (type === 'RUN_ERROR') {
        // A failed call ends the run with no finish reason.
        open = null
      } else if (type === 'output' && open === null) {
        return fail('a model event comes outside a step')
      } else if (type === 'RUN_FINISHED' && open !== null) {
        return fail(`RUN_FINISHED comes inside step ${open}`)
      }
    }
    if (open !== null) return fail(`step ${open} never finishes`)
    return (
      differs(
        'stream lifecycle',
        STEPS,
        reasons,
        expected.steps,
        'the steps and their finish reasons differ from the model calls',
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'the step starts after the first model event',
      law: STEPS,
      history: { constructed: 'a server tool returns the string 42' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'stream lifecycle') return o
          const events = [...(o.value as Array<string>)]
          const start = events.findIndex((e) => e.startsWith('STEP_STARTED'))
          const [moved] = events.splice(start, 1)
          events.splice(start + 1, 0, moved ?? '')
          return { ...o, value: events }
        }),
    },
  ],
})

const STREAM_END = 'the stream end reports the shown chat'

oracleProperty<History, Expected>({
  id: 'chat-reload/stream-end',
  law: {
    statement:
      'For every chat() run, failed or not, StreamProcessor fires onMessagesChange only when the messages changed, and fires onStreamEnd exactly once with the last assistant message the chat shows whenever it shows one, never with a dropped one; it does not fire only when the chat shows no assistant message.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: onMessagesChange fires only when the messages changed; onStreamEnd fires exactly once with the last shown assistant message whenever one exists, and does not fire only when none is shown.',
    limits: 'Only the last model call of a run fails in these histories.',
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.finalizeStream',
  ],
  ...shared,
  check: (_plan, observations, expected) => {
    const failed = setupFailure(observations, STREAM_END, expected)
    if (failed) return failed
    const unchanged = seen(observations, 'unchanged changes')?.value
    if (unchanged !== 0)
      return violation(
        'unchanged changes',
        `onMessagesChange fired ${String(unchanged)} times with no change`,
        STREAM_END,
      )
    const live = seen(observations, 'live chat')?.value as Chat
    const ends = seen(observations, 'stream ends')?.value as Array<{
      id: string
      lastShown: string | undefined
    }>
    // Exactly once with the last assistant message the chat shows, both when
    // it fires and at the end; never when the chat shows none.
    const last = live.findLast((m) => m.role === 'assistant')?.id
    return (
      differs(
        'stream ends',
        STREAM_END,
        ends,
        last === undefined ? [] : [{ id: last, lastShown: last }],
        'onStreamEnd did not fire once with the last shown assistant message',
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'onMessagesChange fires with no change',
      law: STREAM_END,
      history: { constructed: 'a server tool returns the string 42' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'unchanged changes' ? { ...o, value: 1 } : o,
        ),
    },
    {
      name: 'onStreamEnd gets a dropped message',
      law: STREAM_END,
      history: {
        constructed: 'the model answers a blank message with only blank text',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stream ends'
            ? { ...o, value: [{ id: 'dropped', lastShown: 'dropped' }] }
            : o,
        ),
    },
  ],
})

const STORED_ROWS = 'a stored row has no empty thinking list'

oracleProperty<History, Expected>({
  id: 'chat-reload/stored-transcript',
  law: {
    statement:
      'For every transcript chat() writes, no stored row has an empty thinking list.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: the stored transcript itself has a law, for example no empty thinking: [] on a stored row.',
    limits: 'Rows of runs that finish: a failed run stores no transcript.',
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, STORED_ROWS, expected)
    if (failed) return failed
    if (lastCallFails(plan)) return pass
    const rows = seen(observations, 'stored transcript')?.value as Array<{
      id?: string
      thinking?: Array<unknown>
    }>
    const empty = rows.find(
      (row) => Array.isArray(row.thinking) && row.thinking.length === 0,
    )
    return empty
      ? violation(
          'stored transcript',
          `stored row ${String(empty.id)} has an empty thinking list`,
          STORED_ROWS,
        )
      : pass
  },
  calibrations: [
    {
      name: 'a stored row gets an empty thinking list',
      law: STORED_ROWS,
      history: { constructed: 'a server tool returns the string 42' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stored transcript'
            ? {
                ...o,
                value: (o.value as Array<object>).map((row) => ({
                  ...row,
                  thinking: [],
                })),
              }
            : o,
        ),
    },
  ],
})

const ROW_TIMES = 'a stored assistant row has the time its model call started'

/** The time the fake clock reads while model call n (counted from 1) runs:
 * one second per call, and half a second after each streamed call ends. */
const callStart = (n: number) =>
  new Date(n * 1000 + (n - 1) * 500).toISOString()

oracleProperty<History, Expected>({
  id: 'chat-reload/stored-row-times',
  law: {
    statement:
      'For every transcript chat() writes, each stored assistant row has the createdAt of the time its model call started, the structured-output row included; a row that holds a thinking-only answer and the structured output after it has the time of the call that opened it.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: each stored assistant row (the structured-output row included) has the time its model call started (TEXT_MESSAGE_START). 2026-12-15: thinking with no text followed by a structured output is one message, so its row starts with the thinking call.',
    limits:
      'Rows of runs that finish, written by chat(): a client-answered chat is stored from the client, whose times the live createdAt decision (2026-11-12) leaves out. Every event of a model call comes at its start, so the start of the call and its TEXT_MESSAGE_START read the same time.',
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
    'src/activities/chat/index.ts#TextEngine.runStructuredFinalization',
  ],
  ...shared,
  check: (planned, observations, expected) => {
    const failed = setupFailure(observations, ROW_TIMES, expected)
    if (failed) return failed
    const plan = effective(planned)
    // A client-answered chat, or an approval answer the client never sent,
    // is stored from the client.
    const fromClient =
      (plan.ending.answered && plan.ending.clientCalls.length > 0) ||
      isUnsent(planned)
    if (lastCallFails(planned) || fromClient) return pass
    const rows = seen(observations, 'stored transcript')?.value as Array<{
      id?: string
      role: string
      createdAt?: string
      structuredOutput?: unknown
    }>
    // The rows of one agent call come before its tool rows; the next
    // assistant row after a tool row is the next call's.
    let call = 0
    let afterTool = true
    for (const row of rows) {
      if (row.role === 'tool') afterTool = true
      if (row.role !== 'assistant') continue
      if (afterTool) call++
      afterTool = false
      const isStructured =
        row.structuredOutput !== undefined && expected.structured !== null
      const owner =
        isStructured && !expected.structured!.joined
          ? expected.structured!.call
          : call
      const verdict = differs(
        'stored transcript',
        ROW_TIMES,
        row.createdAt,
        callStart(owner),
        `stored row ${String(row.id)} does not have the time model call ${owner} started`,
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'a row takes the time it was written',
      law: ROW_TIMES,
      history: {
        constructed:
          'a native structured output with reasoning follows a server round',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stored transcript'
            ? {
                ...o,
                value: (o.value as Array<{ role: string }>).map((row) =>
                  row.role === 'assistant'
                    ? { ...row, createdAt: new Date(9999).toISOString() }
                    : row,
                ),
              }
            : o,
        ),
    },
  ],
})

const CHILD_APART = "a child's chunks stay out of the parent's own message"

oracleProperty<History, Expected>({
  id: 'chat-reload/harness-child',
  law: {
    statement:
      "For every chat() run whose adapter passes a child run through (chunks tagged with its subagentRunId), the child's chunks never enter the parent's own message, live or stored: the live chat shows them only on the child's card, and no stored row holds the child's text, message ids or call data (model, stop reason).",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL2, subagent C): chunks tagged with subagentRunId never enter the parent's own message, live or stored; ai-persistence stores the child's card, as for native subagents.",
    limits:
      'One child run with text, with or without thinking, in the first model call, also when that is the native outputSchema call; the card itself is restored by ai-persistence (its own oracle).',
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
  ],
  ...shared,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, CHILD_APART, expected)
    if (failed) return failed
    if (!hasHarnessChild(plan)) return pass
    const live = seen(observations, 'live chat')?.value as Chat
    const cards = live.flatMap((m) =>
      m.parts.filter((part) => part.type === 'subagent'),
    )
    const card = (cards[0]?.subagent ?? {}) as {
      name?: string
      status?: string
      messages?: Chat
    }
    const childParts = (card.messages ?? []).flatMap((m) =>
      m.parts.map((part) => part.content),
    )
    // The child's step ends its call on the card: its finish reason.
    const childFinish = (card.messages ?? []).map(
      (m) => m.metadata?.tanstack?.finishReason,
    )
    const own = JSON.stringify(
      live.map((m) => ({
        id: m.id,
        metadata: m.metadata,
        parts: m.parts.filter((part) => part.type !== 'subagent'),
      })),
    )
    const stored = JSON.stringify(
      seen(observations, 'stored transcript')?.value,
    )
    const leaked = [
      CHILD_TEXT,
      CHILD_THINKING,
      'sa-msg',
      'sa-thinking',
      `"stopReason":"${CHILD_STOP}"`,
      'child-model',
    ].find((mark) => own.includes(mark) || stored.includes(mark))
    return (
      differs(
        'live chat',
        CHILD_APART,
        {
          cards: cards.length,
          name: card.name,
          status: card.status,
          childParts,
          childFinish,
        },
        {
          cards: 1,
          name: 'helper',
          status: 'finished',
          childParts:
            plan.harnessChild === 'thinking'
              ? [CHILD_THINKING, CHILD_TEXT]
              : [CHILD_TEXT],
          childFinish: ['stop'],
        },
        "the child's card does not hold exactly its messages",
      ) ??
      (leaked === undefined
        ? pass
        : violation(
            'stored transcript',
            `the parent's own message holds the child's ${leaked}`,
            CHILD_APART,
          ))
    )
  },
  calibrations: [
    {
      name: "the stored parent row takes the child's text",
      law: CHILD_APART,
      history: { constructed: 'a harness child thinks in a tool round' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stored transcript'
            ? {
                ...o,
                value: [...(o.value as Array<object>), { content: CHILD_TEXT }],
              }
            : o,
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Native subagent runs
// ---------------------------------------------------------------------------
//
// chat() runs native subagents: routed by a router (the child alone, or the
// child then main), or started by the model's agent tool calls. These laws
// hold for the live stream and chat; ai-persistence checks the reload of the
// same runs (its subagent-reload oracle). The driver runs chat() with
// scripted adapters and a StreamProcessor; Date and Math.random are frozen,
// so ids repeat.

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
