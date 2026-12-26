/**
 * This oracle owns what a reload makes of a transcript that `chat()` did not
 * write: the odd shapes a store can hold, and junk in a stored
 * `uiResources`. It also owns the message ids of every reload. It owns
 * `modelMessagesToUIMessages` in `messages.ts`.
 *
 * ```ts
 * modelMessagesToUIMessages(oddTranscript)       // → each stored row's content shows
 * modelMessagesToUIMessages([a (id x), tool, b (id x or x-segment-1)]) // → a and b: one message
 * modelMessagesToUIMessages(rowsWithOneId)       // → unique ids, the same on a second reload
 * modelMessagesToUIMessages(withJunkUiResources) // → only the valid stored parts
 * ```
 *
 * What does a reload make of a user row and an assistant row with the same
 * stored id? Two messages with one id break every keyed list in a UI, so the
 * later message takes a free name (`x-2`). But an assistant row whose id is
 * the id of the message before it, or its segment (`x-segment-1`), is more of
 * that message: a turn can be stored as several rows.
 *
 * Two moving parts make it hard. The odd shapes come from `chat()`'s own
 * transcript: tool rows without their assistant row, an empty assistant row,
 * rows without ids, all with one id or named as segments, null tool content,
 * empty thinking, and a block order on a structured-output row, which
 * `chat()` never writes there. The opener is the assistant row that starts a message;
 * later assistant rows join it until a user row comes or a row names another
 * message.
 *
 * For every transcript in those shapes, each stored row's content shows in
 * the reload, and assistant rows that share the opener's stored id, or are
 * named as its segments, show in the opener's message (decisions by Alem
 * Tuzlak, GitHub AlemTuzlak, 2026-12-17; `isAssistantSegmentOf`: "Readers fold
 * a segment back into its parent so the UI still shows one message"). For
 * every reload, every message has an id, no two share one, and a second
 * reload gives the same ids; the form of an id is not promised (decision,
 * 2026-12-15). Stored junk in `uiResources` gives only the valid parts, once
 * per key, leaves the rest of the chat, and never throws (decision,
 * 2026-12-15).
 *
 * The histories and the driver are in `chat-reload.oracle-model.ts`. The
 * checks are relations between the stored rows and their reload: a row's
 * tool calls, thinking, structured output and text must be found in the
 * reloaded chat, and a row is found by its tool calls to tell which message
 * holds it. The message-id law also runs the chat of 1001 messages named
 * after one id. Calibrations split a message, unfold a segment, repeat an id
 * and show a malformed stored entry.
 *
 * Limits: the odd shapes are made from transcripts `chat()` stored, one
 * change of each kind per row. A row is placed by its tool calls, so the
 * same-message law judges rows that hold tool calls. Stored junk goes into
 * the assistant row of the first server call only.
 */
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation } from '@tanstack/oracles'
import {
  CROWDED_CHAT_LIMIT,
  isApprovalAnswer,
  JUNK_CALL,
  lastCallFails,
  reading,
  seen,
  serverCallId,
  setupFailure,
  withCrowdedChat,
} from './chat-reload.oracle-model'
import type { Chat, Expected, History } from './chat-reload.oracle-model'
import { REDACTED_THINKING_ID_PREFIX } from '../src/utilities/reasoning-encrypted-value'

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

/** A row named `<parent>-segment-<n>`, n from 1: a segment of the message
 * whose stored id is `parent`. */
