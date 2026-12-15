/**
 * This oracle owns the promise that a `MESSAGES_SNAPSHOT` row restores its
 * ui-resources once and its stored structured output as one part, checked on
 * the parts `StreamProcessor.getMessages()` returns after the snapshot. It
 * owns `appendUiResources` and `snapshotStructuredOutput` in `messages.ts`.
 *
 * ```ts
 * processor.processChunk({ type: 'MESSAGES_SNAPSHOT', messages: [row] })
 * processor.getMessages()[0].parts
 * // → each ui-resource once, when row.parts holds it and row.metadata.tanstack.uiResources lists it again
 * // → [{ type: 'structured-output', status: 'complete', raw, data }] for structuredOutput { status: 'complete', raw, data }
 * // → [{ type: 'text', content: raw }] for structuredOutput { status: 'complete', raw } (no data)
 * // → one 'streaming' part with partial, or one 'error' part with errorMessage, for those statuses
 * // → [{ type: 'text', content: raw }] for any other status, or none
 * ```
 *
 * A stored `{ status: 'complete', raw: '{"ok":true}' }` looks like a finished
 * answer, so the obvious restore maps it to a complete part. But a complete
 * part promises `data`, and a UI that reads `part.data` on a complete part
 * would get `undefined`. So the row shows its text, `{"ok":true}`, and no
 * part. A streaming or error row has no `data` yet, so it does become a part.
 *
 * Three things meet in one snapshot row. The restored parts: a TanStack
 * server can echo `UIMessage`s, whose `parts` already hold ui-resources. The
 * listed copies: the row's `metadata.tanstack.uiResources` lists ui-resources
 * too, often the same ones as new objects. The key: a ui-resource is the same
 * one when its `toolCallId`, `toolName` and `resource.uri` match, whatever
 * its object identity. A stored structured output carries a status, and the
 * status decides whether the row gets a part.
 *
 * A restored ui-resource appears once: for every snapshot row, each key held
 * by the restored parts or the listed copies shows as exactly one
 * ui-resource part (tests "MESSAGES_SNAPSHOT does not duplicate restored
 * ui-resource parts" and "MESSAGES_SNAPSHOT restores structured-output and
 * ui-resource parts" in `stream-processor.test.ts`; decision by Alem Tuzlak
 * (GitHub AlemTuzlak), 2026-12-15: a restored ui-resource appears once, one
 * part per key). A copy listed twice is not two widgets, and a resource that
 * shares a uri with another but not its call or tool is a second widget. A
 * break shows the same widget twice, or loses one.
 *
 * A structured-output snapshot row becomes one part: for every assistant
 * wire row with `metadata.tanstack.structuredOutput`, a `complete` row with
 * `data` gives one complete part with that data, a `complete` row without
 * `data` gives no part ("A complete part must carry `data`. Drop a malformed
 * snapshot so the message falls back to plain text.", `messages.ts`; test
 * "MESSAGES_SNAPSHOT drops a complete structured-output without data and
 * keeps the text"), a `streaming` row gives a streaming part with `partial`
 * kept, an `error` row an error part with `errorMessage` kept, and any other
 * status or none gives no part (decision by Alem Tuzlak, GitHub AlemTuzlak,
 * 2026-12-15). Each part keeps `raw`, `partial`, `reasoning` and
 * `errorMessage` as stored. Only a complete part has `data`: the
 * `StructuredOutputPart` type says it is "not set until status ===
 * 'complete'". A row without a part keeps its text.
 *
 * The model reads the plan: the slots say which keys the restored parts and
 * the listed copies hold, and the stored structured output says which part
 * is owed. Histories are one to three snapshot rows sent straight to a new
 * `StreamProcessor` (`chat()` never sends rows with `parts`), over four keys
 * chosen to collide: one key, the same uri with another call, the same uri
 * with another tool name, and another uri. The driver records the parts of
 * each restored message, and any throw. The check compares each row's
 * ui-resource parts with the owed ones, one per key, and each
 * structured-output row's other parts with the owed part or text.
 *
 * Limits: the order of the ui-resource parts is not compared. A row whose
 * metadata lists one key twice is not generated: the snapshot path shows it
 * twice, and `chat()` never stores a key twice. The listed copy of a restored
 * key is deep-equal to it, so which copy shows is not judged. `raw` is a
 * non-empty string and the row's content equals it, as `chat()` writes it, so
 * the text beside a part is not judged. `reasoning` is never empty, because
 * the code drops an empty one. Message metadata is not compared. Malformed
 * ui-resource values are not generated.
 */
