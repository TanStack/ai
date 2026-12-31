import type { NullWideningMap } from '@tanstack/ai-utils'
import type { Tool } from '@tanstack/ai'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'

/**
 * String `format` values accepted by OpenAI's strict Structured Outputs subset.
 * Any other format (e.g. "uri", "uri-reference", "regex") causes the API to
 * reject the whole request with `400 ... '<format>' is not a valid format`.
 * MCP servers and hand-written tools routinely declare such formats, so we strip
 * the unsupported ones before sending. See:
 * https://platform.openai.com/docs/guides/structured-outputs#supported-properties
 */
const SUPPORTED_STRING_FORMATS = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'ipv4',
  'ipv6',
  'uuid',
])

const LITERAL_KEYWORDS = new Set(['const', 'enum', 'default', 'examples'])
// The keys under these keywords are names (a property named `const`), not
// keywords, so each value is a schema.
const SCHEMA_MAP_KEYWORDS = new Set([
  'properties',
  'patternProperties',
  'dependentSchemas',
  // Draft-04/07: a property name maps to a schema (or a list of names).
  'dependencies',
  '$defs',
  'definitions',
])

/** Clone JSON data without interpreting any of its keys as schema keywords. */
function cloneDataValue(node: any): any {
  if (Array.isArray(node)) return node.map(cloneDataValue)
  if (node === null || typeof node !== 'object') return node
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, cloneDataValue(value)]),
  )
}

/**
 * Recursively drop JSON-Schema `format` keywords whose value isn't in OpenAI's
 * strict-mode allowlist. Pure — returns a fresh tree and never mutates `node`,
 * so the caller's original tool definition is left intact.
 *
 * A property *named* `format` always has a schema (object/boolean) value, never
 * a bare string, so it is preserved and recursed into; only the `format`
 * *keyword* (whose value is a string) is subject to removal.
 *
 * Data-value keywords (`default`, `examples`, `const`, `enum`) are cloned
 * verbatim: objects inside them may legitimately have a `format` string field.
 */
export function stripUnsupportedFormats(node: any): any {
  return stripFormatsInSchemaNode(node, false)
}

function stripFormatsInSchemaNode(node: any, isSchemaMap: boolean): any {
  if (Array.isArray(node)) {
    return node.map((item) => stripFormatsInSchemaNode(item, false))
  }
  if (node === null || typeof node !== 'object') return node

  // `Object.fromEntries` keeps an own key named `__proto__`. An assignment
  // `out['__proto__'] = x` would set the prototype instead.
  return Object.fromEntries(
    Object.entries(node)
      .filter(
        ([key, value]) =>
          key !== 'format' ||
          typeof value !== 'string' ||
          SUPPORTED_STRING_FORMATS.has(value),
      )
      .map(([key, value]) => [
        key,
        !isSchemaMap && LITERAL_KEYWORDS.has(key)
          ? cloneDataValue(value)
          : stripFormatsInSchemaNode(
              value,
              !isSchemaMap && SCHEMA_MAP_KEYWORDS.has(key),
            ),
      ]),
  )
}

/**
 * Transform a JSON schema to be compatible with OpenAI's structured output requirements.
 * OpenAI requires:
 * - All properties must be in the `required` array
 * - Optional fields should have null added to their type union
 * - additionalProperties must be false for objects
 * - String-keyed records become `[{ key, value }]` lists so they stay strict
 * - String `format` keywords must be from a fixed allowlist (others are stripped)
 *
 * @param schema - JSON schema to transform
 * @param originalRequired - Original required array (to know which fields were optional)
 * @returns Transformed schema compatible with OpenAI structured output
 */
export function makeStructuredOutputCompatible(
  schema: Record<string, any>,
  originalRequired?: Array<string>,
  options?: StrictSchemaOptions,
): Record<string, any> {
  return makeStructuredOutputCompatibleWithMap(
    schema,
    originalRequired,
    options,
  ).schema
}

export interface StructuredOutputCompatibility {
  schema: Record<string, any>
  nullWideningMap: NullWideningMap | undefined
  /**
   * Positions where an open object (a map/record) was replaced by a
   * `[{ key, value }]` array on the wire. The inverse walks this map before
   * validation. Absent when the schema has no records.
   */
  recordMap?: StrictRecordMap | undefined
}

/**
 * Marks the schema positions where a record was sent as a key/value list.
 * `record` is set on the position itself; `values` describes the record's
 * value schema, so nested records and objects round-trip too.
 */
export type StrictRecordMap = {
  record?: boolean
  properties?: Record<string, StrictRecordMap>
  items?: StrictRecordMap | Array<StrictRecordMap>
  values?: StrictRecordMap
  variants?: {
    discriminator: string
    maps: Array<[DiscriminatorValue, StrictRecordMap]>
  }
}

interface CoercedStrictSchema extends StructuredOutputCompatibility {
  recordMap: StrictRecordMap | undefined
  hasUntrackableAnyOfWidening: boolean
}

