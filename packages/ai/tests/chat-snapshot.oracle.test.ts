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
 * the code drops an empty one. Only the own-metadata law compares message
 * metadata: a row's own fields stay on the message, and its part fields
 * leave (decision, 2026-12-21). Malformed ui-resource values are not
 * generated.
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
/** The row's own metadata: an app key, a `metadata.tanstack` field that is
 * not a part, both, or none. */
type Own = 'none' | 'app' | 'tanstack' | 'both'
/** An AG-UI assistant row: content and metadata, no parts. */
interface WireRow {
  form: 'wire'
  output: StoredOutput | null
  /** One slot per key. A wire row has no restored parts. */
  slots: Array<'none' | 'listed'>
  own: Own
}
/** A row that already holds `UIMessage` parts, as a TanStack server echoes. */
interface PartsRow {
  form: 'parts'
  slots: Array<Slot>
  own: Own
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

const ownMetadataOf = fc.constantFrom<Own>('none', 'app', 'tanstack', 'both')

const row: fc.Arbitrary<Row> = fc.oneof(
  fc.record({
    form: fc.constant('wire' as const),
    output: fc.option(storedOutput, { nil: null }),
    slots: slotArray('none', 'listed'),
    own: ownMetadataOf,
  }),
  fc.record({
    form: fc.constant('parts' as const),
    slots: slotArray('none', 'listed', 'restored', 'both'),
    own: ownMetadataOf,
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
  'a row has app metadata',
  'a row has a tanstack field beside its part fields',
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
    [STATES[10]]: plan.rows.some((r) => r.own === 'app' || r.own === 'both'),
    [STATES[11]]: plan.rows.some(
      (r) =>
        (r.own === 'tanstack' || r.own === 'both') &&
        (r.slots.some(isListed) || (r.form === 'wire' && r.output !== null)),
    ),
  }
  return STATES.filter((state) => reached[state])
}

const wire = (output: StoredOutput | null, ...listed: Array<number>): Row => ({
  form: 'wire',
  output,
  slots: KEYS.map((_, i) => (listed.includes(i) ? 'listed' : 'none')),
  own: 'none',
})
const restoredRow = (...slots: Array<Slot>): Row => ({
  form: 'parts',
  slots,
  own: 'none',
})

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
    // The part fields leave the metadata; the row's own fields stay.
    name: 'rows keep their own metadata beside their part fields',
    enters: [STATES[1], STATES[5], STATES[10], STATES[11]],
    build: (g: History): History => ({
      rows: [
        {
          ...wire(
            { status: 'complete', raw: '{"ok":true}', data: { ok: true } },
            0,
          ),
          own: 'both' as const,
        },
        {
          ...restoredRow('restored', 'listed', 'none', 'none'),
          own: 'tanstack' as const,
        },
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
  /** The row's own metadata, which the message keeps. */
  metadata?: Record<string, unknown>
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

/** The row's own metadata: an app key, and a tanstack field that is no
 * part. */
function ownMetadata(r: Row): Record<string, unknown> | undefined {
  const app = r.own === 'app' || r.own === 'both'
  const tanstack = r.own === 'tanstack' || r.own === 'both'
  if (!app && !tanstack) return undefined
  return {
    ...(app && { app: { source: 'store' } }),
    ...(tanstack && { tanstack: { runId: 'run-7' } }),
  }
}

function model(plan: History): Expected {
  return {
    rows: plan.rows.map((r, index) => ({
      id: rowId(index),
      metadata: ownMetadata(r),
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
  const own = ownMetadata(r)
  const tanstack = {
    ...(own?.tanstack as object | undefined),
    ...(r.form === 'wire' &&
      r.output !== null && { structuredOutput: r.output }),
    ...(listed.length > 0 && { uiResources: listed }),
  }
  const metadata =
    own?.app !== undefined || Object.keys(tanstack).length > 0
      ? {
          ...(own?.app !== undefined && { app: own.app }),
          ...(Object.keys(tanstack).length > 0 && { tanstack }),
        }
      : undefined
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
  observe(
    'restored metadata',
    structuredClone(
      processor.getMessages().map((m) => ({ id: m.id, metadata: m.metadata })),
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

const OWN_METADATA = "a snapshot row's own metadata shows on the live message"

/** A value as JSON keeps it: a key with no value is not there. */
const plain = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value))

oracleProperty<History, Expected>({
  id: 'chat-snapshot/own-metadata',
  law: {
    statement:
      "For every MESSAGES_SNAPSHOT row, the live message keeps the row's own metadata: its app keys and its metadata.tanstack fields, less the fields that become parts or fields of the message (structuredOutput and uiResources become parts, createdAt the message's createdAt, toolCallMetadata the metadata of the tool-call parts). A row with no own metadata gives a message with none.",
    authority:
      "Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-21 (eighteenth round, D6): a snapshot row's own metadata shows on the live message. messages.ts: message parts are the source of truth, so a message does not keep structuredOutput and uiResources once they are parts; createdAt becomes the message's createdAt, and toolCallMetadata goes onto each tool-call part (docs/protocol/metadata.md).",
    limits:
      'One app key and one tanstack field (runId) stand for the own metadata of a row. createdAt and toolCallMetadata are not generated here; the created-at law owns createdAt. The rows go to a new StreamProcessor, so no earlier message merges its metadata.',
  },
  owns: ['src/activities/chat/messages.ts#applySnapshotMetadata'],
  ...shared,
  check: (_plan, observations, expected) => {
    const error = seen(observations, 'snapshot error')
    if (error)
      return violation(
        'snapshot error',
        `the snapshot threw: ${String(error.value)}`,
        OWN_METADATA,
      )
    const restored = (seen(observations, 'restored metadata')?.value ??
      []) as Array<{ id: string; metadata?: unknown }>
    for (const owed of expected.rows) {
      const verdict = differs(
        'restored metadata',
        OWN_METADATA,
        plain(restored.find((m) => m.id === owed.id)?.metadata),
        owed.metadata,
        `row ${owed.id}: the message does not keep the row's own metadata`,
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: "the live message loses the row's own metadata",
      law: OWN_METADATA,
      history: {
        constructed: 'rows keep their own metadata beside their part fields',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored metadata'
            ? {
                ...o,
                value: (o.value as Array<{ id: string }>).map((m) => ({
                  id: m.id,
                })),
              }
            : o,
        ),
    },
    {
      name: 'the live message keeps a part field in its metadata',
      law: OWN_METADATA,
      history: {
        constructed: 'rows keep their own metadata beside their part fields',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored metadata'
            ? {
                ...o,
                value: (o.value as Array<{ id: string }>).map((m) => ({
                  ...m,
                  metadata: { tanstack: { runId: 'run-7', uiResources: [] } },
                })),
              }
            : o,
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// The time of a snapshot row
// ---------------------------------------------------------------------------

/** A time on a snapshot row or on its tool-result part: a Date, the ISO
 * text of one (as JSON turns a Date into text), text that is no time, or
 * none. A wire row carries it in metadata.tanstack.createdAt, a row with
 * UIMessage parts as its own createdAt. */
type Stamp = 'date' | 'iso' | 'bad' | 'none'
interface TimedRow {
  form: 'wire' | 'parts'
  /** The row's own createdAt. */
  row: Stamp
  /** The createdAt of the tool-result part that a parts row holds. */
  result: Stamp
}
interface TimedHistory {
  rows: Array<TimedRow>
}

const AT = '2026-08-20T00:00:00.000Z'

const stamp = fc.constantFrom<Stamp>('date', 'iso', 'bad', 'none')
const timedHistory: fc.Arbitrary<TimedHistory> = fc.record({
  rows: fc.array(
    fc.record({
      form: fc.constantFrom('wire', 'parts'),
      row: stamp,
      result: stamp,
    }),
    {
      minLength: 1,
      maxLength: 3,
    },
  ),
})

const TIME_STATES = [
  'a row time as ISO text',
  'a row time as a Date',
  'a row time that is no time',
  'a tool-result time as ISO text',
  'a tool-result time as a Date',
  'a tool-result time that is no time',
] as const

function timeStates(plan: TimedHistory) {
  const rows = plan.rows
  const results = rows.filter((r) => r.form === 'parts')
  const reached: Record<(typeof TIME_STATES)[number], boolean> = {
    [TIME_STATES[0]]: rows.some((r) => r.row === 'iso'),
    [TIME_STATES[1]]: rows.some((r) => r.row === 'date'),
    [TIME_STATES[2]]: rows.some((r) => r.row === 'bad'),
    [TIME_STATES[3]]: results.some((r) => r.result === 'iso'),
    [TIME_STATES[4]]: results.some((r) => r.result === 'date'),
    [TIME_STATES[5]]: results.some((r) => r.result === 'bad'),
  }
  return TIME_STATES.filter((state) => reached[state])
}

/** The time that shows: the stored time for a Date or its text, none for
 * text that is no time. A row with no time is not judged. */
const shownTime = (value: Stamp) =>
  value === 'date' || value === 'iso' ? AT : value === 'bad' ? null : undefined

interface TimesExpected {
  rows: Array<{ id: string; at?: string | null; result?: string | null }>
}

function timesModel(plan: TimedHistory): TimesExpected {
  return {
    rows: plan.rows.map((r, index) => ({
      id: rowId(index),
      ...(shownTime(r.row) !== undefined && { at: shownTime(r.row) }),
      ...(r.form === 'parts' && { result: shownTime(r.result) ?? null }),
    })),
  }
}

const stampValue = (value: Stamp) =>
  value === 'date'
    ? new Date(AT)
    : value === 'iso'
      ? AT
      : value === 'bad'
        ? 'not-a-date'
        : undefined

function timedRow(r: TimedRow, index: number): WireMessage {
  const at = stampValue(r.row)
  const resultAt = stampValue(r.result)
  const own = at === undefined ? {} : { createdAt: at }
  // An AG-UI row has no createdAt: the wire carries it in the row's
  // metadata.tanstack.createdAt.
  if (r.form === 'wire')
    return {
      id: rowId(index),
      role: 'assistant',
      content: 'hi',
      ...(at !== undefined && { metadata: { tanstack: { createdAt: at } } }),
    }
  // A UIMessage row rides `parts` and createdAt as extra keys, the way a
  // TanStack server echoes UIMessages.
  const echoed = {
    id: rowId(index),
    role: 'assistant' as const,
    parts: [
      { type: 'text' as const, content: 'restored' },
      {
        type: 'tool-result' as const,
        toolCallId: `call-${index}`,
        content: 'ok',
        state: 'complete' as const,
        ...(resultAt !== undefined && { createdAt: resultAt }),
      },
    ],
    ...own,
  }
  return echoed
}

/** A Date as its ISO text; anything else as it is, for the record. */
const timeOf = (value: unknown) =>
  value instanceof Date
    ? value.toISOString()
    : value === undefined
      ? null
      : `not a Date: ${String(value)}`

function timesDriver(
  plan: TimedHistory,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const processor = new StreamProcessor()
  try {
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      timestamp: 0,
      messages: plan.rows.map(timedRow),
    })
  } catch (error) {
    observe('snapshot error', errorText(error))
    return
  }
  observe(
    'restored times',
    processor.getMessages().map((m) => ({
      id: m.id,
      at: timeOf(m.createdAt),
      results: m.parts.flatMap((p) =>
        p.type === 'tool-result' ? [timeOf(p.createdAt)] : [],
      ),
    })),
  )
}

const TIMES = "a snapshot row's createdAt survives into the live message"

type RestoredTimes = Array<{
  id: string
  at: string | null
  results: Array<string | null>
}>

oracleProperty<TimedHistory, TimesExpected>({
  id: 'chat-snapshot/created-at',
  law: {
    statement:
      'For every MESSAGES_SNAPSHOT row, the createdAt of the row and of each tool-result part it holds shows on the live message as the same Date, when it is a Date or the ISO text of one; a createdAt that is text but no time is dropped.',
    authority:
      'Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-17 (seventeenth round): a MESSAGES_SNAPSHOT row\'s createdAt survives into the live message. stream-processor.test.ts: "normalizes nested dates on snapshot existing tool-result parts". messages.ts coerceCreatedAt: JSON.stringify turns a Date into a string, so persistence reload and the AG-UI wire both land as strings. 2026-12-15 (L10): a createdAt that is no time is dropped.',
    limits:
      'A row with no createdAt is not judged: the live chat stamps its own clock. One tool-result part per parts row. Numbers and null as times are not generated (L10 drops them too).',
  },
  owns: [
    'src/activities/chat/messages.ts#normalizeMessagePart',
    'src/activities/chat/messages.ts#applySnapshotMetadata',
  ],
  histories: {
    arbitrary: timedHistory,
    states: [...TIME_STATES],
    runs: 60,
    fixedSeeds: [20261218],
    constructed: [
      {
        // The authority test: one result time as text, one that is no time.
        name: 'two tool-result times, one that is no time',
        enters: [TIME_STATES[3], TIME_STATES[5]],
        build: (): TimedHistory => ({
          rows: [
            { form: 'parts', row: 'none', result: 'iso' },
            { form: 'parts', row: 'none', result: 'bad' },
          ],
        }),
      },
      {
        name: 'row times as a Date, as text and as no time',
        enters: [
          TIME_STATES[0],
          TIME_STATES[1],
          TIME_STATES[2],
          TIME_STATES[4],
        ],
        build: (): TimedHistory => ({
          rows: [
            { form: 'wire', row: 'iso', result: 'none' },
            { form: 'parts', row: 'date', result: 'date' },
            { form: 'wire', row: 'bad', result: 'none' },
          ],
        }),
      },
    ],
  },
  model: timesModel,
  driver: timesDriver,
  reached: (plan: TimedHistory) => timeStates(plan),
  check: (_plan, observations, expected) => {
    const error = seen(observations, 'snapshot error')
    if (error)
      return violation(
        'snapshot error',
        `the snapshot threw: ${String(error.value)}`,
        TIMES,
      )
    const restored = seen(observations, 'restored times')
      ?.value as RestoredTimes
    for (const owed of expected.rows) {
      const message = restored.find((m) => m.id === owed.id)
      if (!message)
        return violation(
          'restored times',
          `row ${owed.id} is missing after the snapshot`,
          TIMES,
        )
      const verdict =
        (owed.at !== undefined
          ? differs(
              'restored times',
              TIMES,
              message.at,
              owed.at,
              `row ${owed.id}: the row's time`,
            )
          : undefined) ??
        (owed.result !== undefined
          ? differs(
              'restored times',
              TIMES,
              message.results,
              [owed.result],
              `row ${owed.id}: the tool-result time`,
            )
          : undefined)
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'a tool-result time stays text',
      law: TIMES,
      history: { constructed: 'two tool-result times, one that is no time' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored times'
            ? {
                ...o,
                value: (o.value as RestoredTimes).map((m) => ({
                  ...m,
                  results: m.results.map((r) =>
                    r === AT ? `not a Date: ${AT}` : r,
                  ),
                })),
              }
            : o,
        ),
    },
    {
      name: 'a row time that is no time stays',
      law: TIMES,
      history: { constructed: 'row times as a Date, as text and as no time' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'restored times'
            ? {
                ...o,
                value: (o.value as RestoredTimes).map((m) =>
                  m.id === rowId(2)
                    ? { ...m, at: 'not a Date: not-a-date' }
                    : m,
                ),
              }
            : o,
        ),
    },
  ],
})

const FOLDED =
  "a snapshot row's folded card text leaves a message that shows its cards"

/** The text chat() folded from a child's card into a row, for the model. */
const FOLDED_TEXT = 'helper:\nNotes.'

/** The id chat() gives a routed run's host message. */
const HOST_ID = 'assistant:run-1'

/** The own metadata of the row an earlier snapshot showed. */
const EARLIER_METADATA = { app: { source: 'live' } }

/** A snapshot row that holds folded card text (metadata.tanstack.subagentText). */
interface FoldedHistory {
  /** The row's own metadata. */
  own: Own
  /** What the processor already shows under the row's id: nothing, the
   * message of a routed card, or a row of an earlier snapshot with other
   * metadata of its own (a server that echoed the chat). */
  live: 'none' | 'card' | 'row'
  /** Where the folded text sits in the row: alone; after the row's own text
   * in one string, as chat() folds it; in a text part of its own after the
   * row's own text part; after a tool call; or nowhere, because an app
   * edited the row after chat() folded it. */
  shape: 'alone' | 'joined' | 'own part' | 'after call' | 'edited'
}

const foldedHistory: fc.Arbitrary<FoldedHistory> = fc.record({
  own: ownMetadataOf,
  live: fc.constantFrom('none' as const, 'card' as const, 'row' as const),
  shape: fc.constantFrom(
    'alone' as const,
    'joined' as const,
    'own part' as const,
    'after call' as const,
    'edited' as const,
  ),
})

const FOLDED_STATES = [
  'the message shows its card',
  'no live message',
  'an earlier snapshot showed the row with other metadata',
  'the folded text alone',
  "the folded text after the row's own text",
  'the folded text in a part of its own',
  'the folded text after a tool call',
  'a mark whose text the row no longer holds',
  'a folded row with its own metadata',
  'a folded row with no own metadata',
] as const

function foldedStates(plan: FoldedHistory): Array<string> {
  return [
    plan.live === 'card'
      ? FOLDED_STATES[0]
      : plan.live === 'none'
        ? FOLDED_STATES[1]
        : FOLDED_STATES[2],
    plan.shape === 'alone'
      ? FOLDED_STATES[3]
      : plan.shape === 'joined'
        ? FOLDED_STATES[4]
        : plan.shape === 'own part'
          ? FOLDED_STATES[5]
          : plan.shape === 'after call'
            ? FOLDED_STATES[6]
            : FOLDED_STATES[7],
    plan.own === 'none' ? FOLDED_STATES[9] : FOLDED_STATES[8],
  ]
}

interface FoldedExpected {
  /** The text of each text part of the message, in order. */
  texts: Array<string>
  /** The row's own metadata; undefined when it is not judged. */
  metadata?: Record<string, unknown>
  judgesMetadata: boolean
}

/** The row's own text, beside the folded text. */
const ownText = (plan: FoldedHistory) =>
  plan.shape === 'alone' || plan.shape === 'after call' ? [] : ['Main']

function foldedModel(plan: FoldedHistory): FoldedExpected {
  // The client removes the folded text only from a message that still
  // shows its cards (docs/protocol/metadata.md).
  const texts =
    plan.live === 'card' || plan.shape === 'edited'
      ? ownText(plan)
      : plan.shape === 'joined'
        ? [`Main\n\n${FOLDED_TEXT}`]
        : [...ownText(plan), FOLDED_TEXT]
  // A row with no own metadata keeps what the live message had: the
  // earlier row's metadata (a routed card's message has none).
  const own =
    ownMetadata({ form: 'parts', slots: [], own: plan.own }) ??
    (plan.live === 'row' ? EARLIER_METADATA : undefined)
  return { texts, ...(own && { metadata: own }), judgesMetadata: true }
}

function foldedRow(plan: FoldedHistory): WireMessage {
  const own = ownMetadata({ form: 'parts', slots: [], own: plan.own })
  const mark = plan.shape === 'joined' ? `\n\n${FOLDED_TEXT}` : FOLDED_TEXT
  const metadata = {
    ...(own?.app !== undefined && { app: own.app }),
    tanstack: {
      ...(own?.tanstack as object | undefined),
      subagentText: [mark],
    },
  }
  if (
    plan.shape === 'alone' ||
    plan.shape === 'joined' ||
    plan.shape === 'edited'
  )
    return {
      id: HOST_ID,
      role: 'assistant',
      content:
        plan.shape === 'alone'
          ? FOLDED_TEXT
          : plan.shape === 'joined'
            ? `Main${mark}`
            : 'Main',
      metadata,
    }
  // A UIMessage row, as a TanStack server echoes it.
  const first: Array<MessagePart> =
    plan.shape === 'own part'
      ? [{ type: 'text', content: 'Main' }]
      : [
          {
            type: 'tool-call',
            id: 'call-1',
            name: 'lookup',
            arguments: '{}',
            state: 'input-complete',
          },
        ]
  return {
    id: HOST_ID,
    role: 'assistant',
    parts: [...first, { type: 'text', content: FOLDED_TEXT }],
    metadata,
  } as WireMessage
}

function foldedDriver(
  plan: FoldedHistory,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const processor = new StreamProcessor()
  try {
    if (plan.live === 'row')
      processor.processChunk({
        type: EventType.MESSAGES_SNAPSHOT,
        timestamp: 0,
        messages: [
          {
            id: HOST_ID,
            role: 'assistant',
            content: 'Earlier',
            metadata: EARLIER_METADATA,
          },
        ],
      })
    if (plan.live === 'card') {
      // A routed run: chat() names the card's message after the run and
      // puts the router plan on the card.
      const run = { runId: 'run-1', threadId: 'thread', timestamp: 0 }
      processor.processChunk({ ...run, type: EventType.RUN_STARTED })
      processor.processChunk({
        type: EventType.SUBAGENT_STARTED,
        subagentRunId: 'sa-1',
        name: 'helper',
        parentMessageId: HOST_ID,
        metadata: {
          tanstack: { subagentPlan: { steps: [{ names: ['helper'] }] } },
        },
        timestamp: 0,
      })
      processor.processChunk({
        type: EventType.SUBAGENT_FINISHED,
        subagentRunId: 'sa-1',
        timestamp: 0,
      })
      processor.processChunk({ ...run, type: EventType.RUN_FINISHED })
      processor.finalizeStream()
    }
    processor.processChunk({
      type: EventType.MESSAGES_SNAPSHOT,
      timestamp: 0,
      messages: [foldedRow(plan)],
    })
  } catch (error) {
    observe('snapshot error', errorText(error))
    return
  }
  const message = processor.getMessages().find((m) => m.id === HOST_ID)
  observe(
    'folded message',
    structuredClone({
      texts: (message?.parts ?? []).flatMap((part) =>
        part.type === 'text' ? [part.content] : [],
      ),
      metadata: message?.metadata,
    }),
  )
}

/** Metadata without the folded-text mark, which this law does not judge. */
function withoutMark(metadata: unknown): unknown {
  const value = plain(metadata) as Record<string, unknown> | undefined
  if (value === undefined) return undefined
  const tanstack = value.tanstack as Record<string, unknown> | undefined
  if (tanstack === undefined || !('subagentText' in tanstack)) return value
  const { subagentText: _mark, ...rest } = tanstack
  return { ...value, tanstack: rest }
}

oracleProperty<FoldedHistory, FoldedExpected>({
  id: 'chat-snapshot/folded-text',
  law: {
    statement:
      "For every MESSAGES_SNAPSHOT row that holds text chat() folded from subagent cards (metadata.tanstack.subagentText), the live message loses that text when it still shows its cards, and keeps it otherwise; the rest of the row's text stays, and the message keeps the row's own metadata; a row with no own metadata keeps the metadata of the live message with its id.",
    authority:
      "docs/protocol/metadata.md, Folded subagent text: metadata.tanstack.subagentText lists the text that came from subagent cards, for the model; in a MESSAGES_SNAPSHOT, the client removes that text from a message that still shows its cards. Decision by Alem Tuzlak (GitHub AlemTuzlak), 2026-12-21 (eighteenth round, D2): chat() marks text that came from folded subagent cards in snapshot rows, and the processor keeps the live cards there instead; D6: a snapshot row's own metadata shows on the live message. 2026-12-21 (twenty-first round): a snapshot row with no metadata over a live message that has metadata keeps the live metadata; stream-processor.test.ts, test 'snapshot that omits user metadata keeps in-memory user metadata'.",
    limits:
      'One routed card, which a run of the same processor showed before the snapshot, or one row of an earlier snapshot with the same id. Whether the live message keeps the mark itself is not judged.',
  },
  owns: [
    'src/activities/chat/stream/processor.ts#withoutCardText',
    // The snapshot path that applies the row over the live chat.
    'src/activities/chat/stream/processor.ts#StreamProcessor.handleMessagesSnapshotEvent',
  ],
  histories: {
    arbitrary: foldedHistory,
    states: [...FOLDED_STATES],
    runs: 40,
    fixedSeeds: [20261221],
    constructed: [
      {
        name: 'a folded row after its own text, over its card',
        enters: [FOLDED_STATES[0], FOLDED_STATES[4], FOLDED_STATES[8]],
        build: (): FoldedHistory => ({
          own: 'both',
          live: 'card',
          shape: 'joined',
        }),
      },
      {
        // The row's own metadata replaces what the earlier row showed.
        name: 'a folded row over an earlier row with other metadata',
        enters: [FOLDED_STATES[2], FOLDED_STATES[4], FOLDED_STATES[8]],
        build: (): FoldedHistory => ({
          own: 'both',
          live: 'row',
          shape: 'joined',
        }),
      },
      {
        // A row with no own metadata keeps the earlier row's metadata.
        name: 'a folded row with no own metadata over an earlier row',
        enters: [FOLDED_STATES[2], FOLDED_STATES[3], FOLDED_STATES[9]],
        build: (): FoldedHistory => ({
          own: 'none',
          live: 'row',
          shape: 'alone',
        }),
      },
      {
        name: 'a folded row alone, with no live message',
        enters: [FOLDED_STATES[1], FOLDED_STATES[3], FOLDED_STATES[9]],
        build: (): FoldedHistory => ({
          own: 'none',
          live: 'none',
          shape: 'alone',
        }),
      },
      {
        name: 'folded text in a part of its own, over its card',
        enters: [FOLDED_STATES[0], FOLDED_STATES[5], FOLDED_STATES[8]],
        build: (): FoldedHistory => ({
          own: 'app',
          live: 'card',
          shape: 'own part',
        }),
      },
      {
        name: 'folded text after a tool call, over its card',
        enters: [FOLDED_STATES[0], FOLDED_STATES[6], FOLDED_STATES[8]],
        build: (): FoldedHistory => ({
          own: 'tanstack',
          live: 'card',
          shape: 'after call',
        }),
      },
      {
        name: 'an edited row keeps its mark, over its card',
        enters: [FOLDED_STATES[0], FOLDED_STATES[7], FOLDED_STATES[8]],
        build: (): FoldedHistory => ({
          own: 'app',
          live: 'card',
          shape: 'edited',
        }),
      },
    ],
  },
  model: foldedModel,
  driver: foldedDriver,
  reached: (plan: FoldedHistory) => foldedStates(plan),
  check: (_plan, observations, expected) => {
    const error = seen(observations, 'snapshot error')
    if (error)
      return violation(
        'snapshot error',
        `the snapshot threw: ${String(error.value)}`,
        FOLDED,
      )
    const shown = seen(observations, 'folded message')?.value as {
      texts: Array<string>
      metadata?: unknown
    }
    return (
      differs(
        'folded message',
        FOLDED,
        shown.texts,
        expected.texts,
        "the message's text is not the row's text as its cards show it",
      ) ??
      (expected.judgesMetadata
        ? differs(
            'folded message',
            FOLDED,
            withoutMark(shown.metadata),
            expected.metadata,
            "the message does not keep the row's own metadata",
          )
        : undefined) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'the folded text stays beside the cards',
      law: FOLDED,
      history: {
        constructed: 'a folded row after its own text, over its card',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'folded message'
            ? {
                ...o,
                value: {
                  ...(o.value as object),
                  texts: [`Main\n\n${FOLDED_TEXT}`],
                },
              }
            : o,
        ),
    },
    {
      name: "the message loses the row's own metadata",
      law: FOLDED,
      history: {
        constructed: 'folded text in a part of its own, over its card',
      },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'folded message'
            ? { ...o, value: { ...(o.value as object), metadata: undefined } }
            : o,
        ),
    },
  ],
})