import fc from 'fast-check'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { EventType } from '../src/types'
import type { MessagePart, StreamChunk, UIResourcePart } from '../src/types'

// ---------------------------------------------------------------------------
// Histories
// ---------------------------------------------------------------------------

type Json = fc.JsonValue

/** Where one key's ui-resource lives in a row. */
type Slot = 'none' | 'listed' | 'restored' | 'both'

/** A stored `metadata.tanstack.structuredOutput`. Absent keys are absent. */
interface StoredOutput {
  status?: string
  raw: string
  data?: Json
  partial?: Json
  reasoning?: string
  errorMessage?: string
}
/** An AG-UI assistant row: content and metadata, no parts. */
interface WireRow {
  form: 'wire'
  output: StoredOutput | null
  /** One slot per key. A wire row has no restored parts. */
  slots: Array<'none' | 'listed'>
}
/** A row that already holds `UIMessage` parts, as a TanStack server echoes. */
interface PartsRow {
  form: 'parts'
  slots: Array<Slot>
}
type Row = WireRow | PartsRow
interface History {
  rows: Array<Row>
}

// One key, the same uri with another call, the same uri with another tool
// name, another uri.
const KEYS = [
  { toolCallId: 'c1', toolName: 't1', uri: 'ui://a' },
  { toolCallId: 'c2', toolName: 't1', uri: 'ui://a' },
  { toolCallId: 'c1', toolName: 't2', uri: 'ui://a' },
  { toolCallId: 'c1', toolName: 't1', uri: 'ui://b' },
]

/** A fresh object each call: copies never share identity. */
const resource = (index: number): UIResourcePart => {
  const key = KEYS[index]!
  return {
    type: 'ui-resource',
    resource: { uri: key.uri, mimeType: 'text/html', text: `<p>${index}</p>` },
    serverId: 'srv',
    toolCallId: key.toolCallId,
    toolName: key.toolName,
  }
}

const slotArray = <T extends Slot>(...values: Array<T>) =>
  fc.array(fc.constantFrom(...values), {
    minLength: KEYS.length,
    maxLength: KEYS.length,
  })

const storedOutput: fc.Arbitrary<StoredOutput> = fc.record(
  {
    status: fc.constantFrom('streaming', 'complete', 'error', 'done', ''),
    raw: fc.string({ unit: 'binary', minLength: 1, maxLength: 12 }),
    data: fc.jsonValue({ maxDepth: 1 }),
    partial: fc.jsonValue({ maxDepth: 1 }),
    reasoning: fc.string({ unit: 'binary', minLength: 1, maxLength: 10 }),
    errorMessage: fc.string({ unit: 'binary', maxLength: 16 }),
  },
  { requiredKeys: ['raw'] },
)

const row: fc.Arbitrary<Row> = fc.oneof(
  fc.record({
    form: fc.constant('wire' as const),
    output: fc.option(storedOutput, { nil: null }),
    slots: slotArray('none', 'listed'),
  }),
  fc.record({
    form: fc.constant('parts' as const),
    slots: slotArray('none', 'listed', 'restored', 'both'),
  }),
)

const history: fc.Arbitrary<History> = fc.record({
  rows: fc.array(row, { minLength: 1, maxLength: 3 }),
})

