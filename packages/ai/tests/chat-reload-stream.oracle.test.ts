/**
 * This oracle owns what the live stream shows while a run goes on: the AG-UI
 * steps of `chat()`, the stream-end events of `StreamProcessor`, the
 * ui-resource parts of MCP Apps widgets, and the chunks of a child run that a
 * harness adapter passes through. It owns `TextEngine.modelStep` and the
 * ui-resource and stream-end paths of `processor.ts`.
 *
 * ```ts
 * chat({ outputSchema, stream: true })          // → RUN_STARTED first; one STEP_STARTED … STEP_FINISHED per model call
 * new StreamProcessor({ events })               // → onMessagesChange only on a change; onStreamEnd at the RUN_FINISHED that ends the run, with the last shown assistant message when the run wrote it
 * ctx.emitCustomEvent('ui-resource', value)     // → one part per key; none when malformed
 * processor.processChunk(foreignUiResource)     // → on the owner, else the active message, once per key
 * adapter chunk { subagentRunId }               // → never in the parent's own message
 * await chat({ outputSchema })                  // → ctx.chunkIndex counts every chunk; a harness child's activity is recorded
 * adapter RUN_FINISHED / RUN_ERROR { runId: own } // → names the run of the stream's one RUN_STARTED, whoever started it
 * ```
 *
 * Why does a later model call's thinking open a message of its own? The
 * processor seals an assistant message at the `STEP_FINISHED` of a model
 * call (a step named by `modelCallStepName`; another server's node steps
 * end no message), so every model call must be one step, and the stream must start with its one
 * `RUN_STARTED`: a step that starts late, or an adapter's own steps, would
 * put two calls in one message.
 *
 * Two moving parts make it hard. Each model call that sends output is one
 * AG-UI step, which `chat()` builds and the processor reads. A ui-resource
 * event names its tool call; `chat()` stamps that id, but a foreign AG-UI
 * stream does not, so the processor must find the message itself.
 *
 * Each model call that sends output is one step with its finish reason, and
 * `chat()` drops the steps an adapter sends itself (decisions by Alem Tuzlak,
 * GitHub AlemTuzlak, 2026-12-15 and 2026-12-16). On a durable takeover the
 * stream is the event log the client reads, and a step that a stored chunk
 * opens or closes is stored too (`TextEngine.modelStep`). `onMessagesChange` fires only
 * on a change, and `onStreamEnd` fires once with the last assistant message
 * the chat shows, never a dropped blank one (decision, 2026-12-16), and only
 * when the request wrote that message: after a blank answer that the chat
 * drops, the earlier answer is not reported again (decision by Tom
 * Beckenham, GitHub tombeckenham, 2026-12-25). It fires while
 * the processor reads the `RUN_FINISHED` that ends the run; a failed run
 * ends at the stream close (decision, 2026-12-22). A
 * ui-resource emission shows as one part per key (tool call id, tool name,
 * uri) when it has the `UIResourcePart` shape of `docs/mcp/apps.md`, never
 * when malformed, live and after reload (decision, 2026-12-15). On a foreign
 * stream, a resource attaches to the message that owns its tool call, else
 * to the active assistant message, once per key, and with no message it is
 * dropped with a warning; each message keeps its call's model and response
 * id (decisions, 2026-12-15 and 2026-12-16). A child's chunks never enter the
 * parent's own message, live or stored, and the client's answer to a call of
 * the child goes to the child's card (decision, 2026-12-16).
 *
 * The histories and the driver are in `chat-reload.oracle-model.ts`. The
 * driver records the run and step events of the public stream (on a
 * takeover, of the log: a first host runs until the log holds a prefix of
 * its first model call, a second host replays it), the payloads
 * of the processor's events, the chunk read or stream close where
 * `onStreamEnd` fires, the shown ui-resource parts after each
 * emission, and a foreign stream fed to its own processor.
 *
 * Limits: only the last model call of a run fails, and `chat()` hands a
 * client tool call over with an interrupt, so no run ends on a tool turn
 * that hands its calls to the client. A foreign stream has one
 * run with plain text messages and tool-call starts, and the warning is
 * counted, not read. One child run, in the first model call; its call of a
 * client tool is answered after the run. A takeover whose log ends on the
 * STEP_STARTED the first host saved before the next chunk still has that
 * step once, also when that call is the native structured stream (issue 2599).
 */
import fc from 'fast-check'
import { z } from 'zod'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import { chat } from '../src/activities/chat/index'
import { EventType } from '../src/types'
import type { AnyTextAdapter } from '../src/activities/chat/adapter'
import type { StreamChunk } from '../src/types'
import { asStoredReplay } from '../src/utilities/stored-replay'
import { uiMessagesToWire } from '../src/utilities/ag-ui-wire'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import {
  CROWDED_CHAT_LIMIT,
  CHILD_ANSWER,
  CHILD_CALL,
  CHILD_STOP,
  CHILD_TEXT,
  CHILD_THINKING,
  DROP_STORED_REPLAYS,
  harnessCallMessageId,
  hasHarnessChild,
  takesBlankTurn,
  lastCallFails,
  reading,
  seen,
  serverCallId,
  setupFailure,
  STREAM_CLOSE,
  uiPartsOf,
  withHarnessFirst,
  withStreamEnds,
} from './chat-reload.oracle-model'
import type { Chat, Expected, History } from './chat-reload.oracle-model'

const UI_PARTS = 'a malformed ui-resource emission never shows'

