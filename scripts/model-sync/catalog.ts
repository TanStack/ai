/**
 * modelschemas catalog rows for native-provider model-meta inserts.
 *
 * Each provider's own catalog supplies ids, activity, limits, modalities,
 * capabilities, reasoning and server tools. A field the catalog leaves `null`
 * is unknown and writes nothing. There is no second source, and model-meta
 * carries no prices (they change too often to ship in a package).
 */

import { toModelConstName } from './ids'
import type { Model } from '@modelschemas/client'
import type { SyncedProvider } from './provider-supports'

/** The fields of a modelschemas row that the sync reads. */
export type CatalogModel = Pick<
  Model,
  | 'rawId'
  | 'activity'
  | 'firstSeenAt'
  | 'deprecatedAt'
  | 'contextWindow'
  | 'maxOutput'
  | 'modalities'
  | 'capabilities'
  | 'reasoning'
  | 'serverTools'
  | 'aliasOf'
  | 'firstParty'
>

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Check = (value: unknown) => boolean

const isNumber: Check = (value) =>
  typeof value === 'number' && Number.isFinite(value)
const isString: Check = (value) => typeof value === 'string'
const isStringList: Check = (value) =>
  Array.isArray(value) && value.every(isString)
const nullOr =
  (check: Check): Check =>
  (value) =>
    value === null || check(value)

/**
 * The shape each field must have. The client does no runtime validation, so
 * this is the only guard against a changed payload. A missing key fails: the
 * catalog sends `null` for an unknown fact, never an absent key.
 */
const FIELD_CHECKS: Record<keyof CatalogModel, Check> = {
  rawId: (value) => typeof value === 'string' && value.length > 0,
  activity: nullOr(isString),
  firstSeenAt: isNumber,
  deprecatedAt: nullOr(isNumber),
  contextWindow: nullOr(isNumber),
  maxOutput: nullOr(isNumber),
  modalities: nullOr(
    (value) =>
      isRecord(value) &&
      [value.input, value.output].every(
        (list) => list == null || isStringList(list),
      ),
  ),
  capabilities: nullOr(
    (value) =>
      isRecord(value) &&
      Object.values(value).every((flag) => typeof flag === 'boolean'),
  ),
  reasoning: nullOr(isRecord),
  serverTools: nullOr(isStringList),
  aliasOf: nullOr(isString),
  firstParty: nullOr((value) => typeof value === 'boolean'),
}

function invalidField(row: unknown): string | null {
  if (!isRecord(row)) return 'row'
  const failed = Object.entries(FIELD_CHECKS).find(
    ([field, check]) => !check(row[field]),
  )
  return failed ? failed[0] : null
}

function isCatalogModel(row: unknown): row is CatalogModel {
  return invalidField(row) === null
}

/**
 * Check a `listModels` payload. Every row must have every field the sync
 * reads, in the shape it reads it. One renamed or retyped field throws: it
 * must not look like "no new models", or let a row past a check.
 */
export function parseCatalogModels(data: unknown): Array<CatalogModel> {
  const rows = isRecord(data) ? data.models : undefined
  if (!Array.isArray(rows)) {
    throw new Error('modelschemas listModels: no models array')
  }
  return rows.map((row: unknown, index) => {
    if (!isCatalogModel(row)) {
      const id = isRecord(row) ? JSON.stringify(row.rawId) : 'not an object'
      throw new Error(
        `modelschemas listModels: row ${index} (${id}) has a missing or invalid '${invalidField(row)}'`,
      )
    }
    return row
  })
}

/** A capability flag the catalog states as `true`. Absent or `false` is not. */
export function hasCapability(
  model: CatalogModel,
  ...flags: Array<string>
): boolean {
  return flags.some((flag) => model.capabilities?.[flag] === true)
}

/**
 * The model itself reasons. `reasoning_effort` and `include_reasoning` do not
 * count: they say the endpoint accepts the parameter, for every model on it.
 */
export function reasons(model: CatalogModel): boolean {
  return model.reasoning != null || hasCapability(model, 'reasoning')
}

export interface NativeInsertRules {
  provider: SyncedProvider
  skipPatterns: Array<string>
  cutoffTimestamp: number
}

/**
 * Why this native row should not be inserted. `null` means keep going.
 * `aliasTargets` holds every id that another row of the provider names in
 * `aliasOf`.
 */
export function skipNativeModelReason(
  model: CatalogModel,
  rules: NativeInsertRules,
  aliasTargets: ReadonlySet<string> = new Set(),
): string | null {
  if (model.deprecatedAt != null) return 'deprecated'
  if (model.activity !== 'chat') return `activity ${model.activity}`
  const { input, output } = model.modalities ?? {}
  if (!input?.length) return 'no input modalities'
  if (!output?.includes('text')) return 'no text output'
  if (output.includes('image')) return 'image output'
  if (rules.skipPatterns.some((pattern) => model.rawId.startsWith(pattern))) {
    return 'skip pattern'
  }
  // Mistral hosts other makers' models. `ai-mistral` lists Mistral's own.
  if (rules.provider === 'mistral' && model.firstParty === false) {
    return 'hosted third-party model'
  }
  // OpenAI points an undated id at its dated snapshot (`gpt-5.5` at
  // `gpt-5.5-2026-04-23`). The undated id is the public one.
  if (rules.provider === 'openai' && aliasTargets.has(model.rawId)) {
    return 'dated snapshot'
  }
  // ponytail: a regex, because the Anthropic catalog has no alias rows. A
  // dated row lists its undated id in `aliases`, and no row states `aliasOf`.
  if (rules.provider === 'anthropic' && /-\d{8}$/.test(model.rawId)) {
    return 'dated snapshot'
  }
  // OpenAI needs the levels: without them the row would say the model does
  // not reason, and the adapter would send it sampling parameters.
  if (
    rules.provider === 'openai' &&
    reasons(model) &&
    !model.reasoning?.efforts?.length
  ) {
    return 'reasoning levels unknown'
  }
  // `firstSeenAt` is the provider's release date when it states one.
  if (model.firstSeenAt < rules.cutoffTimestamp) return 'too old'
  return null
}

export interface NativeInsertSelection {
  inserts: Array<CatalogModel>
  /** Count of every skip, by reason. */
  skipped: Record<string, number>
}

/** Pick the catalog rows that become new model-meta constants. */
export function selectNativeInserts(
  rows: Array<CatalogModel>,
  rules: NativeInsertRules,
  isSynced: (rawId: string) => boolean,
): NativeInsertSelection {
  const selection: NativeInsertSelection = { inserts: [], skipped: {} }
  const aliasTargets = new Set(rows.flatMap((row) => row.aliasOf ?? []))
  for (const row of rows) {
    const reason =
      skipNativeModelReason(row, rules, aliasTargets) ??
      (isSynced(row.rawId) ? 'already synced' : null)
    if (reason) {
      selection.skipped[reason] = (selection.skipped[reason] ?? 0) + 1
    } else {
      selection.inserts.push(row)
    }
  }
  return selection
}

export function alreadySynced(
  rawId: string,
  existingIds: Set<string>,
  existingConstNames: Set<string>,
): boolean {
  return (
    existingIds.has(rawId.replaceAll('.', '-')) ||
    existingConstNames.has(toModelConstName(rawId))
  )
}