const STATES = [
  'a restored ui-resource is listed again',
  'a ui-resource is listed only in metadata',
  'two ui-resources share a uri',
  'a streaming row',
  'an error row',
  'a complete row with data',
  'a complete row without data',
  'a row with an unknown or no status',
  'a part keeps every optional field',
  'a part has no optional field',
] as const

const isRestored = (slot: Slot) => slot === 'restored' || slot === 'both'
const isListed = (slot: Slot) => slot === 'listed' || slot === 'both'
const isShown = (slot: Slot) => slot !== 'none'
const outputsOf = (plan: History) =>
  plan.rows.flatMap((r) =>
    r.form === 'wire' && r.output !== null ? [r.output] : [],
  )
const owesPart = (output: StoredOutput) =>
  output.status === 'streaming' ||
  output.status === 'error' ||
  (output.status === 'complete' && output.data !== undefined)

function reachedStates(plan: History) {
  const outputs = outputsOf(plan)
  const parted = outputs.filter(owesPart)
  const reached: Record<(typeof STATES)[number], boolean> = {
    [STATES[0]]: plan.rows.some((r) => r.slots.some((s) => s === 'both')),
    [STATES[1]]: plan.rows.some((r) => r.slots.some((s) => s === 'listed')),
    [STATES[2]]: plan.rows.some(
      (r) => r.slots.slice(0, 3).filter(isShown).length >= 2,
    ),
    [STATES[3]]: outputs.some((o) => o.status === 'streaming'),
    [STATES[4]]: outputs.some((o) => o.status === 'error'),
    [STATES[5]]: outputs.some(
      (o) => o.status === 'complete' && o.data !== undefined,
    ),
    [STATES[6]]: outputs.some(
      (o) => o.status === 'complete' && o.data === undefined,
    ),
    [STATES[7]]: outputs.some(
      (o) =>
        o.status !== 'streaming' &&
        o.status !== 'error' &&
        o.status !== 'complete',
    ),
    [STATES[8]]: parted.some(
      (o) =>
        o.partial !== undefined &&
        o.reasoning !== undefined &&
        o.errorMessage !== undefined,
    ),
    [STATES[9]]: parted.some(
      (o) =>
        o.partial === undefined &&
        o.reasoning === undefined &&
        o.errorMessage === undefined,
    ),
  }
  return STATES.filter((state) => reached[state])
}

const wire = (output: StoredOutput | null, ...listed: Array<number>): Row => ({
  form: 'wire',
  output,
  slots: KEYS.map((_, i) => (listed.includes(i) ? 'listed' : 'none')),
})
const restoredRow = (...slots: Array<Slot>): Row => ({ form: 'parts', slots })

