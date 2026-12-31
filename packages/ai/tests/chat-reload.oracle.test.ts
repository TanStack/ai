/**
 * This oracle owns the promise that a reloaded chat is the chat the user saw
 * live: `modelMessagesToUIMessages` over the transcript the server stores
 * gives the `UIMessage[]` that `StreamProcessor` built from the stream, and
 * each tool-call part's `output` is the value the tool returned. It owns the
 * reload in `messages.ts`, the tool-result and stream-end paths of
 * `processor.ts`, and the rows `chat()` writes at the end of a run.
 *
 * ```ts
 * // a tool returns '42'
 * part.output                                   // → '42', live and after reload
 * modelMessagesToUIMessages(transcript)         // → the live chat, also from the transcript kept as JSON
 * modelMessagesToUIMessages(convertMessagesToModelMessages(reloaded)) // → reloaded
 * modelMessagesToUIMessages(oddTranscript)      // → returns, never throws
 * modelMessagesToUIMessages(transcript)         // → no assistant message of only whitespace text
 * ```
 *
 * Why does a tool that returns the string `'42'` show the number `42`? The
 * wire's `TOOL_CALL_RESULT.content` and a stored `role: 'tool'` message both
 * hold the result as one string, and `normalizeToolResult` writes the string
 * `'42'` and the number `42` as the same text. A reader that parses the
 * content as JSON cannot tell them apart, so every string result that is
 * also JSON text (`'42'`, `'true'`, `'null'`, `'"x"'`, `'[1]'`) changes type.
 * A tool value with `pendingExecution: true` is the same trap: it is a
 * normal output, not an approval reply.
 *
 * Three moving parts make the promise hard. The live chat is built from
 * events by `StreamProcessor`. The transcript is the server's own
 * `ModelMessage[]`: `ctx.messages` at the end of a `chat()` run, or the
 * client's chat converted by `convertMessagesToModelMessages` when the client
 * answered last. The reload is `modelMessagesToUIMessages` over that
 * transcript, in process or after a JSON round trip (a store keeps JSON).
 *
 * Reload equals live: for every `chat()` run the reload equals the live chat
 * (`ModelMessage.id`: "a hydrated message keeps the same identity as its live
 * stream"; decision by Alem Tuzlak, GitHub AlemTuzlak, 2026-11-12). The runs
 * hold text or multimodal user content with an optional sender name,
 * thinking, text, server tools that succeed, throw, emit ui-resources or do
 * not exist, one to three model calls, approvals the user gives, denies or
 * cancels in a later request, client calls that the client answers or
 * cancels, and structured outputs; a later request may send the transcript
 * the server stored in place of the client chat, and the first request may
 * be a durable takeover that the client reads from the event log. The
 * comparison leaves out `createdAt` and the live-only hints of that
 * decision. Parts are the source of truth, and
 * the stored tool row keeps the user's approval (decisions, 2026-12-15 and
 * 2026-12-17). Tool output keeps its value and type: `part.output`
 * deep-equals the JSON value the tool returned, live, in the chat shown when
 * the result arrives, and after reload (`docs/tools/client-tools.md`). A
 * second reload changes nothing. The reload never throws, also on the odd
 * shapes of a store that `chat()` did not write. A whitespace-only assistant
 * answer never shows, live or after reload (`isWhitespaceOnlyMessage`;
 * decision, 2026-12-15).
 *
 * The histories, the model and the driver are in `chat-reload.oracle-model.ts`.
 * The model reads the plan: the planned tool values are the expected
 * outputs. Reload equality, the second reload and the JSON reload are
 * relations between production results; a calibration shows that each check
 * rejects a changed chat, and one that NaN is not null. Each law's driver
 * records only the checkpoints its check reads.
 *
 * Limits: the HTTP wire is not exercised; the transcript goes in process or
 * as JSON. Tool values are JSON values without `-0` (decision, 2026-11-12),
 * and not the exact approval reply object, which an unmarked row reads as a
 * reply (decision, 2026-12-15). Only the last model call of a run fails, and
 * a failed run stores no transcript, so the reload laws judge runs that
 * finish; such a run keeps a blank message for its error state. The live
 * `createdAt` is never compared: the live chat stamps the client clock.
 */
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import {
  CROWDED_CHAT_LIMIT,
  clientCallId,
  enteringOnly,
  lastCallFails,
  model,
  reading,
  seen,
  setupFailure,
  withStopAfterResume,
} from './chat-reload.oracle-model'
import type { Chat, Expected, History } from './chat-reload.oracle-model'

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
      // A store names its tool rows; the live chat never does.
      if (part.type === 'tool-result') delete part.id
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

const FAILED_CALL = "a failed call's message carries the error, live and stored"