/**
 * Strict-schema conversion plus an exact map of the nullability introduced by
 * that conversion. Consumers can pass provider output through
 * `undoNullWidening` before validating it against the original schema.
 */
export function makeStructuredOutputCompatibleWithMap(
  schema: Record<string, any>,
  originalRequired?: Array<string>,
  options?: StrictSchemaOptions,
): StructuredOutputCompatibility {
  // A record root would become an array root, which strict function
  // `parameters` (and a structured-output root) cannot be. Leave it open so
  // the caller falls back to non-strict instead of sending an invalid root.
  if (isRecordSchema(schema)) {
    return {
      schema: stripUnsupportedFormats(schema),
      nullWideningMap: undefined,
      recordMap: undefined,
    }
  }
  const strictOptions = options ?? {}
  const input = strictOptions.discriminatedUnions
    ? discriminatedOneOfToAnyOf(schema)
    : schema
  const {
    schema: strictSchema,
    nullWideningMap,
    recordMap,
  } = coerceStrictSchema(input, originalRequired, input, strictOptions)
  return {
    schema: stripUnsupportedFormats(strictSchema),
    nullWideningMap,
    recordMap,
  }
}

/**
 * JSON-Schema keywords outside OpenAI's strict Structured Outputs subset. A
 * schema using any of these can't be coerced into a strict-valid shape, and
 * sending it with `strict: true` makes the API reject the ENTIRE request
 * (e.g. `400 Invalid schema ... 'additionalProperties' is required to be ...`).
 * Tools with such schemas are emitted with `strict: false` instead (see the
 * tool converters) so they remain callable. MCP servers (e.g. Notion) routinely
 * emit these.
 *
 * - `oneOf` / `allOf` / `not` — combinator keywords strict mode rejects
 * - `prefixItems` — 2020-12 tuple keyword. openai-node's strict transform
 *   rejects it, so we send those tools with `strict: false` instead
 * - `patternProperties` / `uniqueItems` — strict mode does not permit them
 * - `$ref` / `$defs` / `definitions` — references and definition pools whose
 *   object subschemas escape the `additionalProperties: false` normalization
 *   strict mode requires
 */
const STRICT_UNSUPPORTED_KEYWORDS: ReadonlyArray<string> = [
  'oneOf',
  'allOf',
  'not',
  'prefixItems',
  'patternProperties',
  'uniqueItems',
  '$ref',
  '$defs',
  'definitions',
]

/**
 * Keys that give a schema node a resolvable type under OpenAI's strict subset.
 * A schema-position node carrying none of these is *typeless* (e.g. the empty
 * `{}` that `z.any()` / `z.unknown()` emit). Strict mode requires every schema
 * to declare a type, so a typeless node 400s the whole request — such tools
 * must be sent with `strict: false` instead. (`oneOf`/`allOf`/`$ref` count as
 * type indicators here even though they're independently strict-unsupported;
 * the keyword check below already rejects them.)
 */
const TYPE_INDICATOR_KEYWORDS: ReadonlyArray<string> = [
  'type',
  'enum',
  'const',
  'anyOf',
  'oneOf',
  'allOf',
  '$ref',
]

/**
 * Returns `false` when `schema` cannot be made strict-compatible and must be
 * sent with `strict: false`. Two ways that happens:
 *
 * 1. It uses a JSON-Schema keyword outside OpenAI's strict subset anywhere in
 *    the tree (`oneOf`/`allOf`/`not`/`prefixItems`/`$ref`/`$defs`).
 * 2. It contains a *typeless* schema node — a property/items/anyOf entry with
 *    no `type` (nor `enum`/`const`/combinator), e.g. the `{}` that `z.any()`
 *    produces. Strict mode rejects typeless schemas.
 * 3. It contains an open object schema. OpenAI strict mode requires objects to
 *    set `additionalProperties: false`, which would change the semantics of a
 *    free-form map rather than merely normalizing it.
 * 4. An `anyOf` variant itself needs null widening or a record rewrite, and
 *    another variant takes objects or arrays too. The inverse map is
 *    intentionally schema-blind, so without a discriminator it cannot select a
 *    variant without risking removal of a genuine nullable value accepted by
 *    another variant.
 *
 * For (1), the scan matches keyword keys only. It skips property names, and
 * it does not enter literal values (`const`, `enum`, `default`, `examples`).
 */
export function isStrictModeCompatible(
  schema: unknown,
  options?: StrictSchemaOptions,
): boolean {
  return strictModeFallbackReason(schema, options) === undefined
}

/**
 * Why `schema` must be sent with `strict: false`, or `undefined` when it can be
 * strict. Runs the same checks as `isStrictModeCompatible`, in the same order.
 */