const constructed = [
  {
    // The authority test "restores structured-output and ui-resource parts".
    name: 'the documented row: a complete output and a listed ui-resource',
    enters: [STATES[1], STATES[5]],
    build: (g: History): History => ({
      rows: [
        wire(
          {
            status: 'complete',
            raw: '{"ok":true}',
            partial: { ok: true },
            data: { ok: true },
          },
          0,
        ),
        ...g.rows,
      ].slice(0, 3),
    }),
  },
  {
    // The authority test "does not duplicate restored ui-resource parts".
    name: 'a restored ui-resource is listed again',
    enters: [STATES[0]],
    build: (g: History): History => ({
      rows: [restoredRow('both', 'none', 'none', 'none'), ...g.rows].slice(
        0,
        3,
      ),
    }),
  },
  {
    name: 'restored and listed ui-resources share a uri',
    enters: [STATES[0], STATES[1], STATES[2]],
    build: (g: History): History => ({
      rows: [
        restoredRow('restored', 'both', 'listed', 'listed'),
        ...g.rows,
      ].slice(0, 2),
    }),
  },
  {
    name: 'a streaming row and an error row keep every field',
    enters: [STATES[3], STATES[4], STATES[8]],
    build: (g: History): History => ({
      rows: [
        wire({
          status: 'streaming',
          raw: '{"a":',
          partial: {},
          reasoning: 'thinking',
          errorMessage: '',
          data: 1,
        }),
        wire(
          {
            status: 'error',
            raw: '{"a":tru',
            partial: { a: null },
            reasoning: 'r',
            errorMessage: 'Unexpected token',
          },
          2,
        ),
        ...g.rows,
      ].slice(0, 3),
    }),
  },
  {
    name: 'a complete row without data',
    enters: [STATES[6]],
    build: (g: History): History => ({
      rows: [
        wire({ status: 'complete', raw: '{"ok":true}', partial: { ok: true } }),
        ...g.rows,
      ].slice(0, 3),
    }),
  },
  {
    name: 'rows with an unknown status and with no status',
    enters: [STATES[7]],
    build: (g: History): History => ({
      rows: [
        wire({ status: 'done', raw: '{"a":1}', data: { a: 1 } }, 3),
        wire({ raw: '{"a":1}', data: { a: 1 } }),
        ...g.rows,
      ].slice(0, 3),
    }),
  },
  {
    name: 'parts with no optional field, one with data null',
    enters: [STATES[3], STATES[5], STATES[9]],
    build: (g: History): History => ({
      rows: [
        wire({ status: 'streaming', raw: '{' }),
        wire({ status: 'complete', raw: 'null', data: null }),
        ...g.rows,
      ].slice(0, 3),
    }),
  },
]

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

interface ExpectedRow {
  id: string
  /** One part per key that the restored parts or the listed copies hold. */
  uiResources: Array<UIResourcePart>
  /** For a structured-output row: its parts other than ui-resources. */
  output?: Array<MessagePart>
}
interface Expected {
  rows: Array<ExpectedRow>
}

const rowId = (index: number) => `a${index}`

// A structured-output snapshot row becomes one part, one rule per sentence
// of the law: the status decides whether a part is owed; a part keeps what
// was stored; only a complete part has data (the StructuredOutputPart type);
// a row without a part keeps its text, which is raw.
function owedOutput(output: StoredOutput): Array<MessagePart> {
  if (!owesPart(output)) return [{ type: 'text', content: output.raw }]
  const kept = {
    type: 'structured-output' as const,
    raw: output.raw,
    ...(output.partial !== undefined && { partial: output.partial }),
    ...(output.reasoning !== undefined && { reasoning: output.reasoning }),
    ...(output.errorMessage !== undefined && {
      errorMessage: output.errorMessage,
    }),
  }
  return [
    output.status === 'complete'
      ? { ...kept, status: 'complete', data: output.data }
      : { ...kept, status: output.status === 'error' ? 'error' : 'streaming' },
  ]
}

function model(plan: History): Expected {
  return {
    rows: plan.rows.map((r, index) => ({
      id: rowId(index),
      // A key shows once when either the restored parts or the listed
      // copies hold it.
      uiResources: KEYS.flatMap((_, i) => {
        const slot = r.slots[i] ?? 'none'
        return isShown(slot) ? [resource(i)] : []
      }),
      ...(r.form === 'wire' &&
        r.output !== null && { output: owedOutput(r.output) }),
    })),
  }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

type SnapshotChunk = Extract<StreamChunk, { type: EventType.MESSAGES_SNAPSHOT }>
type WireMessage = SnapshotChunk['messages'][number]

function snapshotRow(r: Row, index: number): WireMessage {
  const id = rowId(index)
  const listed = KEYS.flatMap((_, i) =>
    isListed(r.slots[i] ?? 'none') ? [resource(i)] : [],
  )
  const tanstack = {
    ...(r.form === 'wire' &&
      r.output !== null && { structuredOutput: r.output }),
    ...(listed.length > 0 && { uiResources: listed }),
  }
  const metadata = Object.keys(tanstack).length > 0 ? { tanstack } : undefined
  if (r.form === 'wire') {
    return {
      id,
      role: 'assistant',
      content: r.output?.raw ?? 'hi',
      ...(metadata && { metadata }),
    }
  }
  // A UIMessage row: AG-UI has no `parts`, so it rides as an extra key, the
  // way a TanStack server echoes UIMessages.
  const restored = {
    id,
    role: 'assistant' as const,
    parts: [
      { type: 'text' as const, content: 'restored' },
      ...KEYS.flatMap((_, i) =>
        isRestored(r.slots[i] ?? 'none') ? [resource(i)] : [],
      ),
    ],
    ...(metadata && { metadata }),
  }
  return restored
}

const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)