/** The assistant messages that carry the error of a failed call. */
const failedMessages = (chat: Chat) =>
  chat.filter((m) => m.metadata?.tanstack?.stopReason === 'error')

/** A chat without its subagent cards: the stored row of the client's chat
 * holds no harness card, and a failed blank message stays. */
const withoutCards = (chat: Chat) =>
  withoutLiveOnlyHints(
    chat.map((m) => ({
      ...m,
      parts: m.parts.filter((part) => part.type !== 'subagent'),
    })),
  )

oracleProperty<History, Expected>({
  id: 'chat-reload/failed-call',
  law: {
    statement:
      "For every chat() run whose last model call fails, the live chat ends with that call's message, marked with metadata.tanstack.stopReason 'error', and no other message carries the mark; the message holds the output the call sent before it failed, and is empty only when the call sent none. The stored row that the client's chat makes of it (convertMessagesToModelMessages) reloads (modelMessagesToUIMessages) as the same chat.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17 (seventeenth round): a new law on the stored row (and reload) of a failed call. StreamProcessor.handleRunErrorEvent: an open placeholder is the failed call's message and keeps its name, and the messages of the failed call are marked so replay drops them. 2026-12-17 (eleventh round): finalizeStream keeps a blank message on a failed run so the UI can show the error.",
    limits: [
      "Only the last model call of a run fails, after the output its ending plans. The stored row is the client's chat sent back (a failed run calls onError, so chat() stores no transcript); the reload leaves out the live-only hints.",
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleRunErrorEvent',
  ],
  ...reading('run errors', 'live chat', 'failed chat reload'),
  histories: enteringOnly('last model call fails'),
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, FAILED_CALL, expected)
    if (failed) return failed
    // A cut tool turn can stop the loop before the failing call runs.
    if (expected.runErrors.length === 0) return pass
    const live = seen(observations, 'live chat')?.value as Chat
    const marked = failedMessages(live)
    const last = live.at(-1)
    if (marked.length !== 1 || marked[0] !== last)
      return violation(
        'live chat',
        `the error mark is on ${marked.map((m) => m.id).join(', ') || 'no message'}, not on the last message alone`,
        FAILED_CALL,
      )
    const { thinking, redacted, text, after, clientCalls } = plan.ending
    const sent =
      [thinking, redacted, text, after].some((value) => value !== null) ||
      clientCalls.length > 0
    if (sent && last?.parts.length === 0)
      return violation(
        'live chat',
        "the failed call's message lost the output the call sent",
        FAILED_CALL,
      )
    return (
      differs(
        'failed chat reload',
        FAILED_CALL,
        withoutCards(
          (seen(observations, 'failed chat reload')?.value as
            | Chat
            | undefined) ?? [],
        ),
        withoutCards(live),
        'the stored row of the failed call does not reload as the live chat',
      ) ?? pass
    )
  },
  calibrations: [
    {
      // A new empty message takes the error of the call.
      name: 'the error lands on a new empty message',
      law: FAILED_CALL,
      history: { constructed: 'the last model call fails after its text 1' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: [
                  ...(o.value as Chat),
                  {
                    id: 'msg-error',
                    role: 'assistant',
                    parts: [],
                    metadata: { tanstack: { stopReason: 'error' } },
                  },
                ],
              }
            : o,
        ),
    },
    {
      name: 'the stored row of the failed call loses its mark',
      law: FAILED_CALL,
      history: { constructed: 'the last model call fails after its text 1' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'failed chat reload'
            ? {
                ...o,
                value: JSON.parse(
                  JSON.stringify(o.value).replaceAll(
                    '"stopReason":"error"',
                    '"stopReason":"done"',
                  ),
                ),
              }
            : o,
        ),
    },
  ],
})

const OUTPUT_KEEPS_TYPE = 'tool output keeps its value and type'

const SECOND_RELOAD = 'a second reload changes nothing'

const NO_THROW = 'reload never throws'