export function strictModeFallbackReason(
  schema: unknown,
  options?: StrictSchemaOptions,
): string | undefined {
  if (options?.discriminatedUnions) {
    schema = discriminatedOneOfToAnyOf(schema)
  }
  // A record root has to become an array on the wire, and a strict function
  // `parameters` root must stay an object. Nested records convert; a root one
  // keeps the tool non-strict.
  if (isSchemaObject(schema) && isRecordSchema(schema)) {
    return 'schema root is a record, which strict mode cannot express as an object'
  }
  if (isSchemaObject(schema) && Array.isArray(schema.anyOf)) {
    return 'schema root is anyOf, and strict mode needs an object root'
  }
  const keyword = findStrictUnsupportedKeyword(schema)
  if (keyword !== undefined) {
    return `schema uses ${keyword}, which strict mode does not support`
  }
  if (containsTypelessSchema(schema)) {
    return 'schema has a node with no type (for example z.any() or z.unknown())'
  }
  if (containsOpenObject(schema, options?.records === true)) {
    return 'schema has an open object (for example z.record())'
  }
  if (containsUntrackableAnyOfWidening(schema, options ?? {})) {
    return 'schema has an optional field or a record in an anyOf of several objects or lists, or in an anyOf that has its own object or array keyword'
  }
  return undefined
}

/**
 * Schema conversion options. `records` is opt-in: a tool or structured-output
 * schema can send a record as a key/value list and restore it before
 * validation. Callers that cannot run the inverse leave it off, so an open
 * record keeps its previous non-strict fallback.
 */
export interface StrictSchemaOptions {
  records?: boolean
  /**
   * Send a discriminated `oneOf` as `anyOf` and record per-variant null
   * widening, keyed by the discriminator's `const`. Only where the caller
   * restores the response with that map (`restoreStrictValue`).
   */
  discriminatedUnions?: boolean
}

/** Options for tool input schemas, which the tool input normalizer restores. */
export const TOOL_SCHEMA_OPTIONS: StrictSchemaOptions = {
  records: true,
  discriminatedUnions: true,
}

/**
 * Options for a structured-output request and its response restore: the
 * same as tool inputs. Returns `undefined` when the schema has a rewrite the
 * inverse map cannot track (e.g. a record next to another object in `anyOf`),
 * matching the tool path's fallback.
 */
export function structuredOutputSchemaOptions(
  schema: Record<string, any>,
): StrictSchemaOptions | undefined {
  return isStrictModeCompatible(schema, TOOL_SCHEMA_OPTIONS)
    ? TOOL_SCHEMA_OPTIONS
    : undefined
}

/** Options that every `openai-base` text adapter accepts in its config. */
export interface OpenAIBaseTextAdapterOptions {
  /**
   * In development, warn once per tool that is sent with `strict: false`
   * because its schema cannot be strict. Set to `false` to turn the warning
   * off. It never runs when `NODE_ENV` is `production`. Default: `true`.
   */
  strictFallbackWarning?: boolean
}

/** Options for the generic OpenAI-compatible text adapters. */
export interface OpenAICompatibleTextAdapterOptions extends OpenAIBaseTextAdapterOptions {
  /**
   * Set to false to send function tools with their original JSON Schema
   * and strict: false. By default, use strict mode when the schema allows it.
   */
  strictTools?: boolean
}

// ponytail: keyed on the Tool object, so a tool defined once warns once per
// process. Tools rebuilt per request (e.g. from MCP) warn once per request.
const warnedStrictFallback = new WeakSet<Tool>()

/**
 * Warn once per tool that is sent with `strict: false` because its schema
 * cannot be strict. The tool still works, but the model is not held to the
 * schema, so the developer must know (#1213).
 */
export function warnStrictFallback(
  tools: Array<Tool> | undefined,
  logger: InternalLogger,
): void {
  // Development only. `process` is absent on some runtimes (e.g. Workers).
  if (typeof process !== 'undefined' && process.env.NODE_ENV === 'production')
    return
  for (const tool of tools ?? []) {
    if (!tool.inputSchema || warnedStrictFallback.has(tool)) continue
    const reason = strictModeFallbackReason(
      tool.inputSchema,
      TOOL_SCHEMA_OPTIONS,
    )
    if (reason === undefined) continue
    warnedStrictFallback.add(tool)
    logger.warn(`tool "${tool.name}" sent with strict: false: ${reason}`, {
      tool: tool.name,
    })
  }
}

/**
 * Reports strict conversions whose rewrites cannot be represented by the
 * schema-blind inverse map: widening or a record rewrite inside an `anyOf`
 * where more than one variant takes objects or arrays and no discriminator
 * tells them apart.
 */
function containsUntrackableAnyOfWidening(
  schema: unknown,
  options: StrictSchemaOptions,
): boolean {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    return false
  }
  return coerceStrictSchema(
    schema as Record<string, any>,
    undefined,
    schema as Record<string, any>,
    options,
  ).hasUntrackableAnyOfWidening
}