const isSegmentOf = (id: string, parent: string) =>
  id.startsWith(`${parent}-segment-`) &&
  /^[1-9]\d*$/.test(id.slice(`${parent}-segment-`.length))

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
    limits: [
      'The odd shapes are made from transcripts chat() stored. Text is found in the joined text of the assistant messages, so a row whose text another row repeats is not told apart.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: ['src/activities/chat/messages.ts#modelMessagesToUIMessages'],
  ...reading('run errors', 'odd transcript', 'odd reload chat'),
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
    {
      // The block order puts the row's text in place of its output part.
      name: 'the reload follows the block order of a structured-output row',
      law: ODD_ROWS,
      history: {
        constructed: 'a store keeps a block order on a structured-output row',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'odd reload chat'
            ? {
                ...o,
                value: (o.value as Chat).map((m) => ({
                  ...m,
                  parts: m.parts.filter(
                    (part) => part.type !== 'structured-output',
                  ),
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
      'For every transcript in the odd shapes of a store chat() did not write, the assistant rows after the row that opens a message, with no user row between them, show in that message when they share its stored id or are named as its segments (`<id>-segment-<n>`).',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17: consecutive assistant rows that share a stored id show as one message; `<id>-segment-N` rows merge into their assistant message (isAssistantSegmentOf in src/utilities/provider-executed.ts: "Readers fold a segment back into its parent so the UI still shows one message"). 2026-12-15: the domain includes transcripts chat() did not write, with repeated ids.',
    limits: [
      'The check finds a row by its tool calls, so it judges rows that hold tool calls. Tool rows between assistant rows belong to the message before them.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: ['src/activities/chat/messages.ts#modelMessagesToUIMessages'],
  ...reading('run errors', 'odd transcript', 'odd reload chat'),
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, SAME_ID, expected)
    if (failed) return failed
    const odd = oddReload(plan, observations)
    if (!odd) return pass
    // The stored id of the row that opened the current message, and the
    // reloaded message that holds the first tool call of its rows.
    let opener: string | undefined
    let anchor: string | undefined
    for (const row of odd.rows) {
      if (row.role === 'user') opener = undefined
      if (row.role !== 'assistant') continue
      const joins =
        opener !== undefined &&
        row.id !== undefined &&
        (row.id === opener || isSegmentOf(row.id, opener))
      if (!joins) {
        opener = row.id
        anchor = undefined
      }
      const call = row.toolCalls?.[0]
      if (call === undefined) continue
      const holder = holderOfCall(odd.messages, call.id)?.id
      if (anchor === undefined) anchor = holder
      else if (holder !== anchor)
        return violation(
          'odd reload chat',
          `stored row ${String(row.id)} of message ${String(opener)} shows in message ${String(holder)}, not ${anchor}`,
          SAME_ID,
        )
    }
    return pass
  },
  calibrations: [
    {
      name: 'the reload does not fold a segment into its message',
      law: SAME_ID,
      history: {
        constructed: 'a store names the later rows of a turn as its segments',
      },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'odd reload chat') return o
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
                id: 'unfolded',
                role: 'assistant',
                parts: messages
                  .flatMap((m) => m.parts)
                  .filter((p) => p.id === moved),
              },
            ],
          }
        }),
    },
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
      'For every reload of a stored transcript, every message has an id, no two messages share one, and a second reload gives the same ids in the same order. The id format is not promised, with one rule: a message that a redacted thinking block opens takes the block id without its redacted_thinking- prefix, live and stored, so no message id keeps that prefix.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: for every reload, every message id is unique and is stable across a second reload; no format promise. The domain includes transcripts chat() did not write (decision, 2026-12-15). 2026-12-21 (twenty-first round): a message that a redacted thinking block opens takes the block id without the redacted_thinking- prefix, live and stored.',
    limits:
      'The stored junk reload has no second reload. The odd shapes are made from transcripts chat() stored.',
  },
  owns: [
    'src/activities/chat/messages.ts#modelMessagesToUIMessages',
    'src/activities/chat/messages.ts#convertMessagesToModelMessages',
    // The name of a message that no text or tool-call parent names.
    'src/activities/chat/messages.ts#freeMessageId',
  ],
  ...reading(
    'run errors',
    'live chat',
    'reload chat',
    'reload twice',
    'odd reload chat',
    'odd reload twice',
    'junk reload chat',
  ),
  // The crowded chat is a boundary of message naming.
  histories: withCrowdedChat,
  check: (plan, observations, expected) => {
    const failed = setupFailure(observations, IDS, expected)
    if (failed) return failed
    if (lastCallFails(plan)) return pass
    // A message that a redacted block opens drops the block id's prefix.
    for (const checkpoint of ['live chat', 'reload chat']) {
      const prefixed = (
        (seen(observations, checkpoint)?.value ?? []) as Chat
      ).find((m) => m.id.startsWith(REDACTED_THINKING_ID_PREFIX))
      if (prefixed)
        return violation(
          checkpoint,
          `message ${prefixed.id} keeps the prefix of a redacted block id`,
          IDS,
        )
    }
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

const STORED_JUNK = 'stored junk in uiResources gives only the valid parts'

oracleProperty<History, Expected>({
  id: 'chat-reload/stored-junk',
  law: {
    statement:
      'For every stored transcript whose assistant metadata.tanstack.uiResources is not an array, or holds entries without the UIResourcePart shape, the reload shows one ui-resource part per key for each valid entry, in stored order, leaves the rest of the chat as it is, and does not throw. A value that is not an array holds no entries.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: stored junk in uiResources (transcripts chat() did not write) gives only the valid parts and never throws; one ui-resource part per key. The reload path of @tanstack/ai-persistence (reconstruct.ts) calls modelMessagesToUIMessages on every stored thread.',
    limits: [
      'The junk goes into the assistant row that owns the first server call of a chat() transcript; other rows and roles are not changed.',
      CROWDED_CHAT_LIMIT,
    ].join(' '),
  },
  owns: ['src/activities/chat/messages.ts#modelMessagesToUIMessages'],
  ...reading(
    'run errors',
    'junk reload error',
    'junk reload chat',
    'reload chat',
  ),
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