oracleProperty<History, Expected>({
  id: 'chat-reload/reload-equals-live',
  law: {
    statement:
      'For every chat() run, modelMessagesToUIMessages over the stored transcript, in process and after a JSON round trip, equals the chat StreamProcessor built live, leaving out createdAt and the live-only hints (tool-call metadata.tanstack.model and .index, assistant metadata.tanstack.index, tool-result metadata.tanstack.state "output-error", and the own id of a tool-result part, which a store gives its tool rows).',
    authority:
      'ModelMessage.id: "a hydrated message keeps the same identity as its live stream" (docs/reference/interfaces/ModelMessage.md). Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-11-12: the whole message survives the reload; the listed metadata hints are live-only. 2026-11-13: ThinkingPart has no stepId. 2026-12-15: the domain includes multimodal user content, ContentPart[] tool results, ui-resource emissions and structured-output (outputSchema) endings, and JSON-stored transcripts; message parts are the source of truth, so metadata.tanstack.uiResources and .structuredOutput do not stay on a message once they are parts. 2026-12-17: the stored tool row keeps the answer the user gave, and the reload rebuilds the live approval record, for approvals, cancelled resumes and results of calls from a prior run; the domain includes server-authoritative threads, where a request sends the stored transcript (ModelMessages from the server store) as its messages. 2026-12-21 (nineteenth round): the comparison leaves out the own id of a tool-result part.',
    limits:
      'The transcript goes in process or as JSON, not over the HTTP wire. A run whose last model call fails stores no transcript (chat() calls onError, not onFinish), so the reload laws judge runs that finish. No native subagents (their own oracle) or failed structured outputs. An approval is one gate call (a server or client tool, alone or beside a client or server call) asked before the plan and answered in the later requests; a client call beside the gate is answered with the approval or, in a chat sent with no resume entry (a resume must answer the whole batch), in the request after it (decision, 2026-12-21). A request that sends the stored transcript carries the answers in resume entries, or, for a store that keeps the chat of the client, as marked reply rows with no resume entry (decision, 2026-12-21).',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleUiResourceEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.finalizeStream',
    'src/activities/chat/stream/processor.ts#StreamProcessor.addToolResult',
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
    'src/activities/chat/index.ts#TextEngine.runStructuredFinalization',
    'src/activities/chat/index.ts#TextEngine.buildToolResultChunks',
    'src/activities/chat/stream/processor.ts#withApprovalAnswers',
    'src/activities/chat/index.ts#TextEngine.checkForPendingToolCalls',
    // The agent loop: loop stops, cut tool turns and a streamed structured
    // finalization mark the stored rows that the reload shows.
    'src/activities/chat/index.ts#TextEngine.runSteps',
    'src/activities/chat/index.ts#TextEngine.processToolCalls',
    'src/activities/chat/index.ts#TextEngine.beginIteration',
    // A client-answered run stores the conversion of the live chat: a
    // harness card stays a card, not text (decision, 2026-12-16).
    'src/activities/chat/messages.ts#historyTextFromParts',
    // A store that keeps the client's chat sends the answer as a marked
    // reply row, with no resume entry (decision, 2026-12-21).
    'src/activities/chat/index.ts#TextEngine.extractClientStateFromOriginalMessages',
  ],
  ...reading(
    'run errors',
    'shown chat',
    'live chat',
    'reload chat',
    'json reload chat',
  ),
  // The crowded chat is a boundary of message naming.
  histories: withStopAfterResume,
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
      differs(
        'json reload chat',
        RELOAD_EQUALS_LIVE,
        withoutLiveOnlyHints(
          (seen(observations, 'json reload chat')?.value as Chat | undefined) ??
            [],
        ),
        withoutLiveOnlyHints(live),
        'the reload of the transcript kept as JSON differs from the live chat',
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
    limits: [
      'JSON values without -0: decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-11-12, since JSON has no -0. The exact approval reply {"approved":true,"pendingExecution":true,"message":"User approved this action"} is left out: a row without the toolResultKind mark that holds exactly it reads as an approval reply (decision, 2026-12-15, so rows stored before the mark keep working).',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.addToolResult',
  ],
  ...reading('run errors', 'live chat', 'reload chat', 'shown outputs'),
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
    limits: ['Same histories as reload equals live.', CROWDED_CHAT_LIMIT].join(
      ' ',
    ),
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
  ],
  ...reading('run errors', 'reload chat', 'reload twice'),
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
      'For every transcript chat() wrote, and for that transcript in the odd shapes of a store chat() did not write (tool rows without their assistant row, an assistant row with no parts, rows without ids, all with one id or named as segments, null tool content, empty thinking, a block order on a structured-output row), modelMessagesToUIMessages and a second reload return without throwing.',
    authority:
      'The reload path of @tanstack/ai-persistence (reconstruct.ts) calls it on every stored thread; its contract returns UIMessage[]. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: the domain includes transcripts chat() did not write, with orphan tool messages, assistant messages with no parts, repeated ids, null tool content and empty thinking; the reload never throws.',
    limits: [
      'The odd shapes are made from transcripts chat() stored, one change of each kind at a time per row.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleToolCallResultEvent',
  ],
  ...reading('run errors', 'reload error', 'odd reload error'),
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
    limits: [
      'A run whose last model call fails keeps its messages, so the UI can show the error state (finalizeStream), and stores no transcript; such runs are not judged.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.finalizeStream',
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
  ],
  ...reading(
    'run errors',
    'live chat',
    'shown chat',
    'reload chat',
    'reload twice',
  ),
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