/**
 * Reports object schemas that cannot be closed without changing their input
 * semantics. Objects with `properties` and no explicit
 * `additionalProperties` are safe because `coerceStrictSchema` closes them.
 * A pure record (no fixed properties, schema-typed `additionalProperties`) is
 * also safe: `coerceStrictSchema` sends it as a key/value list instead.
 */
function containsOpenObject(node: unknown, records: boolean): boolean {
  if (Array.isArray(node)) {
    return node.some((child) => containsOpenObject(child, records))
  }
  if (node === null || typeof node !== 'object') return false

  const schema = node as Record<string, unknown>
  const type = schema['type']
  const isObjectSchema =
    type === 'object' || (Array.isArray(type) && type.includes('object'))

  if (isObjectSchema && !(records && isRecordSchema(schema))) {
    if (
      'additionalProperties' in schema &&
      schema['additionalProperties'] !== false
    ) {
      return true
    }

    const properties = schema['properties']
    const hasProperties =
      properties !== null &&
      typeof properties === 'object' &&
      !Array.isArray(properties)
    if (!hasProperties && schema['additionalProperties'] !== false) {
      return true
    }
  }

  return Object.values(schema).some((child) =>
    containsOpenObject(child, records),
  )
}

/** Finds an unsupported keyword, skipping property names and literal values. */
function findStrictUnsupportedKeyword(node: unknown): string | undefined {
  if (Array.isArray(node)) {
    return firstDefined(node, findStrictUnsupportedKeyword)
  }
  if (!isSchemaObject(node)) return undefined
  return firstDefined(Object.entries(node), ([key, value]) => {
    if (STRICT_UNSUPPORTED_KEYWORDS.includes(key)) return key
    if (LITERAL_KEYWORDS.has(key)) return undefined
    const isSchemaMap = SCHEMA_MAP_KEYWORDS.has(key) && isSchemaObject(value)
    return findStrictUnsupportedKeyword(
      isSchemaMap ? Object.values(value) : value,
    )
  })
}

function firstDefined<TItem, TResult>(
  items: Array<TItem>,
  find: (item: TItem) => TResult | undefined,
): TResult | undefined {
  for (const item of items) {
    const found = find(item)
    if (found !== undefined) return found
  }
  return undefined
}

/** A schema-position node that declares no type and so 400s strict mode. */
function isTypelessSchema(node: unknown): boolean {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    // JSON Schema permits bare boolean nodes; malformed inputs may contain
    // other primitives. OpenAI's strict subset requires a declared type, so
    // preserve the containing tool by sending it in non-strict mode.
    return true
  }
  return !TYPE_INDICATOR_KEYWORDS.some((key) => key in node)
}

/**
 * Walks the genuine schema positions (property values, `items`, `anyOf`
 * variants) and reports whether any is typeless. Unlike the keyword walk this
 * must respect structure: an empty `{}` is only a problem at a schema position,
 * not e.g. an empty `properties` map.
 */
function containsTypelessSchema(node: unknown): boolean {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    return false
  }
  const schema = node as Record<string, any>

  const children: Array<unknown> = []
  if (schema.properties && typeof schema.properties === 'object') {
    children.push(...Object.values(schema.properties))
  }
  if (schema.items !== undefined) {
    children.push(
      ...(Array.isArray(schema.items) ? schema.items : [schema.items]),
    )
  }
  if (Array.isArray(schema.anyOf)) {
    children.push(...schema.anyOf)
  }
  // A record's values are schema positions too. Without this, a record of
  // `z.unknown()` would look convertible but send a typeless `{}` value.
  if (isSchemaObject(schema.additionalProperties)) {
    children.push(schema.additionalProperties)
  }

  return children.some(
    (child) => isTypelessSchema(child) || containsTypelessSchema(child),
  )
}

/**
 * Strict-mode structural rewrite (required widening, nullability,
 * additionalProperties). Kept private so the public entry point can apply the
 * format-stripping pass exactly once over the fully-rewritten tree.
 */
function pruneMap(map: NullWideningMap): NullWideningMap | undefined {
  return Object.keys(map).length > 0 ? map : undefined
}

function isSchemaObject(schema: unknown): schema is Record<string, any> {
  return typeof schema === 'object' && schema !== null && !Array.isArray(schema)
}

/** True when a JSON Schema `type` is, or includes, `name`. */
function hasType(schema: Record<string, any>, name: string): boolean {
  const type = schema.type
  return type === name || (Array.isArray(type) && type.includes(name))
}

/** Object keywords whose semantics a key/value list cannot preserve. */
const RECORD_UNSUPPORTED_KEYWORDS: ReadonlyArray<string> = [
  'patternProperties',
  'dependencies',
  'dependentRequired',
  'dependentSchemas',
  'unevaluatedProperties',
  'anyOf',
  'enum',
  'const',
]