function driver(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const processor = new StreamProcessor()
  try {
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      timestamp: 0,
      messages: plan.rows.map(snapshotRow),
    })
  } catch (error) {
    observe('snapshot error', errorText(error))
    return
  }
  observe(
    'restored messages',
    structuredClone(
      processor.getMessages().map((m) => ({ id: m.id, parts: m.parts })),
    ),
  )
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

type Restored = Array<{ id: string; parts: Array<MessagePart> }>

const seen = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((o) => o.checkpoint === checkpoint)

const keyOf = (part: MessagePart) =>
  part.type === 'ui-resource'
    ? JSON.stringify([part.toolCallId, part.toolName, part.resource.uri])
    : ''
// Order is not part of the law: compare the ui-resource parts sorted by key.
const byKey = (parts: Array<MessagePart>) =>
  [...parts].sort((a, b) => keyOf(a).localeCompare(keyOf(b)))

/** Each owed row with its restored parts, or the verdict that stops the check. */
function restoredRows(
  observations: ReadonlyArray<Observation>,
  expected: Expected,
  law: string,
): Verdict | Array<{ owed: ExpectedRow; parts: Array<MessagePart> }> {
  const error = seen(observations, 'snapshot error')
  if (error)
    return violation(
      'snapshot error',
      `the snapshot threw: ${String(error.value)}`,
      law,
    )
  const restored = seen(observations, 'restored messages')?.value as Restored
  const rows = []
  for (const owed of expected.rows) {
    const message = restored.find((m) => m.id === owed.id)
    if (!message)
      return violation(
        'restored messages',
        `row ${owed.id} is missing after the snapshot`,
        law,
      )
    rows.push({ owed, parts: message.parts })
  }
  return rows
}

const ONCE = 'a restored ui-resource appears once'
const ONE_PART = 'a structured-output snapshot row becomes one part'

const shared = {
  histories: {
    arbitrary: history,
    states: [...STATES],
    runs: 100,
    fixedSeeds: [20261215],
    constructed,
  },
  model,
  driver,
  reached: (plan: History) => reachedStates(plan),
}

const duplicateFirstWidget = (trace: ReadonlyArray<Observation>) =>
  trace.map((o) =>
    o.checkpoint === 'restored messages'
      ? {
          ...o,
          value: (o.value as Restored).map((m) => {
            const widget = m.parts.find((p) => p.type === 'ui-resource')
            return widget ? { ...m, parts: [...m.parts, widget] } : m
          }),
        }
      : o,
  )

