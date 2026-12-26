/**
 * This oracle owns the transcript rows themselves: what `chat()` stores at
 * the end of a run and what the model gets on each call, and the stored
 * times a reload brings back. It owns the terminal and structured rows of
 * `index.ts`, the tool rows of `buildToolResultChunks`, and the createdAt
 * reading of `messages.ts`.
 *
 * ```ts
 * onFinish(ctx) → ctx.messages                  // → no empty thinking list
 * onFinish(ctx) → ctx.messages                  // → each assistant row: the time its model call started
 * onFinish(ctx) → ctx.messages, adapter input   // → one tool row per answered call
 * convertMessagesToModelMessages(chatWithAnApprovalAnswered) // → the reply row: exactly '{"approved":true,"pendingExecution":true,"message":"User approved this action"}'
 * modelMessagesToUIMessages(JSON.parse(JSON.stringify(transcript))) // → each stored time: the same Date
 * modelMessagesToUIMessages(withCreatedAt('not-a-date'))            // → no createdAt
 * ```
 *
 * Why can a tool call have two stored rows? The approval flow writes a reply
 * row for an approved call that has not run. When the call runs, the real
 * result must take that row's place: with both, the model sees two results
 * for one call, and the Anthropic adapter keeps the first, the reply
 * (issue #532).
 *
 * Two moving parts make it hard. The clock moves one second when a model call
 * starts and half a second when a streamed call ends, so each row has a time
 * of its own and a time read after the call is not its start. The
 * transcript is the last request's `ctx.messages`, or the client's chat
 * when the client answered last.
 *
 * No stored row has an empty `thinking` list (decision by Alem Tuzlak, GitHub
 * AlemTuzlak, 2026-12-16). Each stored assistant row has the time its model
 * call started, the structured-output row too; a row that holds a
 * thinking-only answer and the structured output after it has the time of
 * the thinking call (decisions, 2026-12-17). The stored transcript, and the
 * input of each model call, hold at most one tool row per tool call
 * (decision, 2026-12-17). A stored answer to an approval whose call has not
 * run is exactly the reply the approval flow writes, approved or denied
 * with its message, so a row stored before the `toolResultKind` mark still
 * reads as a reply (decision, 2026-12-17). A stored `createdAt` that is a
 * time (a valid `Date`, or the ISO-8601 text JSON writes for one) comes back as a `Date`
 * of the same instant, in process, after a JSON round trip and on the second
 * reload (`ModelMessage.createdAt`: converters "preserve it across persist →
 * hydrate round-trips"); an Invalid Date, text that does not parse, `null` or
 * a number is dropped (decisions, 2026-12-15).
 *
 * The histories and the driver are in `chat-reload.oracle-model.ts`; the
 * driver also records the tool rows each model call gets. The row-time law
 * pairs each assistant row with its call by the tool rows before it. The
 * createdAt laws have histories of their own: they write planned values
 * over the stored rows, with or without the assistant rows that hold tool
 * calls, and record each createdAt with its type.
 *
 * Limits: a client-answered chat is stored from the client, whose times the
 * live createdAt decision (2026-11-12) leaves out. The reply rows come from
 * the client chat that `convertMessagesToModelMessages` stores;
 * `uiMessagesToWire` writes them too and is not driven. Every event of a model
 * call comes at its start, so the start of the call and its
 * TEXT_MESSAGE_START read the same time. Text that parses as a date but is
 * not ISO-8601 is not generated.
 */
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation } from '@tanstack/oracles'
import {
  CROWDED_CHAT_LIMIT,
  answered,
  constructed,
  drive,
  effective,
  enteringOnly,
  GATE_CALL,
  keepsDeniedRow,
  STORED_AT,
  history,
  historyWithBareUser,
  isUnsent,
  lastCallFails,
  model,
  noPartsUser,
  emptyTextUser,
  reading,
  recordingOnly,
  REPLY_STATES,
  runsTools,
  seen,
  setupFailure,
  strayOf,
  withOldRows,
} from './chat-reload.oracle-model'
import type {
  Expected,
  History,
  Reads,
  StoredTime,
} from './chat-reload.oracle-model'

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
      crowdedIds: false,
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
      crowdedIds: false,
      rounds: [answered],
      stopsAfterRounds: false,
      ending: { ...g.ending, fails: false },
      rewrite: { times: [{ kind: 'kept' }, { kind: 'iso' }], orphans: true },
    }),
  },
]