/**
 * zod 4 emits `propertyNames: { type: 'string' }` for a string-keyed record.
 * That is the only key constraint the key/value list reproduces (as
 * `key: { type: 'string' }`); constrained or non-string keys keep the tool
 * non-strict instead of silently dropping their restrictions.
 */
function hasStringRecordKey(schema: Record<string, any>): boolean {
  const propertyNames = schema.propertyNames
  if (propertyNames === undefined) return true
  if (!isSchemaObject(propertyNames) || propertyNames.type !== 'string') {
    return false
  }
  return Object.keys(propertyNames).every(
    (key) => key === 'type' || key === 'description' || key === 'title',
  )
}

/**
 * A pure map: object-typed, no fixed properties, and every extra key described
 * by a schema. Hybrid objects (`properties` plus an open
 * `additionalProperties`) are deliberately excluded: a key/value list would
 * drop their fixed-property semantics, so those tools keep `strict: false`.
 */
function isRecordSchema(schema: Record<string, any>): boolean {
  const type = schema.type
  const isObject =
    type === 'object' || (Array.isArray(type) && type.includes('object'))
  if (!isObject) return false

  // A union that already accepts arrays cannot become an array without
  // dropping its original array alternative.
  if (Array.isArray(type) && type.includes('array')) return false

  // A required key is a constraint the key/value list cannot carry: the wire
  // list may be empty, which restores to `{}` without that key.
  const required = schema.required
  if (Array.isArray(required) && required.length > 0) return false

  const properties = schema.properties
  if (
    properties !== null &&
    typeof properties === 'object' &&
    !Array.isArray(properties) &&
    Object.keys(properties).length > 0
  ) {
    return false
  }

  // `true`/absent means "any value", which strict mode cannot describe. Such
  // schemas stay non-strict rather than silently narrowing their values.
  if (!isSchemaObject(schema.additionalProperties)) return false
  if (!hasStringRecordKey(schema)) return false
  if (RECORD_UNSUPPORTED_KEYWORDS.some((key) => key in schema)) return false

  return true
}

function pruneRecordMap(map: StrictRecordMap): StrictRecordMap | undefined {
  return Object.keys(map).length > 0 ? map : undefined
}

/**
 * Rewrite a record into the strict-safe key/value list shape. The value schema
 * is coerced recursively, so records of objects (and records of records) keep
 * their required/null widening and get their own inverse-map entries.
 */
function coerceRecordSchema(
  result: Record<string, any>,
  root: Record<string, any>,
  options: StrictSchemaOptions = {},
): CoercedStrictSchema {
  const { additionalProperties, minProperties, maxProperties, ...rest } = result
  delete rest.properties
  delete rest.required
  delete rest.propertyNames
  const valueSchema = additionalProperties as Record<string, any>
  const nestedValue = coerceStrictSchema(
    valueSchema,
    valueSchema.required || [],
    root,
    options,
  )

  const recordMap: StrictRecordMap = { record: true }
  if (nestedValue.recordMap) recordMap.values = nestedValue.recordMap

  const nullWideningMap: NullWideningMap = {}
  if (nestedValue.nullWideningMap) {
    // The list item is `{ key, value }`; widening inside the value schema is
    // reached through the item's `value` property.
    nullWideningMap.items = {
      properties: { value: nestedValue.nullWideningMap },
    }
  }

  const arrayType = Array.isArray(result.type)
    ? result.type.map((entry: string) => (entry === 'object' ? 'array' : entry))
    : 'array'

  return {
    schema: {
      ...rest,
      type: arrayType,
      ...(minProperties !== undefined ? { minItems: minProperties } : {}),
      ...(maxProperties !== undefined ? { maxItems: maxProperties } : {}),
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          value: nestedValue.schema,
        },
        required: ['key', 'value'],
        additionalProperties: false,
      },
    },
    nullWideningMap: pruneMap(nullWideningMap),
    recordMap,
    hasUntrackableAnyOfWidening: nestedValue.hasUntrackableAnyOfWidening,
  }
}

type DiscriminatorValue = string | number | boolean

/** The single non-null literal a discriminator property allows, if any. */
function literalValue(
  schema: unknown,
): { value: DiscriminatorValue } | undefined {
  if (!isSchemaObject(schema)) return undefined
  const values =
    'const' in schema
      ? [schema.const]
      : Array.isArray(schema.enum) && schema.enum.length === 1
        ? schema.enum
        : []
  const [value] = values
  return typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
    ? { value }
    : undefined
}

const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null'])

/** Whether `schema` takes no object or array, so no rewrite can be inside it. */
function isScalarSchema(schema: unknown): boolean {
  if (!isSchemaObject(schema)) return false
  if (Array.isArray(schema.anyOf)) return schema.anyOf.every(isScalarSchema)
  const literals = 'const' in schema ? [schema.const] : schema.enum
  return Array.isArray(literals)
    ? literals.every((value) => value === null || typeof value !== 'object')
    : [schema.type].flat().every((type) => SCALAR_TYPES.has(type))
}