oracleProperty<History, Expected>({
  id: 'chat-snapshot/ui-resource-once',
  law: {
    statement:
      "For every MESSAGES_SNAPSHOT row, each ui-resource key (toolCallId, toolName, resource.uri) that the row's restored parts or its metadata.tanstack.uiResources hold shows as exactly one ui-resource part, and no other ui-resource part shows.",
    authority:
      'stream-processor.test.ts: "MESSAGES_SNAPSHOT does not duplicate restored ui-resource parts" and "MESSAGES_SNAPSHOT restores structured-output and ui-resource parts". Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: a restored ui-resource appears once; one ui-resource part per key.',
    limits:
      'The order of ui-resource parts is not compared. A metadata list that repeats one key is not generated (chat() never stores one). The listed copy of a restored key is deep-equal to it. Malformed ui-resource values are not generated.',
  },
  owns: ['src/activities/chat/messages.ts#appendUiResources'],
  ...shared,
  check: (_plan, observations, expected) => {
    const rows = restoredRows(observations, expected, ONCE)
    if (!Array.isArray(rows)) return rows
    for (const { owed, parts } of rows) {
      const verdict = differs(
        'restored messages',
        ONCE,
        byKey(parts.filter((p) => p.type === 'ui-resource')),
        byKey(owed.uiResources),
        `row ${owed.id}: the ui-resource parts differ from one per key`,
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'a restored ui-resource shows twice',
      law: ONCE,
      history: { constructed: 'a restored ui-resource is listed again' },
      corrupt: duplicateFirstWidget,
    },
    {
      name: 'a listed ui-resource is lost',
      law: ONCE,
      history: {
        constructed:
          'the documented row: a complete output and a listed ui-resource',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored messages'
            ? {
                ...o,
                value: (o.value as Restored).map((m) => ({
                  ...m,
                  parts: m.parts.filter((p) => p.type !== 'ui-resource'),
                })),
              }
            : o,
        ),
    },
  ],
})

oracleProperty<History, Expected>({
  id: 'chat-snapshot/structured-output-one-part',
  law: {
    statement:
      'For every assistant MESSAGES_SNAPSHOT wire row with metadata.tanstack.structuredOutput: a complete row with data gives one complete part with that data; a complete row without data gives no part; a streaming row gives one streaming part and an error row one error part, neither with data; any other status or none gives no part. A part keeps raw, partial, reasoning and errorMessage as stored. A row without a part shows its text.',
    authority:
      'stream-processor.test.ts: "MESSAGES_SNAPSHOT restores structured-output and ui-resource parts" and "MESSAGES_SNAPSHOT drops a complete structured-output without data and keeps the text". messages.ts snapshotStructuredOutput: "A complete part must carry `data`. Drop a malformed snapshot so the message falls back to plain text." StructuredOutputPart.data: "Not set until status === complete". Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-15: a streaming row restores as a streaming part with partial kept, an error row as an error part with errorMessage kept, an unknown status gives no part.',
    limits:
      'raw is a non-empty string and the row content equals it, as chat() writes it, so the text beside a part is not judged. reasoning is never empty (the code drops an empty one). Rows that already hold parts pass through and are not judged here. Part order beside ui-resources and message metadata are not compared.',
  },
  owns: ['src/activities/chat/messages.ts#snapshotStructuredOutput'],
  ...shared,
  check: (_plan, observations, expected) => {
    const rows = restoredRows(observations, expected, ONE_PART)
    if (!Array.isArray(rows)) return rows
    for (const { owed, parts } of rows) {
      if (!owed.output) continue
      const verdict = differs(
        'restored messages',
        ONE_PART,
        parts.filter((p) => p.type !== 'ui-resource'),
        owed.output,
        `row ${owed.id}: the restored parts differ from the stored structured output`,
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'a complete row without data still shows a part',
      law: ONE_PART,
      history: { constructed: 'a complete row without data' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored messages'
            ? {
                ...o,
                value: (o.value as Restored).map((m, i) =>
                  i === 0
                    ? {
                        ...m,
                        parts: [
                          {
                            type: 'structured-output',
                            status: 'complete',
                            raw: '{"ok":true}',
                            partial: { ok: true },
                          },
                        ],
                      }
                    : m,
                ),
              }
            : o,
        ),
    },
    {
      name: 'a streaming part loses partial',
      law: ONE_PART,
      history: {
        constructed: 'a streaming row and an error row keep every field',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored messages'
            ? {
                ...o,
                value: (o.value as Restored).map((m) => ({
                  ...m,
                  parts: m.parts.map((p) => {
                    if (p.type !== 'structured-output') return p
                    const { partial: _lost, ...rest } = p
                    return rest
                  }),
                })),
              }
            : o,
        ),
    },
  ],
})