oracleProperty<History, Expected>({
  id: 'chat-reload/ui-resource-parts',
  law: {
    statement:
      'For every ui-resource value a server tool emits, the chat shows one ui-resource part per key (tool call id, tool name, uri) for a value with the UIResourcePart shape, and no part for a malformed value, live and after reload.',
    authority:
      'docs/mcp/apps.md: TanStack AI "puts it on the assistant message as a ui-resource part", and "The UIResourcePart shape". Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: a malformed emission (no mimeType, no toolName, an array resource, or any shape isUiResourcePart rejects) never shows, live or after reload; one ui-resource part per key, live and after reload.',
    limits: [
      'The executor stamps toolCallId, so an emission cannot break it (stored junk covers it). Same runs as reload equals live.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleUiResourceEvent',
  ],
  ...reading('run errors', 'live chat', 'reload chat', 'shown ui-resources'),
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

const FOREIGN = 'a foreign ui-resource attaches to the active assistant message'

oracleProperty<History, Expected>({
  id: 'chat-reload/foreign-ui-resource',
  law: {
    statement:
      'For every ui-resource event of an AG-UI stream, the resource attaches once per key (tool call id, tool name, uri) to the message that owns its tool call, or, when no message owns it, to the active assistant message; with no message to attach to, the event is dropped with a console warning. Each assistant message of the stream carries the model and response id that its call RUN_FINISHED names, and the metadata of its own events (its TEXT_MESSAGE_END, and the reasoning that joins it: inside one call, reasoning joins the open message), and a step that chat() did not make (one per graph node, as AG-UI allows) neither ends a message nor drops that metadata: each TEXT_MESSAGE_START is one message with its whole text. A TEXT_MESSAGE_END of a message the chat does not hold changes nothing and never throws: it warns once when the stream never started that message, and is silent when the app removed it.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: keep the fallback; a ui-resource event of a foreign AG-UI stream whose tool call is unmapped attaches to the active assistant message, once per key; the fallback paths, including the warning for a dropped event, are covered. docs/mcp/apps.md: the widget goes on the assistant message as a ui-resource part. 2026-12-16: the foreign-stream law checks the per-call message metadata (model, responseId) merged from RUN_FINISHED. Decision by Tom Beckenham (GitHub tombeckenham), 2026-12-25: StreamProcessor seals a message only at the STEP_FINISHED of a chat() model call; AG-UI says a step can be any node of a framework, so another step changes no message. Decision by Tom Beckenham (GitHub tombeckenham), 2026-12-26: an end of a message the chat does not hold is ignored, with a warning only when the stream never started it, because an app that clears the chat during a run is not an error. 2026-12-26: the metadata of the own events of a message (its TEXT_MESSAGE_END, and the reasoning content that joins it) merges onto that message.',
    limits: [
      'Foreign streams have one run (one call) with plain text messages and tool-call starts; every event has tool name "w". The warning is counted, not read. The only event of a message the chat does not hold is a TEXT_MESSAGE_END with metadata; the app removes a message only between its start and its end.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleUiResourceEvent',
    'src/activities/chat/stream/processor.ts#StreamProcessor.mergeMessageMetadata',
  ],
  ...reading('foreign error', 'foreign chat', 'foreign warnings'),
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
        'each dropped event, and each end of a message the stream never started, warns once, and no other event warns',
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
                ended: m.metadata?.tanstack?.ended,
                thought: m.metadata?.tanstack?.thought,
                text: m.parts
                  .map((p) => (p.type === 'text' ? p.content : ''))
                  .join(''),
              },
            ]),
        ),
        expected.foreign.calls,
        'a message lacks the model or response id of the call that made it, or the metadata of its own events, or a step that chat() did not make split or ended it',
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
      "For every chat() run, the public stream starts with its one RUN_STARTED, so every event of the run comes after it, also in a resumed request; and each model call that sends output is one AG-UI step: STEP_STARTED before its first model event, its model events inside, and STEP_FINISHED with the same stepName and the call finish reason before the next step or RUN_FINISHED. On a durable takeover the stream is the event log the client reads: the first host's chunks, then each chunk the second host does not mark as stored; the log has one RUN_STARTED also when the adapter sends none. When the adapter sends its RUN_STARTED before any other event of a request, the stream's RUN_STARTED is that one, with the adapter's own fields such as the model name (in metadata.tanstack).",
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17 (seventeenth round): in a resumed request RUN_STARTED comes first; every event of a run comes after its RUN_STARTED; the histories include a takeover of an adapter that sends no RUN_STARTED. 2026-12-16: this law is adopted; chat() emits STEP_STARTED / STEP_FINISHED around each model call, with that call finishReason, model and responseId on STEP_FINISHED, drops the step events an adapter sends itself, and StreamProcessor seals an assistant message on STEP_FINISHED. Decision by Tom Beckenham (GitHub tombeckenham), 2026-12-25: only the STEP_FINISHED of a chat() model call (its stepName from modelCallStepName) seals a message. 2026-12-15: RUN_STARTED comes first, also in outputSchema runs. TextEngine.modelStep: on a takeover, a step event that a stored chunk opens or closes is in the event log too, so the log does not get it a second time (test "marks the step events of a replayed stored prefix as stored too" in chat.test.ts). Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-26: a takeover whose log ends on the STEP_STARTED saved before the next chunk still has that step once (issue 2599). 2026-12-21 (eighteenth round, D17): the public RUN_STARTED keeps the own fields of the adapter, such as the model name; docs/adapters/anthropic.md: RUN_STARTED names the model of the call; docs/chat/stream-events.md: if the adapter does not send RUN_STARTED first, chat() sends its own, and TanStack extras live under metadata.tanstack.',
    limits: [
      'A failed model call ends the run with RUN_ERROR and no STEP_FINISHED; only the last model call of a run fails in these histories. A takeover replays the first model call of the first request, and the log ends right after one of its chunks.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.modelStep',
    'src/activities/chat/index.ts#TextEngine.streamModelResponse',
    'src/activities/chat/index.ts#TextEngine.startRun',
    // The structured call is a model call too. Its loop adopts a stored step.
    'src/activities/chat/index.ts#TextEngine.runStructuredFinalization',
  ],
  ...reading('run errors', 'stream lifecycle', 'run starts'),
  check: (_plan, observations, expected) => {
    const failed = setupFailure(observations, STEPS, expected)
    if (failed) return failed
    // The adapter's RUN_STARTED came first: the stream sends that one.
    const runStarts = (seen(observations, 'run starts')?.value ?? []) as Array<{
      adapter: unknown
      stream: unknown
    }>
    const lost = runStarts.findIndex(
      (start) => start.adapter !== null && start.stream !== start.adapter,
    )
    if (lost !== -1)
      return violation(
        'run starts',
        `request ${lost + 1} does not send the adapter's RUN_STARTED: ${JSON.stringify(runStarts[lost])}`,
        STEPS,
      )
    const events = seen(observations, 'stream lifecycle')
      ?.value as Array<string>
    const fail = (why: string) => violation('stream lifecycle', why, STEPS)
    const starts = events.filter((event) => event === 'RUN_STARTED').length
    if (events[0] !== 'RUN_STARTED' || starts !== 1)
      return fail(
        `the stream does not start with its one RUN_STARTED: ${events.slice(0, 3).join(', ')}`,
      )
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
    {
      // A resumed request sends the answered call's result first.
      name: 'a resumed tool result comes before RUN_STARTED',
      law: STEPS,
      history: {
        constructed: 'the user answers an approval in a server thread 1',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stream lifecycle'
            ? { ...o, value: ['event', ...(o.value as Array<string>)] }
            : o,
        ),
    },
    {
      // chat() sends its own RUN_STARTED, without the adapter's model.
      name: "the stream's RUN_STARTED loses the adapter's model",
      law: STEPS,
      history: { constructed: 'a server tool returns the string 42' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'run starts'
            ? {
                ...o,
                value: (o.value as Array<{ adapter: unknown }>).map(
                  (start) => ({ ...start, stream: null }),
                ),
              }
            : o,
        ),
    },
    {
      // The second host sends a step the log holds already.
      name: 'a stored STEP_STARTED goes out again on a takeover',
      law: STEPS,
      history: { constructed: 'a takeover replays the first call 1' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'stream lifecycle') return o
          const events = [...(o.value as Array<string>)]
          const start = events.findIndex((e) => e.startsWith('STEP_STARTED'))
          events.splice(start + 2, 0, events[start] ?? '')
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
      'For every chat() run, failed or not, StreamProcessor fires onMessagesChange only when the messages changed, and fires onStreamEnd exactly once with the last assistant message the chat shows when the request wrote it, never with a dropped one; it does not fire when the chat shows no assistant message, or when the request wrote none (a blank answer that the chat drops leaves an earlier answer last, and that answer is not reported again). It fires while the processor reads the RUN_FINISHED that ends the run (a stop, an interrupt, or a loop stop), not later at the stream close; a failed run (RUN_ERROR) and a tool turn that hands its calls to the client end at the stream close. This holds also when the client gets the stream end of a request that middleware ended after its resumed tools a second time (a replay after a reconnect). A late snapshot that comes after the run, with no run open, is a load, as setMessages: no turn wrote it, so its stream end fires no onStreamEnd, and it clears the stream state the run left (no current assistant message, no content, no finish reason).',
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: onMessagesChange fires only when the messages changed; onStreamEnd fires exactly once with the last shown assistant message whenever one exists, and does not fire only when none is shown. 2026-12-21 (twenty-first round): a history where the same loop-stopped RUN_FINISHED reaches the processor twice, judged by this law; a history where a run ends, a late snapshot comes, and then the stream ends. Decision by Tom Beckenham (GitHub tombeckenham), 2026-12-25: onStreamEnd reports only an assistant message the request wrote; a request that writes none fires no onStreamEnd, so ChatClient.onFinish never reports an earlier turn again (ChatClient ends the request at its RUN_FINISHED, #421). A turn counts what changed since the last stream end or load, so the client's own answer between runs (an approval) is part of the next turn, and a snapshot with no run open is a load, as setMessages, prependMessages (an older page) or a new processor's initialMessages (a reopened chat), not a turn. 2026-12-22 (twenty-third round): onStreamEnd fires while the processor reads the RUN_FINISHED that ends the run (a stop, an interrupt, or a loop stop), not later at the stream close. A failed run (RUN_ERROR) and a tool turn that hands its calls to the client still end at the stream close. Authority: chat() ('A last one tells the client that the loop, not the model, ended the run') and ChatClient, which waits for onStreamEnd on subscribe/send sockets ('Subscribe/send sockets still wait for a request-ending terminal').",
    limits: [
      'Only the last model call of a run fails in these histories.',
      'chat() hands a client tool call over with an interrupt, so no history ends on a tool turn that hands its calls to the client.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.finalizeStream',
    // The loop-stop mark of a RUN_FINISHED marks a message once.
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleRunFinishedEvent',
  ],
  ...reading(
    'run errors',
    'unchanged changes',
    'live chat',
    'stream ends',
    'late snapshot state',
  ),
  histories: withStreamEnds,
  check: (plan, observations, expected) => {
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
      at: string
    }>
    // Exactly once with the last assistant message the chat shows, both when
    // it fires and at the end; never when the chat shows none, and never
    // when the last request wrote none (its blank answer is dropped). It fires
    // while the processor reads the RUN_FINISHED that ends the run; a failed
    // run ends at the stream close. A late snapshot with no run open is a
    // load, so its stream reports nothing.
    const last = live.findLast((m) => m.role === 'assistant')?.id
    const end = (at: string) =>
      last === undefined || takesBlankTurn(plan)
        ? []
        : [{ id: last, lastShown: last, at }]
    const fails = expected.runErrors.length > 0
    const own = end(fails ? STREAM_CLOSE : EventType.RUN_FINISHED)
    // A late snapshot clears what the run left in the stream state.
    const late = seen(observations, 'late snapshot state')
    return (
      (late === undefined
        ? undefined
        : differs(
            'late snapshot state',
            STREAM_END,
            late.value,
            { assistant: null, content: '', finishReason: null },
            'a late snapshot kept the stream state of the run',
          )) ??
      differs(
        'stream ends',
        STREAM_END,
        ends,
        own,
        'onStreamEnd did not fire once, when the run ends, with the last shown assistant message',
      ) ??
      pass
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
    {
      // A late snapshot of the same chat reports the run's answer again.
      name: 'a late snapshot reports the answer again',
      law: STREAM_END,
      history: {
        constructed: 'a late snapshot after the run, then the stream ends',
      },
      corrupt: (trace) => {
        const live = trace.find((o) => o.checkpoint === 'live chat')
          ?.value as Chat
        const last = live.findLast((m) => m.role === 'assistant')?.id ?? ''
        return trace.map((o) =>
          o.checkpoint === 'stream ends'
            ? {
                ...o,
                value: [
                  ...(o.value as Array<object>),
                  { id: last, lastShown: last, at: STREAM_CLOSE },
                ],
              }
            : o,
        )
      },
    },
    {
      // The run's finish reason outlives a late snapshot.
      name: 'a late snapshot keeps the finish reason',
      law: STREAM_END,
      history: {
        constructed: 'a late snapshot after the run, then the stream ends',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'late snapshot state'
            ? { ...o, value: { ...(o.value as object), finishReason: 'stop' } }
            : o,
        ),
    },
    {
      // The earlier answer reported again after a request that wrote none.
      name: 'onStreamEnd reports an earlier answer after a blank turn',
      law: STREAM_END,
      history: {
        constructed:
          'the user sends another message and the model answers blank',
      },
      corrupt: (trace) => {
        const live = trace.find((o) => o.checkpoint === 'live chat')
          ?.value as Chat
        const last = live.findLast((m) => m.role === 'assistant')?.id ?? ''
        return trace.map((o) =>
          o.checkpoint === 'stream ends'
            ? {
                ...o,
                value: [
                  { id: last, lastShown: last, at: EventType.RUN_FINISHED },
                ],
              }
            : o,
        )
      },
    },
    {
      // The loop-stopped RUN_FINISHED read as a tool turn that waits for the
      // stream close.
      name: 'onStreamEnd waits for the stream close after a loop stop',
      law: STREAM_END,
      history: { constructed: 'the loop stops after a server round' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stream ends'
            ? {
                ...o,
                value: (o.value as Array<object>).map((end) => ({
                  ...end,
                  at: STREAM_CLOSE,
                })),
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
      "For every chat() run whose adapter passes a child run through (chunks tagged with its subagentRunId), the child's chunks never enter the parent's own message, live or stored: the live chat shows them only on the child's card, also the client's answer to a tool call of the child, and the card stays on the message of the model call that passed the child through, with that call's id; no stored row holds the child's text, message ids, tool calls or call data (model, stop reason); nor does any row that the chat the client sends back makes, as UI messages or on the AG-UI wire.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL2, subagent C): chunks tagged with subagentRunId never enter the parent's own message, live or stored; ai-persistence stores the child's card, as for native subagents. 2026-12-16: only native subagent cards become text in the parent's stored row; harness cards stay cards. 2026-12-21 (eighteenth round): a harness card in the chat that the client sends back, also on the AG-UI wire (D4). 2026-12-21 (nineteenth round): the card stays on the message of the call that passed it through, with that call's id.",
    limits: [
      'One child run with text, with or without thinking or a last call of a client tool that the client answers after the run, in the first model call, also when that is the native outputSchema call; the card itself is restored by ai-persistence (its own oracle).',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
    // A harness child can run in the structured-output call too.
    'src/activities/chat/index.ts#TextEngine.runStructuredFinalization',
    // The rows that the chat the client sends back makes, on the AG-UI
    // wire too (D4).
    'src/activities/chat/messages.ts#convertMessagesToModelMessages',
  ],
  ...reading('run errors', 'live chat', 'stored transcript', 'chat sent back'),
  histories: withHarnessFirst,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, CHILD_APART, expected)
    if (failed) return failed
    if (!hasHarnessChild(plan)) return pass
    const sentBack = seen(observations, 'chat sent back')?.value as
      | { error?: string }
      | undefined
    if (sentBack?.error !== undefined)
      return violation(
        'chat sent back',
        `the chat the client sends back throws: ${sentBack.error}`,
        CHILD_APART,
      )
    const live = seen(observations, 'live chat')?.value as Chat
    const cards = live.flatMap((m) =>
      m.parts.filter((part) => part.type === 'subagent'),
    )
    const card = (cards[0]?.subagent ?? {}) as {
      name?: string
      status?: string
      messages?: Chat
    }
    // The card stays on the message of the call that passed the child
    // through, with that call's id: the id chat() stores for the call. In a
    // run of one request, that is its first stored row (the first model
    // call passes the child through).
    const storedRows = (seen(observations, 'stored transcript')?.value ??
      []) as Array<{ role: string; id?: string }>
    const callMessage =
      harnessCallMessageId(plan) ??
      (plan.approval === null && plan.takeover === null && !lastCallFails(plan)
        ? storedRows.find((row) => row.role === 'assistant')?.id
        : undefined)
    const host = live.find((m) =>
      m.parts.some((part) => part.type === 'subagent'),
    )
    if (callMessage !== undefined && host?.id !== callMessage)
      return violation(
        'live chat',
        `the child's card sits on ${String(host?.id)}, not on the message of its call, ${callMessage}`,
        CHILD_APART,
      )
    // The child's text and thinking, and each call with the output it shows.
    const childParts = (card.messages ?? []).flatMap((m) =>
      m.parts.flatMap((part) =>
        part.type === 'tool-result'
          ? []
          : part.type === 'tool-call'
            ? [{ tool: part.name, output: part.output }]
            : [part.content],
      ),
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
    // The stored rows, and the rows of the chat the client sends back.
    const stored = JSON.stringify([
      seen(observations, 'stored transcript')?.value,
      sentBack,
    ])
    const leaked = [
      CHILD_TEXT,
      CHILD_THINKING,
      CHILD_CALL,
      CHILD_ANSWER,
      'sa-msg',
      'sa-thinking',
      `"stopReason":"${CHILD_STOP}"`,
      'child-model',
    ].find((mark) => own.includes(mark) || stored.includes(mark))
    const asks = plan.harnessChild === 'client call'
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
          // The client's answer to the child's call shows on the card.
          childParts: [
            ...(plan.harnessChild === 'thinking' ? [CHILD_THINKING] : []),
            CHILD_TEXT,
            ...(asks ? [{ tool: 'ask', output: CHILD_ANSWER }] : []),
          ],
          childFinish: [asks ? 'tool_calls' : 'stop'],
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
    {
      // A blank answer gives the card's message back to a generated id.
      name: "the child's card leaves the message of its call",
      law: CHILD_APART,
      history: { constructed: 'a harness child before a blank answer' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) =>
                  m.parts.some((part) => part.type === 'subagent')
                    ? { ...m, id: 'msg-generated' }
                    : m,
                ),
              }
            : o,
        ),
    },
    {
      // The server folds the harness card into the parent's history.
      name: "the wire rows of the chat sent back take the child's text",
      law: CHILD_APART,
      history: { constructed: 'a harness child thinks in a tool round' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'chat sent back'
            ? {
                ...o,
                value: {
                  ...(o.value as object),
                  wire: [{ role: 'assistant', content: CHILD_TEXT }],
                },
              }
            : o,
        ),
    },
    {
      name: "the client's answer never reaches the child's card",
      law: CHILD_APART,
      history: {
        constructed: 'a harness child calls a client tool in a tool round',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'live chat'
            ? {
                ...o,
                value: JSON.parse(
                  JSON.stringify(o.value).replaceAll(
                    `"output":"${CHILD_ANSWER}"`,
                    '"output":null',
                  ),
                ),
              }
            : o,
        ),
    },
  ],
})

const PROMISED = 'a run that does not stream counts every chunk'

/** A chat() run with an outputSchema that does not stream: chat() returns a
 * Promise. The native structured call is the run's only model call. */
interface PromisedRun {
  /** A harness child that the adapter passes through before the answer: its
   * text, and with `activity` also an activity snapshot. */
  child: 'none' | 'text' | 'activity'
  /** The JSON answer comes in this many text deltas. */
  answerDeltas: number
}

interface PromisedExpected {
  /** The chunks that middleware sees, in order. */
  chunks: number
  /** The run's activities hold the child's activity. */
  activity: boolean
}

const promisedRun: fc.Arbitrary<PromisedRun> = fc.record({
  child: fc.constantFrom('none' as const, 'text' as const, 'activity' as const),
  answerDeltas: fc.integer({ min: 1, max: 3 }),
})

const PROMISED_STATES = [
  'no harness child',
  'a harness child with text',
  'a harness child sends an activity',
  'the answer comes in several deltas',
] as const

function promisedStates(plan: PromisedRun): Array<string> {
  return [
    ...(plan.child === 'none' ? [PROMISED_STATES[0]] : []),
    ...(plan.child === 'text' ? [PROMISED_STATES[1]] : []),
    ...(plan.child === 'activity' ? [PROMISED_STATES[2]] : []),
    ...(plan.answerDeltas > 1 ? [PROMISED_STATES[3]] : []),
  ]
}

const PROMISED_ANSWER = '{"a":1}'

/** The child's activity, as the adapter sends it. */
const CHILD_ACTIVITY = {
  messageId: 'child-activity',
  activityType: 'progress',
  content: { done: 1 },
}

/** The events of the native structured call, as the adapter sends them. */
function promisedScript(plan: PromisedRun): Array<StreamChunk> {
  const at = { timestamp: 0 }
  const child = { ...at, subagentRunId: 'sa-1' }
  const childEvents: Array<StreamChunk> =
    plan.child === 'none'
      ? []
      : [
          { ...child, type: EventType.SUBAGENT_STARTED, name: 'helper' },
          {
            ...child,
            type: EventType.TEXT_MESSAGE_START,
            messageId: 'sa-msg',
            role: 'assistant',
          },
          {
            ...child,
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'sa-msg',
            delta: CHILD_TEXT,
          },
          { ...child, type: EventType.TEXT_MESSAGE_END, messageId: 'sa-msg' },
          ...(plan.child === 'activity'
            ? [
                {
                  ...child,
                  type: EventType.ACTIVITY_SNAPSHOT,
                  ...CHILD_ACTIVITY,
                } satisfies StreamChunk,
              ]
            : []),
          { ...child, type: EventType.SUBAGENT_FINISHED },
        ]
  // The answer's JSON, cut into deltas.
  const cut = Math.ceil(PROMISED_ANSWER.length / plan.answerDeltas)
  const deltas = Array.from({ length: plan.answerDeltas }, (_, i) =>
    PROMISED_ANSWER.slice(i * cut, (i + 1) * cut),
  )
  return [
    { ...at, type: EventType.RUN_STARTED, runId: 'run-1', threadId: 'desk' },
    ...childEvents,
    {
      ...at,
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'answer',
      role: 'assistant',
    },
    ...deltas.map(
      (delta): StreamChunk => ({
        ...at,
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'answer',
        delta,
      }),
    ),
    { ...at, type: EventType.TEXT_MESSAGE_END, messageId: 'answer' },
    {
      ...at,
      type: EventType.CUSTOM,
      name: 'structured-output.complete',
      value: { object: { a: 1 }, raw: PROMISED_ANSWER },
    },
    {
      ...at,
      type: EventType.RUN_FINISHED,
      runId: 'run-1',
      threadId: 'desk',
      finishReason: 'stop',
    },
  ]
}

/** A model whose native structured call plays the plan's script. */
function promisedAdapter(plan: PromisedRun): AnyTextAdapter {
  return {
    kind: 'text',
    name: 'promised',
    model: 'test-model',
    '~types': {
      providerOptions: undefined,
      inputModalities: undefined,
      messageMetadataByModality: undefined,
      toolCapabilities: undefined,
      toolCallMetadata: undefined,
      systemPromptMetadata: undefined,
    },
    chatStream: () => (async function* () {})(),
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
    structuredOutputStream: () =>
      (async function* () {
        await Promise.resolve()
        yield* promisedScript(plan)
      })(),
  } satisfies AnyTextAdapter
}

function promisedModel(plan: PromisedRun): PromisedExpected {
  return {
    chunks: promisedScript(plan).length,
    activity: plan.child === 'activity',
  }
}

async function promisedDriver(
  plan: PromisedRun,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const chunks: Array<{ type: string; chunkIndex: number }> = []
  let activities: unknown = null
  try {
    const result = await chat({
      adapter: promisedAdapter(plan),
      threadId: 'desk',
      runId: 'run-1',
      messages: [{ role: 'user', content: 'Go' }],
      outputSchema: z.object({ a: z.number() }),
      middleware: [
        {
          name: 'recorder',
          onChunk: (ctx, chunk) => {
            chunks.push({ type: chunk.type, chunkIndex: ctx.chunkIndex })
          },
          onFinish: (ctx) => {
            activities = JSON.parse(JSON.stringify(ctx.activities))
          },
        },
      ],
    })
    observe('result', result)
  } catch (error) {
    observe('run error', error instanceof Error ? error.message : String(error))
  }
  observe('middleware chunks', chunks)
  observe('activities', activities)
}

oracleProperty<PromisedRun, PromisedExpected>({
  id: 'chat-reload/promised-chunk-index',
  law: {
    statement:
      "For every chat() run with an outputSchema that does not stream (chat() returns a Promise), middleware sees each chunk of the run with ctx.chunkIndex the count of chunks the run sent before it (0, 1, 2, and so on), as in a streamed run, also the chunks of a harness child that the adapter passes through; and the run records that child's activity events (ctx.activities), as a streamed run does.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-21 (twentieth round): in a non-streamed outputSchema run, middleware sees every chunk with an increasing ctx.chunkIndex, and a harness child's activity events are recorded. docs/advanced/middleware-advanced.md: chunkIndex is how many chunks the run sent so far.",
    limits:
      "The native structured call is the run's only model call (no tools), so every chunk it sends goes out; it answers with valid JSON. The child sends one text message and at most one activity snapshot. A run with an agent loop before the structured call, and a failed or invalid answer, are not run.",
  },
  owns: ['src/activities/chat/index.ts#TextEngine.runStructuredFinalization'],
  histories: {
    arbitrary: promisedRun,
    states: [...PROMISED_STATES],
    runs: 15,
    fixedSeeds: [20261221],
    constructed: [
      {
        name: 'a harness child sends an activity before a cut answer',
        enters: [PROMISED_STATES[2], PROMISED_STATES[3]],
        build: (): PromisedRun => ({ child: 'activity', answerDeltas: 2 }),
      },
      {
        name: 'a harness child sends text before the answer',
        enters: [PROMISED_STATES[1]],
        build: (): PromisedRun => ({ child: 'text', answerDeltas: 1 }),
      },
      {
        name: 'the answer alone',
        enters: [PROMISED_STATES[0]],
        build: (): PromisedRun => ({ child: 'none', answerDeltas: 1 }),
      },
    ],
  },
  model: promisedModel,
  driver: promisedDriver,
  reached: (plan: PromisedRun) => promisedStates(plan),
  check: (_plan, observations, expected) => {
    const error = seen(observations, 'run error')
    if (error)
      return violation(
        'run error',
        `the run failed: ${String(error.value)}`,
        PROMISED,
      )
    const chunks = (seen(observations, 'middleware chunks')?.value ??
      []) as Array<{ type: string; chunkIndex: number }>
    const counted = differs(
      'middleware chunks',
      PROMISED,
      chunks.map((chunk) => chunk.chunkIndex),
      Array.from({ length: expected.chunks }, (_, i) => i),
      'middleware does not see each chunk with the count of the chunks before it',
    )
    if (counted) return counted
    const activities = (seen(observations, 'activities')?.value ?? []) as Array<
      Record<string, unknown>
    >
    const recorded = activities.some(
      (activity) =>
        activity.id === CHILD_ACTIVITY.messageId &&
        activity.activityType === CHILD_ACTIVITY.activityType &&
        JSON.stringify(activity.content) ===
          JSON.stringify(CHILD_ACTIVITY.content) &&
        activity.subagentRunId === 'sa-1',
    )
    return recorded === expected.activity
      ? pass
      : violation(
          'activities',
          expected.activity
            ? `the run does not record the harness child's activity: ${JSON.stringify(activities)}`
            : `the run records an activity that no child sent: ${JSON.stringify(activities)}`,
          PROMISED,
        )
  },
  calibrations: [
    {
      name: "the child's chunks are not counted",
      law: PROMISED,
      history: {
        constructed: 'a harness child sends an activity before a cut answer',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'middleware chunks'
            ? {
                ...o,
                value: (
                  o.value as Array<{ type: string; chunkIndex: number }>
                ).map((chunk) => ({ ...chunk, chunkIndex: 0 })),
              }
            : o,
        ),
    },
    {
      name: "the child's activity is not recorded",
      law: PROMISED,
      history: {
        constructed: 'a harness child sends an activity before a cut answer',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'activities' ? { ...o, value: [] } : o,
        ),
    },
  ],
})

const ONE_RUN_ID =
  "every RUN_FINISHED and RUN_ERROR names the run of the stream's RUN_STARTED"

/**
 * One chat() request. The adapter can start each call's run itself, as Chat
 * Completions and Groq do, or send no RUN_STARTED; it names each run the
 * request's, or one of its own, as Chat Completions does when the caller
 * sends no runId. The run ends with an answer, a structured-output
 * finalization (tools configured, none called in the last call), an approval
 * the run waits on, or a failed last call.
 */
interface NamedRun {
  /** The model calls: a server tool call before the last call, or the last call alone. */
  calls: 1 | 2
  /** Who sends the run's RUN_STARTED: chat(), or the adapter at the start of each call. */
  starts: 'chat' | 'adapter'
  /** The run id that the adapter puts on its run events: the request's, or one of its own for each call. */
  names: 'request' | 'own'
  /** Whether the caller passes a runId. Without one, the adapter and the structured fallback name a run of their own. */
  caller: 'runId' | 'none'
  /** How the last call ends the run. With 'structured-fails', the request
   * has no tools, so the adapter's own structured stream is the only call,
   * and it fails before any output: calls, starts and takeover do not apply. */
  ending: 'answer' | 'structured' | 'structured-fails' | 'approval' | 'error'
  /** A durable takeover: the second host replays the first call's RUN_STARTED
   * and tool call marked as stored, and middleware drops them from the live
   * stream, as withSandbox does. The event log holds that RUN_STARTED. Only
   * with an adapter that starts its runs and a tool call before the last call. */
  takeover: boolean
}

/** Whether the run is a takeover, as the plan allows one. */
const takesOver = (plan: NamedRun) =>
  plan.takeover &&
  modelCalls(plan) &&
  plan.starts === 'adapter' &&
  plan.calls === 2

/** Whether the request makes its model calls: it has tools, so it does. */
const modelCalls = (plan: NamedRun) => plan.ending !== 'structured-fails'

/** The usage each model call reports on its RUN_FINISHED, in TanStack form. */
const CALL_USAGE = { promptTokens: 3, completionTokens: 2, totalTokens: 5 }

/** The chunks of the first call that a takeover replays as stored: RUN_STARTED and the tool call. */
const STORED_CHUNKS = 4

const namedRun: fc.Arbitrary<NamedRun> = fc.record({
  calls: fc.constantFrom(1 as const, 2 as const),
  starts: fc.constantFrom('chat' as const, 'adapter' as const),
  names: fc.constantFrom('request' as const, 'own' as const),
  caller: fc.constantFrom('runId' as const, 'none' as const),
  ending: fc.constantFrom(
    'answer' as const,
    'structured' as const,
    'structured-fails' as const,
    'approval' as const,
    'error' as const,
  ),
  takeover: fc.boolean(),
})

const NAMED_STATES = [
  'the adapter names the request run',
  'the adapter names a run of its own',
  'a tool call before the last call',
  'the adapter starts each run',
  'a structured-output finalization ends the run',
  'an approval ends the run',
  'the last call fails',
  'a takeover replays the start of the first call',
  "the adapter's structured stream fails before any output",
] as const

/** Whether the adapter names a run of its own: it does, or the caller gave no run id for it to name. */
const ownNames = (plan: NamedRun) =>
  plan.names === 'own' || plan.caller === 'none'

const namedStates = (plan: NamedRun) => [
  ownNames(plan) ? NAMED_STATES[1] : NAMED_STATES[0],
  ...(modelCalls(plan) && plan.calls === 2 ? [NAMED_STATES[2]] : []),
  ...(modelCalls(plan) && plan.starts === 'adapter' ? [NAMED_STATES[3]] : []),
  ...(plan.ending === 'structured' ? [NAMED_STATES[4]] : []),
  ...(plan.ending === 'approval' ? [NAMED_STATES[5]] : []),
  ...(plan.ending === 'error' ? [NAMED_STATES[6]] : []),
  ...(takesOver(plan) ? [NAMED_STATES[7]] : []),
  ...(plan.ending === 'structured-fails' ? [NAMED_STATES[8]] : []),
]

/** A model whose run events start and name each call's run as the plan says.
 * On a takeover, the first call's stored chunks go to `log` (the event log
 * holds them) and to chat() marked as stored replays. */
function namedAdapter(
  plan: NamedRun,
  log: (chunk: StreamChunk) => void,
): AnyTextAdapter {
  let call = 0
  return {
    kind: 'text',
    name: 'named',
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
      const n = ++call
      const at = { timestamp: 0 }
      const runId =
        plan.names === 'own' || options.runId === undefined
          ? `adapter-run-${n}`
          : options.runId
      const threadId = options.threadId ?? 'desk'
      const last = n === plan.calls
      const toolCall = (toolCallId: string, toolCallName: string) =>
        [
          { ...at, type: EventType.TOOL_CALL_START, toolCallId, toolCallName },
          { ...at, type: EventType.TOOL_CALL_ARGS, toolCallId, delta: '{}' },
          { ...at, type: EventType.TOOL_CALL_END, toolCallId },
        ] satisfies Array<StreamChunk>
      const start: Array<StreamChunk> =
        plan.starts === 'adapter'
          ? [{ ...at, type: EventType.RUN_STARTED, runId, threadId }]
          : []
      const finish = (finishReason: 'tool_calls' | 'stop'): StreamChunk => ({
        ...at,
        type: EventType.RUN_FINISHED,
        runId,
        threadId,
        finishReason,
        usage: CALL_USAGE,
      })
      const body: Array<StreamChunk> = !last
        ? [...toolCall('call-1', 'lookup'), finish('tool_calls')]
        : plan.ending === 'approval'
          ? [...toolCall('call-2', 'confirm'), finish('tool_calls')]
          : plan.ending === 'error'
            ? [
                {
                  ...at,
                  type: EventType.RUN_ERROR,
                  runId,
                  message: 'model failed',
                },
              ]
            : [
                {
                  ...at,
                  type: EventType.TEXT_MESSAGE_START,
                  messageId: `answer-${n}`,
                  role: 'assistant',
                },
                {
                  ...at,
                  type: EventType.TEXT_MESSAGE_CONTENT,
                  messageId: `answer-${n}`,
                  delta: 'Done',
                },
                {
                  ...at,
                  type: EventType.TEXT_MESSAGE_END,
                  messageId: `answer-${n}`,
                },
                finish('stop'),
              ]
      // Each call also sends an event of its own that names its run.
      const note = {
        ...at,
        type: EventType.CUSTOM,
        name: 'call',
        value: n,
        runId,
      } as StreamChunk
      const chunks = [...start, ...body.slice(0, -1), note, ...body.slice(-1)]
      const stored = takesOver(plan) && n === 1 ? STORED_CHUNKS : 0
      return (async function* () {
        await Promise.resolve()
        for (const [index, chunk] of chunks.entries()) {
          if (index >= stored) {
            yield chunk
            continue
          }
          log(chunk)
          yield asStoredReplay(chunk)
        }
      })()
    },
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
    ...(plan.ending === 'structured-fails'
      ? {
          structuredOutputStream: () => {
            const runId = ownNames(plan) ? 'adapter-run-structured' : 'run-1'
            return (async function* (): AsyncGenerator<StreamChunk> {
              await Promise.resolve()
              yield {
                type: EventType.RUN_ERROR,
                runId,
                message: 'structured call failed',
                timestamp: 0,
              } as StreamChunk
            })()
          },
        }
      : {}),
  } satisfies AnyTextAdapter
}

async function namedDriver(
  plan: NamedRun,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const runs: Array<{ type: string; runId: string | undefined }> = []
  const named: Array<string> = []
  const usages: Array<unknown> = []
  const inputs: Array<unknown> = []
  // The event log: the stored RUN_STARTED of a takeover, then the live stream.
  const logged = (chunk: StreamChunk) => {
    if (chunk.type === EventType.RUN_STARTED)
      runs.push({ type: chunk.type, runId: chunk.runId })
  }
  const tools = [
    {
      name: 'lookup',
      description: 'Looks up',
      execute: async () => 'found',
    },
    {
      name: 'confirm',
      description: 'Runs once the user approves it',
      needsApproval: true,
      execute: async () => 'confirmed',
    },
  ]
  try {
    const stream = chat({
      adapter: namedAdapter(plan, logged),
      threadId: 'desk',
      ...(takesOver(plan) ? { middleware: [DROP_STORED_REPLAYS] } : {}),
      ...(plan.caller === 'runId' ? { runId: 'run-1' } : {}),
      messages: [{ role: 'user', content: 'Go' }],
      ...(modelCalls(plan) ? { tools } : {}),
      ...(plan.ending === 'structured' || plan.ending === 'structured-fails'
        ? { outputSchema: z.object({}), stream: true as const }
        : {}),
    })
    for await (const chunk of stream) {
      if (chunk.type === EventType.RUN_FINISHED && chunk.usage !== undefined)
        usages.push(chunk.usage)
      if (chunk.type === EventType.TOOL_CALL_END) inputs.push(chunk.input)
      if (
        chunk.type === EventType.RUN_STARTED ||
        chunk.type === EventType.RUN_FINISHED
      )
        runs.push({ type: chunk.type, runId: chunk.runId })
      else if (chunk.type === EventType.RUN_ERROR)
        runs.push({
          type: chunk.type,
          runId: chunk.runId ?? chunk.metadata?.tanstack?.runId,
        })
      // Any other event that names a run (structured output does).
      else if (
        'metadata' in chunk &&
        chunk.metadata?.tanstack?.runId !== undefined
      )
        named.push(chunk.metadata.tanstack.runId)
    }
  } catch (error) {
    observe('run error', error instanceof Error ? error.message : String(error))
  }
  // chat() and the structured fallback make a random run id when the caller
  // sends none. Each such id gets a label by first appearance, so a replay
  // records the same trace and two different minted runs still differ.
  const minted = new Map<string, string>()
  const label = (runId: string | undefined) =>
    runId === undefined || runId === 'run-1' || runId.startsWith('adapter-run-')
      ? runId
      : (minted.get(runId) ??
        minted.set(runId, `minted-${minted.size + 1}`).get(runId))
  observe(
    'run events',
    runs.map((event) => ({ ...event, runId: label(event.runId) })),
  )
  observe('named runs', [...new Set(named.map(label))])
  observe('in-process shapes', { usages, inputs })
}

/**
 * The model: the terminal events of the stream, in order. Each call but the
 * last ends a tool turn with RUN_FINISHED; the last call ends the run with
 * RUN_FINISHED (an answer, the finalization's, or the approval's interrupt)
 * or with RUN_ERROR. The stream's run is the adapter's first run when it
 * starts runs itself (its RUN_STARTED is the stream's), and the request's
 * when chat() starts it; a request with no caller runId has a run id that
 * chat() makes, so the model names no literal id for it.
 */
interface NamedExpected {
  terminals: Array<string>
  runId: string | null
}

const namedModel = (plan: NamedRun): NamedExpected => ({
  terminals: !modelCalls(plan)
    ? [EventType.RUN_ERROR]
    : [
        ...Array.from(
          { length: plan.calls - 1 },
          (): string => EventType.RUN_FINISHED,
        ),
        plan.ending === 'error' ? EventType.RUN_ERROR : EventType.RUN_FINISHED,
      ],
  runId:
    modelCalls(plan) && plan.starts === 'adapter'
      ? ownNames(plan)
        ? 'adapter-run-1'
        : 'run-1'
      : plan.caller === 'runId'
        ? 'run-1'
        : null,
})

/** The histories that enter each state of a named run. */
const NAMED_CONSTRUCTED = [
  {
    name: 'the adapter names its own run on each call',
    enters: [NAMED_STATES[1], NAMED_STATES[2]],
    build: (): NamedRun => ({
      calls: 2,
      starts: 'chat',
      names: 'own',
      caller: 'runId',
      ending: 'answer',
      takeover: false,
    }),
  },
  {
    name: 'the adapter names the request run',
    enters: [NAMED_STATES[0]],
    build: (): NamedRun => ({
      calls: 1,
      starts: 'chat',
      names: 'request',
      caller: 'runId',
      ending: 'answer',
      takeover: false,
    }),
  },
  {
    name: 'an adapter that starts its runs ends with a structured finalization',
    enters: [NAMED_STATES[1], NAMED_STATES[3], NAMED_STATES[4]],
    build: (): NamedRun => ({
      calls: 1,
      starts: 'adapter',
      names: 'request',
      caller: 'none',
      ending: 'structured',
      takeover: false,
    }),
  },
  {
    name: 'an adapter that starts its runs names a run of its own after a tool call',
    enters: [NAMED_STATES[1], NAMED_STATES[2], NAMED_STATES[3]],
    build: (): NamedRun => ({
      calls: 2,
      starts: 'adapter',
      names: 'own',
      caller: 'runId',
      ending: 'answer',
      takeover: false,
    }),
  },
  {
    name: 'an approval ends a run that the adapter names',
    enters: [NAMED_STATES[1], NAMED_STATES[5]],
    build: (): NamedRun => ({
      calls: 1,
      starts: 'chat',
      names: 'own',
      caller: 'runId',
      ending: 'approval',
      takeover: false,
    }),
  },
  {
    name: 'the first call fails with a run of its own',
    enters: [NAMED_STATES[1], NAMED_STATES[6]],
    build: (): NamedRun => ({
      calls: 1,
      starts: 'chat',
      names: 'own',
      caller: 'runId',
      ending: 'error',
      takeover: false,
    }),
  },
  {
    name: "the adapter's structured stream fails before any output",
    enters: [NAMED_STATES[1], NAMED_STATES[8]],
    build: (): NamedRun => ({
      calls: 1,
      starts: 'chat',
      names: 'own',
      caller: 'runId',
      ending: 'structured-fails',
      takeover: false,
    }),
  },
  {
    name: 'a takeover replays the start of a run that the adapter names',
    enters: [
      NAMED_STATES[1],
      NAMED_STATES[2],
      NAMED_STATES[3],
      NAMED_STATES[7],
    ],
    build: (): NamedRun => ({
      calls: 2,
      starts: 'adapter',
      names: 'own',
      caller: 'runId',
      ending: 'answer',
      takeover: true,
    }),
  },
]

oracleProperty<NamedRun, NamedExpected>({
  id: 'chat-reload/run-finished-names-the-run',
  law: {
    statement:
      'For every chat() run, the stream has one RUN_STARTED, and each RUN_FINISHED, RUN_ERROR and other event of the stream that names a run (an adapter CUSTOM event can) names that run, whoever started it: chat(), or the adapter at the start of its first call. This holds also when the adapter names a run of its own on each call, when a structured-output finalization ends the run, when the run waits on an approval, and when the last call fails, and on a durable takeover whose event log holds the RUN_STARTED (the stream does not send it again).',
    authority:
      'docs/chat/stream-events.md: a run (runId) spans RUN_STARTED to RUN_FINISHED (or RUN_ERROR), and if the adapter does not send RUN_STARTED first, chat() sends its own. Decision by Tom Beckenham (GitHub tombeckenham), 2026-12-25: every RUN_FINISHED and RUN_ERROR of the stream names the run of its one RUN_STARTED, also when the adapter started that run and names each later call, or the structured finalization, with a run of its own. Decision by Tom Beckenham, 2026-12-25 (later): every other event that names a run (an adapter CUSTOM event) names that run too, so a client sees one run id in the stream.',
    limits:
      "One or two model calls; the first of two calls a server tool. Each call sends one CUSTOM event that names its run, before its last event. The last call fails before any output. The structured finalization uses the fallback stream (an adapter with no structuredOutputStream), except in a request with no tools, where the adapter's own structured stream fails before any output. A takeover replays the RUN_STARTED and tool call of the first call, not its RUN_FINISHED; the run events are those of the event log (the stored RUN_STARTED, then the live stream).",
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.ofPublicRun',
    'src/activities/chat/index.ts#TextEngine.startRun',
  ],
  histories: {
    arbitrary: namedRun,
    states: [...NAMED_STATES],
    runs: 20,
    fixedSeeds: [20261221],
    constructed: NAMED_CONSTRUCTED,
  },
  model: namedModel,
  driver: namedDriver,
  reached: (plan: NamedRun) => namedStates(plan),
  check: (plan, observations, expected) => {
    const error = seen(observations, 'run error')
    if (error && plan.ending !== 'error')
      return violation(
        'run error',
        `the run failed: ${String(error.value)}`,
        ONE_RUN_ID,
      )
    const runs = (seen(observations, 'run events')?.value ?? []) as Array<{
      type: string
      runId: string | undefined
    }>
    const start = runs[0]
    if (start?.type !== EventType.RUN_STARTED)
      return violation(
        'run events',
        `the stream does not start with RUN_STARTED: ${JSON.stringify(runs)}`,
        ONE_RUN_ID,
      )
    const runId = expected.runId ?? start.runId
    const named = (seen(observations, 'named runs')?.value ?? []) as Array<
      string | undefined
    >
    return (
      differs(
        'named runs',
        ONE_RUN_ID,
        named,
        named.length === 0 ? [] : [runId],
        "an event names a run other than the stream's",
      ) ??
      differs(
        'run events',
        ONE_RUN_ID,
        runs,
        [
          { type: EventType.RUN_STARTED, runId },
          ...expected.terminals.map((type) => ({ type, runId })),
        ],
        "a run event does not name the run of the stream's RUN_STARTED",
      ) ??
      pass
    )
  },
  calibrations: [
    {
      name: "a RUN_FINISHED names the adapter's own run",
      law: ONE_RUN_ID,
      history: { constructed: 'the adapter names its own run on each call' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'run events'
            ? {
                ...o,
                value: (o.value as Array<{ type: string; runId: string }>).map(
                  (event) =>
                    event.type === EventType.RUN_FINISHED
                      ? { ...event, runId: 'adapter-run-1' }
                      : event,
                ),
              }
            : o,
        ),
    },
    {
      name: "the finalization's RUN_FINISHED names the fallback's run",
      law: ONE_RUN_ID,
      history: {
        constructed:
          'an adapter that starts its runs ends with a structured finalization',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'run events'
            ? {
                ...o,
                value: (o.value as Array<{ type: string; runId: string }>).map(
                  (event) =>
                    event.type === EventType.RUN_FINISHED
                      ? { ...event, runId: 'fallback-run' }
                      : event,
                ),
              }
            : o,
        ),
    },
    {
      name: "a CUSTOM event names the adapter's own run",
      law: ONE_RUN_ID,
      history: { constructed: 'the adapter names its own run on each call' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'named runs'
            ? {
                ...o,
                value: [...(o.value as Array<string>), 'adapter-run-1'],
              }
            : o,
        ),
    },
    {
      name: "the RUN_ERROR names the adapter's own run",
      law: ONE_RUN_ID,
      history: { constructed: 'the first call fails with a run of its own' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'run events'
            ? {
                ...o,
                value: (o.value as Array<{ type: string; runId: string }>).map(
                  (event) =>
                    event.type === EventType.RUN_ERROR
                      ? { ...event, runId: 'adapter-run-1' }
                      : event,
                ),
              }
            : o,
        ),
    },
  ],
})

const IN_PROCESS = 'in-process shapes'

oracleProperty<NamedRun, NamedExpected>({
  id: 'chat-reload/in-process-shapes',
  law: {
    statement:
      'For every chat() run, in process, each RUN_FINISHED that reports usage has it in TanStack form (promptTokens, completionTokens, totalTokens), as the adapter reported it, and each TOOL_CALL_END has `input`, parsed from the argument string. This holds for tool turns, an approval, a structured-output finalization and a takeover.',
    authority:
      'docs/chat/stream-events.md, In process and on the wire: in-process chat() has RUN_FINISHED usage as TanStack TokenUsage (promptTokens), and TOOL_CALL_END input parsed from the argument string; the spec usage array and no input are the wire shapes.',
    limits:
      'Each model call reports the same usage on its RUN_FINISHED; tool arguments are always {}. A RUN_FINISHED with no usage is not judged: a structured run sends only the finalization RUN_FINISHED, which reports none. On a takeover, the stored tool call does not reach the live stream.',
  },
  owns: ['src/activities/chat/index.ts#TextEngine.streamModelResponse'],
  histories: {
    arbitrary: namedRun,
    states: [...NAMED_STATES],
    runs: 20,
    fixedSeeds: [20261226],
    constructed: [
      ...NAMED_CONSTRUCTED,
      {
        name: 'a tool turn, then an approval',
        enters: [NAMED_STATES[0], NAMED_STATES[2], NAMED_STATES[5]],
        build: (): NamedRun => ({
          calls: 2,
          starts: 'chat',
          names: 'request',
          caller: 'runId',
          ending: 'approval',
          takeover: false,
        }),
      },
    ],
  },
  model: namedModel,
  driver: namedDriver,
  reached: (plan: NamedRun) => namedStates(plan),
  check: (plan, observations) => {
    const error = seen(observations, 'run error')
    if (error && plan.ending !== 'error')
      return violation(
        'run error',
        `the run failed: ${String(error.value)}`,
        IN_PROCESS,
      )
    const { usages, inputs } = (seen(observations, IN_PROCESS)?.value ?? {
      usages: [],
      inputs: [],
    }) as { usages: Array<unknown>; inputs: Array<unknown> }
    // A call that ends with RUN_FINISHED reports usage: every call but a
    // failing last one, when the request makes model calls. A structured run
    // sends only the finalization's RUN_FINISHED, which reports none.
    const finishes =
      !modelCalls(plan) || plan.ending === 'structured'
        ? 0
        : plan.calls - (plan.ending === 'error' ? 1 : 0)
    if (finishes > 0 && usages.length === 0)
      return violation(
        IN_PROCESS,
        'no RUN_FINISHED reports the usage the adapter sent',
        IN_PROCESS,
      )
    // The approval's tool call is live in every run that ends with one.
    if (plan.ending === 'approval' && inputs.length === 0)
      return violation(
        IN_PROCESS,
        'no TOOL_CALL_END reached the stream',
        IN_PROCESS,
      )
    return (
      differs(
        IN_PROCESS,
        IN_PROCESS,
        { usages, inputs },
        {
          usages: usages.map(() => CALL_USAGE),
          inputs: inputs.map(() => ({})),
        },
        'a RUN_FINISHED usage or TOOL_CALL_END input is not in its in-process form',
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'a RUN_FINISHED has the wire usage array',
      law: IN_PROCESS,
      history: { constructed: 'a tool turn, then an approval' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === IN_PROCESS
            ? {
                ...o,
                value: {
                  ...(o.value as { inputs: Array<unknown> }),
                  usages: [[{ type: 'input', tokens: 3 }]],
                },
              }
            : o,
        ),
    },
    {
      name: 'a TOOL_CALL_END has no input',
      law: IN_PROCESS,
      history: { constructed: 'a tool turn, then an approval' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === IN_PROCESS
            ? {
                ...o,
                value: {
                  ...(o.value as { usages: Array<unknown> }),
                  inputs: [undefined],
                },
              }
            : o,
        ),
    },
  ],
})

const SNAPSHOT_MID = 'a snapshot during a structured answer holds its text once'

/** A structured answer that a MESSAGES_SNAPSHOT of the chat interrupts. */
interface MidSnapshot {
  /** The bytes of filler in the answer's JSON. */
  filler: number
  /** The answer comes in deltas of this many bytes. */
  deltaBytes: number
  /** The snapshot comes after this many deltas (modulo their count). */
  after: number
}

const midSnapshot: fc.Arbitrary<MidSnapshot> = fc.record({
  filler: fc.integer({ min: 0, max: 600 }),
  deltaBytes: fc.integer({ min: 1, max: 24 }),
  after: fc.nat(),
})

/** The answer's JSON, its deltas, and the text sent before the snapshot. */
function midSnapshotScript(plan: MidSnapshot) {
  const answer = JSON.stringify({ words: 'x'.repeat(plan.filler) })
  const deltas = Array.from(
    { length: Math.ceil(answer.length / plan.deltaBytes) },
    (_, i) => answer.slice(i * plan.deltaBytes, (i + 1) * plan.deltaBytes),
  )
  const before = (plan.after % deltas.length) + 1
  return { answer, deltas, before, sent: deltas.slice(0, before).join('') }
}

// A long answer sends more than this many bytes before the snapshot.
const LONG_ANSWER_BYTES = 256

const MID_STATES = [
  'the snapshot comes early in the answer',
  'the snapshot comes after the first 256 bytes of a long answer',
] as const

const midStates = (plan: MidSnapshot) => [
  midSnapshotScript(plan).sent.length > LONG_ANSWER_BYTES
    ? MID_STATES[1]
    : MID_STATES[0],
]

async function midSnapshotDriver(
  plan: MidSnapshot,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const { deltas, before, sent } = midSnapshotScript(plan)
  const processor = new StreamProcessor()
  processor.addUserMessage('Go', 'user-1')
  const chat = uiMessagesToWire(processor.getMessages())
  const at = { timestamp: 0 }
  const run = { runId: 'run-1', threadId: 'desk' }
  const structured = () =>
    processor
      .getMessages()
      .find((message) => message.id === 'answer')
      ?.parts.find((part) => part.type === 'structured-output')
  const events: Array<StreamChunk> = [
    { ...at, ...run, type: EventType.RUN_STARTED },
    {
      ...at,
      type: EventType.CUSTOM,
      name: 'structured-output.start',
      value: { messageId: 'answer' },
    },
    {
      ...at,
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'answer',
      role: 'assistant',
    },
  ]
  for (const event of events) processor.processChunk(event)
  for (const [i, delta] of deltas.entries()) {
    processor.processChunk({
      ...at,
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'answer',
      delta,
    })
    // The server's chat at this point: its answer holds the text so far.
    if (i + 1 === before)
      processor.processChunk({
        ...at,
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          ...chat,
          {
            id: 'answer',
            role: 'assistant',
            content: '',
            metadata: {
              tanstack: {
                structuredOutput: { status: 'streaming', raw: sent },
              },
            },
          },
        ],
      })
  }
  processor.processChunk({
    ...at,
    type: EventType.TEXT_MESSAGE_END,
    messageId: 'answer',
  })
  observe('streamed answer', structured()?.raw ?? null)
}

oracleProperty<MidSnapshot, string>({
  id: 'chat-reload/structured-snapshot',
  law: {
    statement:
      'When a MESSAGES_SNAPSHOT comes while StreamProcessor streams a structured answer, and the snapshot holds the text of that answer so far, the structured-output part then holds each byte of the answer once: the text of the snapshot, then each delta that comes after it.',
    authority:
      'docs/chat/stream-events.md: a MESSAGES_SNAPSHOT replaces the streamed messages. AG-UI: MESSAGES_SNAPSHOT is the complete list of messages at that point. Text that the processor holds back to batch its updates is part of the streamed messages, so the snapshot replaces it too.',
    limits:
      'One structured answer with no tools and no other message, one snapshot that holds the user message and the answer so far, and no onStructuredOutputChange listener. The answer is observed when its TEXT_MESSAGE_END comes, before structured-output.complete sets the final raw text.',
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleMessagesSnapshotEvent',
  ],
  histories: {
    arbitrary: midSnapshot,
    states: [...MID_STATES],
    runs: 30,
    fixedSeeds: [20261226],
    constructed: [
      {
        name: 'a snapshot after the first 256 bytes of a long answer',
        enters: [MID_STATES[1]],
        build: (): MidSnapshot => ({ filler: 380, deltaBytes: 10, after: 30 }),
      },
      {
        name: 'a snapshot early in a short answer',
        enters: [MID_STATES[0]],
        build: (): MidSnapshot => ({ filler: 20, deltaBytes: 5, after: 1 }),
      },
    ],
  },
  model: (plan) => midSnapshotScript(plan).answer,
  driver: midSnapshotDriver,
  reached: midStates,
  check: (_plan, observations, expected) =>
    differs(
      'streamed answer',
      SNAPSHOT_MID,
      seen(observations, 'streamed answer')?.value,
      expected,
      'the structured-output part does not hold each byte of the answer once',
    ) ?? pass,
  calibrations: [
    {
      name: 'the buffered text comes again after the snapshot',
      law: SNAPSHOT_MID,
      history: {
        constructed: 'a snapshot after the first 256 bytes of a long answer',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'streamed answer'
            ? {
                ...o,
                value: `${String(o.value).slice(0, 60)}${String(o.value)}`,
              }
            : o,
        ),
    },
  ],
})