/** The JSON Schema keywords that limit an object or an array. */
const CONTAINER_KEYWORDS = [
  'type',
  'properties',
  'patternProperties',
  'additionalProperties',
  'unevaluatedProperties',
  'propertyNames',
  'required',
  'dependencies',
  'dependentRequired',
  'dependentSchemas',
  'minProperties',
  'maxProperties',
  'items',
  'prefixItems',
  'additionalItems',
  'unevaluatedItems',
  'contains',
  'minContains',
  'maxContains',
  'minItems',
  'maxItems',
  'uniqueItems',
]

/** Whether a union node itself limits its objects or arrays. */
function hasContainerKeyword(union: Record<string, any>): boolean {
  return CONTAINER_KEYWORDS.some((keyword) => keyword in union)
}

/**
 * The property that tells the variants of a union apart: every variant is an
 * object that requires it and gives it a distinct literal. The inverse map
 * picks a variant by this value, so it never has to guess.
 */
function unionDiscriminator(variants: Array<unknown>): string | undefined {
  if (variants.length < 2) return undefined
  const objects = variants.filter(
    (variant): variant is Record<string, any> =>
      isSchemaObject(variant) &&
      variant.type === 'object' &&
      isSchemaObject(variant.properties),
  )
  const [first] = objects
  if (!first || objects.length !== variants.length) return undefined
  return Object.keys(first.properties).find((key) => {
    const values = objects.map((variant) =>
      Array.isArray(variant.required) && variant.required.includes(key)
        ? literalValue(variant.properties[key])
        : undefined,
    )
    return (
      values.every((value) => value !== undefined) &&
      new Set(values.map((value) => value?.value)).size === values.length
    )
  })
}

/**
 * A discriminated union's variants never overlap, so its `oneOf` means the
 * same as `anyOf`, which strict mode accepts. Other `oneOf`s are left as they
 * are and keep the tool non-strict. The root keeps its `oneOf`: strict mode
 * needs an object root, so a union root still falls back.
 */
function discriminatedOneOfToAnyOf(
  node: unknown,
  isRoot = true,
  isSchemaMap = false,
): any {
  if (Array.isArray(node)) {
    return node.map((item) => discriminatedOneOfToAnyOf(item, false))
  }
  if (node === null || typeof node !== 'object') return node
  const entries = Object.entries(node).map(([key, value]) => [
    key,
    !isSchemaMap && LITERAL_KEYWORDS.has(key)
      ? value
      : discriminatedOneOfToAnyOf(
          value,
          false,
          !isSchemaMap && SCHEMA_MAP_KEYWORDS.has(key),
        ),
  ])
  const schema = Object.fromEntries(entries) as Record<string, any>
  if (
    !isRoot &&
    Array.isArray(schema.oneOf) &&
    !('anyOf' in schema) &&
    unionDiscriminator(schema.oneOf) !== undefined
  ) {
    const { oneOf, ...rest } = schema
    return { ...rest, anyOf: oneOf }
  }
  return schema
}

/** Target of a `$ref` to the root or to a root definition pool entry. */
function resolveRef(ref: string, root: Record<string, any>): unknown {
  if (ref === '#') return root
  const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(ref)
  if (!match) return undefined
  const [, pool = '', pointer = ''] = match
  const name = pointer.replace(/~1/g, '/').replace(/~0/g, '~')
  return root[pool]?.[name]
}

/** Whether every active JSON Schema constraint at this node admits null. */
function acceptsNull(
  schema: unknown,
  root: Record<string, any>,
  seen: ReadonlySet<unknown> = new Set(),
): boolean {
  if (schema === true) return true
  if (!isSchemaObject(schema)) return false

  if ('const' in schema && schema.const !== null) return false
  if (Array.isArray(schema.enum) && !schema.enum.includes(null)) return false

  if (typeof schema.type === 'string' && schema.type !== 'null') return false
  if (Array.isArray(schema.type) && !schema.type.includes('null')) return false

  if (
    Array.isArray(schema.anyOf) &&
    !schema.anyOf.some((variant: unknown) => acceptsNull(variant, root, seen))
  ) {
    return false
  }

  // An unresolvable or circular `$ref` is assumed to admit null.
  if (typeof schema.$ref === 'string') {
    const target = resolveRef(schema.$ref, root)
    if (target !== undefined && !seen.has(target)) {
      return acceptsNull(target, root, new Set(seen).add(target))
    }
  }

  return true
}