const timeDriver = (
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
  reads: Reads,
) => drive(plan, observe, { times: true, reads })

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
  // The createdAt laws read the run's errors, their reload errors and the
  // times of each reload beside the stored rows.
  driver: recordingOnly(
    [
      'run errors',
      'json reload error',
      'rewritten reload error',
      ...new Set(TIME_PAIRS.flat()),
    ],
    timeDriver,
  ),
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
    limits: [
      'The live createdAt is not compared: the live chat stamps the client clock, chat() the server clock. chat() stores no createdAt on a tool row, so only a rewritten transcript has one there. Text that parses as a date but is not the ISO-8601 text of a Date is not generated. The rows of one message get one rewritten time.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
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
    limits: [
      'The values are written over a transcript chat() stored. Text that parses as a date but is not ISO-8601 is not generated.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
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

const USER_CONTENT =
  "the user's content reaches the model as the client sent it"

oracleProperty<History, Expected>({
  id: 'chat-reload/user-content',
  law: {
    statement:
      "For every chat the client sends back, as UI messages or on the AG-UI wire (the HTTP body that chatParamsFromRequestBody reads), the user's message reaches the model (and the stored row) with one text part as its string (null when empty), with several text parts or any media as parts, and with no parts as null. Empty text parts are dropped first.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15 (third round, B8): a text-only user message with more than one text part stays an array of text parts when it goes to the model; one text part still becomes a string. messages.ts userContent. 2026-12-21 (eighteenth round): the AG-UI wire form of the chat that the client sends back, the real HTTP path (D4); a user message with no parts reaches the model as content null, today's behaviour (D5). 2026-12-21 (nineteenth round): on the AG-UI wire too, where a user message with no parts goes as empty text. messages.ts userContent: empty text parts are dropped, since Anthropic and Bedrock reject an empty text block.",
    limits:
      'The last user message of the chat only. Only this law runs the user message with no parts.',
  },
  owns: [
    'src/activities/chat/messages.ts#userContent',
    'src/activities/chat/messages.ts#convertOwnMessages',
  ],
  ...reading('run errors', 'chat user content', 'wire user content'),
  histories: {
    ...enteringOnly(
      'multimodal user message',
      'a user message with no parts',
      'a user message with an empty text part beside another part',
    ),
    arbitrary: historyWithBareUser,
    constructed: [
      ...enteringOnly('multimodal user message').constructed,
      noPartsUser,
      emptyTextUser,
    ],
  },
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, USER_CONTENT, expected)
    if (failed) return failed
    const parts = (
      typeof plan.user === 'string'
        ? [{ type: 'text', content: plan.user }]
        : plan.user
    ).filter((p) => p.type !== 'text' || p.content !== '')
    const [first] = parts
    const owed =
      parts.length === 0
        ? null
        : parts.length === 1 && first?.type === 'text'
          ? String(first.content) || null
          : 'parts'
    for (const checkpoint of ['chat user content', 'wire user content']) {
      const content = seen(observations, checkpoint)?.value
      // A dropped message, or one with no content, matches no owed form.
      const shown =
        typeof content === 'string' || content === null
          ? content
          : Array.isArray(content)
            ? 'parts'
            : 'no content'
      const verdict = differs(
        checkpoint,
        USER_CONTENT,
        shown,
        owed,
        "the user's content does not reach the model as the client sent it",
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      // The bug B8 fixed: the parts become one string.
      name: 'several text parts reach the model as one string',
      law: USER_CONTENT,
      history: {
        constructed:
          'a user message of two text parts while a client call waits',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'chat user content'
            ? { ...o, value: 'looklook' }
            : o,
        ),
    },
    {
      name: "the wire loses the user's media",
      law: USER_CONTENT,
      history: {
        constructed: 'a multimodal user message while a client call waits',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'wire user content' ? { ...o, value: 'look' } : o,
        ),
    },
    {
      name: 'a user message with no parts reaches the model as no parts',
      law: USER_CONTENT,
      history: { constructed: 'a user message with no parts' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'chat user content' ? { ...o, value: [] } : o,
        ),
    },
  ],
})

const DENIED_ROW = "a denied result keeps the earlier row's id and date"

oracleProperty<History, Expected>({
  id: 'chat-reload/denied-row-keeps-place',
  law: {
    statement:
      "For every run that answers a call with a denied result while the request's rows hold an earlier row of that call, the stored row of the denied result keeps the earlier row's id and createdAt. This holds also when the earlier row is the denial reply of an older store, with no reply mark, and the request sends the denial as a resume entry, and when the store keeps a stray row of another role that carries the call's id: that row is no answer and no result of the call. The stored row is the denied result the run writes, with its error text. When the request sends the client's chat, whose tool-call part holds the denial, and the store's reply row with the other answer, the part wins: the call is denied.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17 (seventeenth round): a denied or cut result keeps the earlier row's id and date. 2026-12-21 (eighteenth round): chat() reads a marked denial reply row sent without a resume entry as the user's answer. 2026-12-21 (nineteenth round): an unmarked denial row of an older store, with the denial in a resume entry. 2026-12-21 (twentieth round): a stored row of another role that carries a toolCallId (M2581). 2026-12-21 (twenty-first round): when a chat holds an answered tool-call part and a marked reply row of the same call with different answers, the part wins; a denied client gate beside a client call that is answered later, at a boundary pause. tool-result.ts isDenialReply: the denied result a run writes always has its error text. index.ts buildToolResultChunks: only a denied result or replaceExisting (the cut calls of an answer at the output limit) keeps the old message's fields.",
    limits:
      "The earlier row is the denial reply of a store that keeps the client's chat before the run, with an id and a time on each tool row. The earlier row of a cut call is the one chat() writes in the same run, with no id or time, so the cut half is not judged.",
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.buildToolResultChunks',
    // A store that keeps the client's chat sends the answer as a marked
    // reply row, with no resume entry.
    'src/activities/chat/index.ts#TextEngine.extractClientStateFromOriginalMessages',
  ],
  ...reading('run errors', 'stored rows after the store'),
  histories: withOldRows,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, DENIED_ROW, expected)
    if (failed) return failed
    if (!keepsDeniedRow(plan) || lastCallFails(plan)) return pass
    const rows = (seen(observations, 'stored rows after the store')?.value ??
      []) as Array<{
      role: string
      toolCallId?: string
      id?: string
      createdAt?: string
      error?: string
      metadata?: { tanstack?: { approval?: { approved?: boolean } } }
    }>
    const row = rows.find(
      (r) => r.role === 'tool' && r.toolCallId === GATE_CALL,
    )
    // The answered part wins over a store's reply row with the other
    // answer: the earlier row there is the reply of the client's chat.
    const owesPlace = strayOf(plan) !== 'answer'
    return (
      differs(
        'stored rows after the store',
        DENIED_ROW,
        {
          ...(owesPlace && { id: row?.id, createdAt: row?.createdAt }),
          approved: row?.metadata?.tanstack?.approval?.approved,
          denied: row?.error !== undefined,
        },
        {
          ...(owesPlace && { id: `stored-${GATE_CALL}`, createdAt: STORED_AT }),
          approved: false,
          denied: true,
        },
        "the denied result's row lost the id or time of the earlier row, or is no denied result",
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'the denied result gets a row of its own',
      law: DENIED_ROW,
      history: {
        constructed: 'a store keeps the chat that answers the gate 1',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'stored rows after the store'
            ? {
                ...o,
                value: (o.value as Array<{ role: string }>).map((row) => {
                  if (row.role !== 'tool') return row
                  const {
                    id: _id,
                    createdAt: _at,
                    ...rest
                  } = row as {
                    id?: string
                    createdAt?: string
                  }
                  return rest
                }),
              }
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
    limits: [
      'Rows of runs that finish: a failed run stores no transcript.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
  ],
  ...reading('run errors', 'stored transcript'),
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
    limits: [
      'Rows of runs that finish, written by chat(): a client-answered chat is stored from the client, whose times the live createdAt decision (2026-11-12) leaves out. Every event of a model call comes at its start, so the start of the call and its TEXT_MESSAGE_START read the same time.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.addTerminalAssistantMessages',
    'src/activities/chat/index.ts#TextEngine.runStructuredFinalization',
  ],
  ...reading('run errors', 'stored transcript'),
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

const ONE_ROW = 'one tool row per answered call'
/** A tool call id that two rows answer, or undefined. */
const repeatedCall = (ids: ReadonlyArray<string>) =>
  ids.find((id, i) => ids.indexOf(id) !== i)

oracleProperty<History, Expected>({
  id: 'chat-reload/one-tool-row',
  law: {
    statement:
      'For every chat() run, the stored transcript holds at most one tool row per tool call, and so does the input of each model call: the approval reply gives way to the real result, and the model sees each result once.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: one stored tool row per answered call; the approval reply gives way to the real result, and the model sees each result once (issue #532: with the reply still beside the result, the Anthropic adapter keeps the first tool_result of a tool_use id and drops the real one).',
    limits: [
      'The stored transcript of a client-answered chat, or of an approval the client never sent, is the client chat. A run whose last model call fails stores no transcript; the inputs of its model calls are still judged.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/index.ts#TextEngine.buildToolResultChunks',
    'src/activities/chat/messages.ts#convertMessagesToModelMessages',
  ],
  ...reading('stored transcript', 'model inputs'),
  check: (_plan, observations) => {
    const rows = seen(observations, 'stored transcript')?.value as Array<{
      role: string
      toolCallId?: string
    }>
    const stored = repeatedCall(
      rows.flatMap((row) =>
        row.role === 'tool' ? [String(row.toolCallId)] : [],
      ),
    )
    if (stored !== undefined)
      return violation(
        'stored transcript',
        `two stored tool rows answer call ${stored}`,
        ONE_ROW,
      )
    const inputs = seen(observations, 'model inputs')?.value as Array<
      Array<string>
    >
    for (const [n, ids] of inputs.entries()) {
      const seenTwice = repeatedCall(ids)
      if (seenTwice !== undefined)
        return violation(
          'model inputs',
          `model call ${n + 1} gets two tool rows for call ${seenTwice}`,
          ONE_ROW,
        )
    }
    return pass
  },
  calibrations: [
    {
      name: 'the approval reply stays beside the result',
      law: ONE_ROW,
      history: { constructed: 'the user answers an approval 5' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'stored transcript') return o
          const rows = o.value as Array<{ role: string }>
          const result = rows.find((row) => row.role === 'tool')
          return result === undefined ? o : { ...o, value: [...rows, result] }
        }),
    },
    {
      name: 'the model gets a result twice',
      law: ONE_ROW,
      history: { constructed: 'two server rounds' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'model inputs') return o
          const inputs = o.value as Array<Array<string>>
          const last = inputs.at(-1) ?? []
          return {
            ...o,
            value: [...inputs.slice(0, -1), [...last, ...last.slice(0, 1)]],
          }
        }),
    },
  ],
})

const REPLY = 'a stored approval reply is the reply the flow writes'

/** The stored transcript with the content of the gate call's row changed. */
const withReplyContent =
  (content: (stored: unknown) => unknown) =>
  (trace: ReadonlyArray<Observation>) =>
    trace.map((o) =>
      o.checkpoint === 'stored transcript'
        ? {
            ...o,
            value: (
              o.value as Array<{ toolCallId?: string; content?: unknown }>
            ).map((row) =>
              row.toolCallId === 'gate-0'
                ? { ...row, content: content(row.content) }
                : row,
            ),
          }
        : o,
    )

oracleProperty<History, Expected>({
  id: 'chat-reload/approval-reply',
  law: {
    statement:
      'For every stored transcript that holds the answer to an approval whose call has not run, the tool row of that call holds exactly the reply the approval flow writes: {"approved":true,"pendingExecution":true,"message":"User approved this action"} for an approval, {"approved":false,"message":"User denied this action"} for a denial.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: the stored reply is exactly the reply object the flow writes (approved / denied, with its message), so old rows still match the fallback. 2026-12-15: a row stored before the toolResultKind mark counts as an approval reply only when it holds exactly the reply object the flow writes.',
    limits: [
      'The replies come from the client chat that convertMessagesToModelMessages stores: an answer the client has not sent, and an approved client tool that waits on the client. uiMessagesToWire writes the same reply and is not driven here. The text is compared as stored, so the key order counts.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: [
    'src/activities/chat/messages.ts#convertMessagesToModelMessages',
    'src/activities/chat/index.ts#TextEngine.keepApprovalReplies',
  ],
  ...reading('run errors', 'stored transcript'),
  // Only an approval history stores a reply; the random campaign draws the
  // rest of the grammar.
  histories: enteringOnly(...REPLY_STATES),
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, REPLY, expected)
    if (failed) return failed
    if (lastCallFails(plan)) return pass
    const rows = seen(observations, 'stored transcript')?.value as Array<{
      role: string
      toolCallId?: string
      content?: unknown
    }>
    // Each answered call that has not run has one row, with the reply text.
    const stored = (id: string) =>
      rows.flatMap((row) =>
        row.role === 'tool' && row.toolCallId === id ? [row.content] : [],
      )
    return (
      differs(
        'stored transcript',
        REPLY,
        Object.fromEntries(expected.replies.map(({ id }) => [id, stored(id)])),
        Object.fromEntries(
          expected.replies.map(({ id, content }) => [id, [content]]),
        ),
        'a stored approval reply is not the reply the approval flow writes',
      ) ?? pass
    )
  },
  calibrations: [
    {
      // The same object, but an old row with this text no longer reads as
      // a reply.
      name: 'the reply keeps its object but not its key order',
      law: REPLY,
      history: { constructed: 'the user answers an approval 1' },
      corrupt: withReplyContent((content) => {
        if (typeof content !== 'string') return content
        const reply: Record<string, unknown> = JSON.parse(content)
        return JSON.stringify(
          Object.fromEntries(Object.entries(reply).reverse()),
        )
      }),
    },
    {
      name: 'a denial reply loses its message',
      law: REPLY,
      history: { constructed: 'the user answers an approval 2' },
      corrupt: withReplyContent(() => '{"approved":false}'),
    },
  ],
})
