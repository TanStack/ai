/**
 * This oracle owns what the live stream shows while a run goes on: the AG-UI
 * steps of `chat()`, the stream-end events of `StreamProcessor`, the
 * ui-resource parts of MCP Apps widgets, and the chunks of a child run that a
 * harness adapter passes through. It owns `TextEngine.modelStep` and the
 * ui-resource and stream-end paths of `processor.ts`.
 *
 * ```ts
 * chat({ outputSchema, stream: true })          // → RUN_STARTED first; one STEP_STARTED … STEP_FINISHED per model call
 * new StreamProcessor({ events })               // → onMessagesChange only on a change; onStreamEnd gets the last shown assistant message
 * ctx.emitCustomEvent('ui-resource', value)     // → one part per key; none when malformed
 * processor.processChunk(foreignUiResource)     // → on the owner, else the active message, once per key
 * adapter chunk { subagentRunId }               // → never in the parent's own message
 * ```
 *
 * Why does a later model call's thinking open a message of its own? The
 * processor seals an assistant message at `STEP_FINISHED`, so every model
 * call must be one step, and the stream must start with its one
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
 * the chat shows, never a dropped blank one (decision, 2026-12-16). A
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
 * of the processor's events, the shown ui-resource parts after each
 * emission, and a foreign stream fed to its own processor.
 *
 * Limits: only the last model call of a run fails. A foreign stream has one
 * run with plain text messages and tool-call starts, and the warning is
 * counted, not read. One child run, in the first model call; its call of a
 * client tool is answered after the run. A takeover log never ends with a
 * step event the first host saved before the next chunk: the second host
 * sends that step event again (waiting for the maintainer).
 */
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import {
  CROWDED_CHAT_LIMIT,
  CHILD_ANSWER,
  CHILD_CALL,
  CHILD_STOP,
  CHILD_TEXT,
  CHILD_THINKING,
  hasHarnessChild,
  lastCallFails,
  reading,
  seen,
  serverCallId,
  setupFailure,
  uiPartsOf,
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
      'For every ui-resource event of an AG-UI stream, the resource attaches once per key (tool call id, tool name, uri) to the message that owns its tool call, or, when no message owns it, to the active assistant message; with no message to attach to, the event is dropped with a console warning. Each assistant message of the stream carries the model and response id that its call RUN_FINISHED names.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: keep the fallback; a ui-resource event of a foreign AG-UI stream whose tool call is unmapped attaches to the active assistant message, once per key; the fallback paths, including the warning for a dropped event, are covered. docs/mcp/apps.md: the widget goes on the assistant message as a ui-resource part. 2026-12-16: the foreign-stream law checks the per-call message metadata (model, responseId) merged from RUN_FINISHED.',
    limits: [
      'Foreign streams have one run (one call) with plain text messages and tool-call starts; every event has tool name "w". The warning is counted, not read.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleUiResourceEvent',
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
      "For every chat() run, the public stream starts with its one RUN_STARTED, and each model call that sends output is one AG-UI step: STEP_STARTED before its first model event, its model events inside, and STEP_FINISHED with the same stepName and the call finish reason before the next step or RUN_FINISHED. On a durable takeover the stream is the event log the client reads: the first host's chunks, then each chunk the second host does not mark as stored.",
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: this law is adopted; chat() emits STEP_STARTED / STEP_FINISHED around each model call, with that call finishReason, model and responseId on STEP_FINISHED, drops the step events an adapter sends itself, and StreamProcessor seals an assistant message on STEP_FINISHED. 2026-12-15: RUN_STARTED comes first, also in outputSchema runs. TextEngine.modelStep: on a takeover, a step event that a stored chunk opens or closes is in the event log too, so the log does not get it a second time (test "marks the step events of a replayed stored prefix as stored too" in chat.test.ts).',
    limits: [
      'A failed model call ends the run with RUN_ERROR and no STEP_FINISHED; only the last model call of a run fails in these histories. A takeover replays the first model call of the first request, and the log ends right after one of its chunks. A log that ends with a step event the first host saved before the next chunk is not generated: the second host sends that step event again, so the log has it twice (waiting for the maintainer).',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.modelStep',
    'src/activities/chat/index.ts#TextEngine.streamModelResponse',
  ],
  ...reading('run errors', 'stream lifecycle'),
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
      'For every chat() run, failed or not, StreamProcessor fires onMessagesChange only when the messages changed, and fires onStreamEnd exactly once with the last assistant message the chat shows whenever it shows one, never with a dropped one; it does not fire only when the chat shows no assistant message.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16: onMessagesChange fires only when the messages changed; onStreamEnd fires exactly once with the last shown assistant message whenever one exists, and does not fire only when none is shown.',
    limits: [
      'Only the last model call of a run fails in these histories.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/stream/processor.ts#StreamProcessor.finalizeStream',
  ],
  ...reading('run errors', 'unchanged changes', 'live chat', 'stream ends'),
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

const CHILD_APART = "a child's chunks stay out of the parent's own message"

oracleProperty<History, Expected>({
  id: 'chat-reload/harness-child',
  law: {
    statement:
      "For every chat() run whose adapter passes a child run through (chunks tagged with its subagentRunId), the child's chunks never enter the parent's own message, live or stored: the live chat shows them only on the child's card, also the client's answer to a tool call of the child, and no stored row holds the child's text, message ids, tool calls or call data (model, stop reason).",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-16 (SL2, subagent C): chunks tagged with subagentRunId never enter the parent's own message, live or stored; ai-persistence stores the child's card, as for native subagents.",
    limits: [
      'One child run with text, with or without thinking or a last call of a client tool that the client answers after the run, in the first model call, also when that is the native outputSchema call; the card itself is restored by ai-persistence (its own oracle).',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
  ],
  ...reading('run errors', 'live chat', 'stored transcript'),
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
    const stored = JSON.stringify(
      seen(observations, 'stored transcript')?.value,
    )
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