function coerceStrictSchema(
  schema: Record<string, any>,
  originalRequired?: Array<string>,
  root: Record<string, any> = schema,
  options: StrictSchemaOptions = {},
): CoercedStrictSchema {
  const result = { ...schema }
  const nullWideningMap: NullWideningMap = {}
  const recordMap: StrictRecordMap = {}
  let hasUntrackableAnyOfWidening = false
  const required =
    originalRequired ??
    (Array.isArray(result['required']) ? result['required'] : [])

  if (options.records && isRecordSchema(result)) {
    return coerceRecordSchema(result, root, options)
  }

  if (hasType(result, 'object') && result.properties) {
    const properties = { ...result.properties }
    const allPropertyNames = Object.keys(properties)
    // Entries, not assignment: `map['__proto__'] = x` sets the prototype
    // and drops a property that is really named `__proto__`.
    const propertyMaps: Array<[string, NullWideningMap]> = []
    const propertyRecordMaps: Array<[string, StrictRecordMap]> = []

    for (const propName of allPropertyNames) {
      let prop = properties[propName]
      // zod 4 writes a recursive reference as `allOf: [{ $ref }]`. Strict
      // mode has no `allOf`, so use the bare `$ref`.
      if (
        isSchemaObject(prop) &&
        Array.isArray(prop.allOf) &&
        prop.allOf.length === 1 &&
        isSchemaObject(prop.allOf[0]) &&
        typeof prop.allOf[0].$ref === 'string'
      ) {
        const { allOf, ...rest } = prop
        prop = { ...rest, ...allOf[0] }
      }
      const wasOptional = !required.includes(propName)
      let childMap: NullWideningMap | undefined
      let childRecordMap: StrictRecordMap | undefined
      let widenedHere = false

      // Step 1: Recurse into nested structures
      if (isSchemaObject(prop) && isRecordSchema(prop)) {
        const nested = coerceStrictSchema(
          prop,
          prop.required || [],
          root,
          options,
        )
        prop = nested.schema
        childMap = nested.nullWideningMap
        childRecordMap = nested.recordMap
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
      } else if (
        isSchemaObject(prop) &&
        hasType(prop, 'object') &&
        prop.properties
      ) {
        const nested = coerceStrictSchema(
          prop,
          prop.required || [],
          root,
          options,
        )
        prop = nested.schema
        childMap = nested.nullWideningMap
        childRecordMap = nested.recordMap
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
      } else if (isSchemaObject(prop) && hasType(prop, 'array')) {
        const nested = coerceStrictSchema(prop, [], root, options)
        prop = nested.schema
        childMap = nested.nullWideningMap
        childRecordMap = nested.recordMap
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
      } else if (isSchemaObject(prop) && prop.anyOf) {
        const nested = coerceStrictSchema(
          prop,
          prop.required || [],
          root,
          options,
        )
        prop = nested.schema
        childMap = nested.nullWideningMap
        childRecordMap = nested.recordMap
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
      } else if (isSchemaObject(prop) && prop.oneOf) {
        throw new Error(
          'oneOf is not supported in OpenAI structured output schemas. Check the supported outputs here: https://platform.openai.com/docs/guides/structured-outputs#supported-types',
        )
      }

      // Step 2: Apply null-widening for optional properties (after recursion)
      if (wasOptional) {
        const originallyAcceptedNull = acceptsNull(prop, root)

        // `type: [..., 'null']` alone does not make null valid when an enum or
        // const still excludes it; strict decoding would be forced to emit the
        // original literal instead of the synthetic omission marker.
        if (isSchemaObject(prop) && 'const' in prop && prop.const !== null) {
          const { const: constValue, ...withoutConst } = prop
          prop = { ...withoutConst, enum: [constValue, null] }
        } else if (
          isSchemaObject(prop) &&
          Array.isArray(prop.enum) &&
          !prop.enum.includes(null)
        ) {
          prop = { ...prop, enum: [...prop.enum, null] }
        }

        if (isSchemaObject(prop) && prop.anyOf) {
          // A genuine null branch can use type, enum, or const. Only add a
          // provider omission marker when the original union rejected null.
          if (!acceptsNull(prop, root)) {
            prop = { ...prop, anyOf: [...prop.anyOf, { type: 'null' }] }
          }
        } else if (isSchemaObject(prop) && typeof prop.$ref === 'string') {
          // A required bare `$ref` back to an enclosing object can never
          // terminate, so give the omitted case an explicit null branch.
          if (!acceptsNull(prop, root)) {
            prop = { anyOf: [prop, { type: 'null' }] }
          }
        } else if (
          isSchemaObject(prop) &&
          prop.type &&
          !Array.isArray(prop.type)
        ) {
          prop = { ...prop, type: [prop.type, 'null'] }
        } else if (
          isSchemaObject(prop) &&
          Array.isArray(prop.type) &&
          !prop.type.includes('null')
        ) {
          prop = { ...prop, type: [...prop.type, 'null'] }
        }

        widenedHere = !originallyAcceptedNull && acceptsNull(prop, root)
      }

      properties[propName] = prop
      if (childMap || widenedHere) {
        propertyMaps.push([
          propName,
          {
            ...(childMap ?? {}),
            ...(widenedHere ? { widened: true } : {}),
          },
        ])
      }
      if (childRecordMap) {
        propertyRecordMaps.push([propName, childRecordMap])
      }
    }

    result.properties = properties
    result.required = allPropertyNames
    result.additionalProperties = false
    if (propertyMaps.length > 0) {
      nullWideningMap.properties = Object.fromEntries(propertyMaps)
    }
    if (propertyRecordMaps.length > 0) {
      recordMap.properties = Object.fromEntries(propertyRecordMaps)
    }
  }

  if (hasType(result, 'array') && result.items) {
    if (Array.isArray(result.items)) {
      const itemMaps: Array<NullWideningMap> = []
      const itemRecordMaps: Array<StrictRecordMap> = []
      result.items = result.items.map((item) => {
        if (!isSchemaObject(item)) {
          itemMaps.push({})
          itemRecordMaps.push({})
          return item
        }
        const nested = coerceStrictSchema(
          item,
          item.required || [],
          root,
          options,
        )
        itemMaps.push(nested.nullWideningMap ?? {})
        itemRecordMaps.push(nested.recordMap ?? {})
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
        return nested.schema
      })
      if (itemMaps.some((map) => Object.keys(map).length > 0)) {
        nullWideningMap.items = itemMaps
      }
      if (itemRecordMaps.some((map) => Object.keys(map).length > 0)) {
        recordMap.items = itemRecordMaps
      }
    } else {
      const nested = coerceStrictSchema(
        result.items,
        result.items.required || [],
        root,
        options,
      )
      result.items = nested.schema
      if (nested.nullWideningMap) {
        nullWideningMap.items = nested.nullWideningMap
      }
      if (nested.recordMap) {
        recordMap.items = nested.recordMap
      }
      hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
    }
  }

  if (result.anyOf && Array.isArray(result.anyOf)) {
    const original = result.anyOf
    const variants = original.map((variant) =>
      coerceStrictSchema(variant, variant.required || [], root, options),
    )
    result.anyOf = variants.map((variant) => variant.schema)
    // Only an object or an array can hold a rewrite. When one variant takes
    // them, as in `T | null`, its maps fit every value they can apply to.
    const isPlainUnion = !hasContainerKeyword(result)
    const containers = isPlainUnion
      ? original.filter((variant) => !isScalarSchema(variant))
      : original
    const hasOneContainer = isPlainUnion && containers.length === 1
    if (hasOneContainer) {
      const container = variants[original.indexOf(containers[0])]
      Object.assign(nullWideningMap, container?.nullWideningMap)
      Object.assign(recordMap, container?.recordMap)
    }
    const discriminator = options.discriminatedUnions
      ? unionDiscriminator(containers)
      : undefined
    hasUntrackableAnyOfWidening ||= variants.some(
      (variant) =>
        (discriminator === undefined &&
          !hasOneContainer &&
          (variant.recordMap !== undefined ||
            variant.nullWideningMap !== undefined)) ||
        variant.hasUntrackableAnyOfWidening,
    )
    if (discriminator !== undefined) {
      const byVariant = <TMap>(
        pick: (variant: CoercedStrictSchema) => TMap | undefined,
      ) =>
        variants.flatMap(
          (variant, index): Array<[DiscriminatorValue, TMap]> => {
            const map = pick(variant)
            const literal =
              map && literalValue(original[index].properties[discriminator])
            return literal ? [[literal.value, map]] : []
          },
        )
      const nullMaps = byVariant((variant) => variant.nullWideningMap)
      if (nullMaps.length > 0) {
        nullWideningMap.variants = { discriminator, maps: nullMaps }
      }
      const recordMaps = byVariant((variant) => variant.recordMap)
      if (recordMaps.length > 0) {
        recordMap.variants = { discriminator, maps: recordMaps }
      }
    }
  }

  if (result.oneOf) {
    throw new Error(
      'oneOf is not supported in OpenAI structured output schemas. Check the supported outputs here: https://platform.openai.com/docs/guides/structured-outputs#supported-types',
    )
  }

  // Definition pools (`$defs`, or `definitions` in draft-7) are reached through
  // `$ref`, so they need the same strict conversion as the inline schemas.
  // The map returned here does not follow a `$ref`. Structured output undoes
  // the widening with the map from `@tanstack/ai`, which does. Tools with a
  // `$ref` are sent with `strict: false`, so they are not widened.
  for (const defsKey of ['$defs', 'definitions']) {
    const defs = result[defsKey]
    if (!isSchemaObject(defs)) continue
    result[defsKey] = Object.fromEntries(
      Object.entries(defs).map(([name, def]) => {
        if (!isSchemaObject(def)) return [name, def]
        const nested = coerceStrictSchema(
          def,
          def.required || [],
          root,
          options,
        )
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
        return [name, nested.schema]
      }),
    )
  }

  return {
    schema: result,
    nullWideningMap: pruneMap(nullWideningMap),
    recordMap: pruneRecordMap(recordMap),
    hasUntrackableAnyOfWidening,
  }
}
