import type {
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from '@standard-schema/spec'
import type { NullWideningMap } from '@tanstack/ai-utils'
import type { JSONSchema, SchemaInput } from '../../../types'

/**
 * Build a JSONSchema object from any plain key/value source. The `JSONSchema`
 * interface's `[key: string]: any` index signature makes every property
 * assignable through bracket access without a type cast — copying keys here
 * lets us narrow either `Record<string, unknown>` (returned by
 * `~standard.jsonSchema.input()`) or a `JSONSchema` (from the SchemaInput
 * pass-through arm) into the typed view used by the rest of this module.
 *
 * Accepts `object` so callers don't need a cast when narrowing from union
 * types like `SchemaInput`.
 */
function toJsonSchema(obj: object): JSONSchema {
  const result: JSONSchema = {}
  for (const [key, value] of Object.entries(obj)) {
    if (key === '$schema') continue // not needed by LLM providers
    result[key] = value
  }
  return result
}

/**
 * Whether a value can carry a `~standard` property. Most schema libraries
 * (Zod, Valibot) return plain objects, but ArkType's `type()` returns a
 * *callable function* with `~standard` attached — so `typeof` must accept
 * both `'object'` and `'function'` or ArkType schemas are missed entirely
 * (issue #276).
 */
function isPropertyCarrier(schema: unknown): schema is Record<string, unknown> {
  return (
    (typeof schema === 'object' || typeof schema === 'function') &&
    schema !== null
  )
}

/**
 * Check if a value is a Standard JSON Schema compliant schema.
 * Standard JSON Schema compliant libraries (Zod v4+, ArkType, Valibot with toStandardJsonSchema, etc.)
 * implement the '~standard' property with jsonSchema converter methods.
 */
export function isStandardJSONSchema(
  schema: unknown,
): schema is StandardJSONSchemaV1 {
  if (!isPropertyCarrier(schema) || !('~standard' in schema)) return false

  const standard = schema['~standard']
  if (
    typeof standard !== 'object' ||
    standard === null ||
    !('version' in standard) ||
    standard.version !== 1 ||
    !('jsonSchema' in standard) ||
    typeof standard.jsonSchema !== 'object' ||
    standard.jsonSchema === null ||
    !('input' in standard.jsonSchema)
  ) {
    return false
  }

  return typeof standard.jsonSchema.input === 'function'
}

/**
 * Check if a value is a Standard Schema compliant schema (for validation).
 * Standard Schema compliant libraries implement the '~standard' property with a validate function.
 */
export function isStandardSchema(schema: unknown): schema is StandardSchemaV1 {
  return (
    isPropertyCarrier(schema) &&
    '~standard' in schema &&
    typeof schema['~standard'] === 'object' &&
    schema['~standard'] !== null &&
    'version' in schema['~standard'] &&
    schema['~standard'].version === 1 &&
    'validate' in schema['~standard'] &&
    typeof schema['~standard'].validate === 'function'
  )
}

/**
 * Result of {@link makeStructuredOutputCompatible}: the strict-ready schema plus
 * a {@link NullWideningMap} recording every position where a `null` was
 * synthesized, so the response can be un-widened before validation without
 * re-deriving (or guessing) which nulls were synthetic.
 */
interface StructuredOutputConversion {
  schema: JSONSchema
  nullWidening: NullWideningMap | undefined
}

/** Drop an empty map to `undefined` so leaf/no-op subtrees don't litter it. */
function pruneMap(map: NullWideningMap): NullWideningMap | undefined {
  return Object.keys(map).length > 0 ? map : undefined
}

/** `$defs`/`definitions` entries, keyed by `$ref`: shared map + source. */
type DefinitionMaps = Record<
  string,
  { map: NullWideningMap; source: JSONSchema }
>

interface ConversionScope {
  /** Maps of the root's definitions, shared by every `$ref` to them. */
  defs: DefinitionMaps
  /** False where `undoNullWidening` can't reach every use of the schema. */
  canUndoNulls: boolean
}

/**
 * zod 4 wraps a recursive reference as `allOf: [{ $ref }]`. Strict mode has
 * no `allOf`, so a single-`$ref` `allOf` becomes the bare `$ref`.
 */
function unwrapAllOfRef(schema: JSONSchema): JSONSchema {
  const { allOf, ...rest } = schema
  if (!Array.isArray(allOf) || allOf.length !== 1 || !allOf[0]?.$ref) {
    return schema
  }
  return { ...rest, ...allOf[0] }
}

/**
 * The `$ref` of `schema`, also when `.nullable()` made it a union branch. Such
 * a union with its own `properties` or `items` is more than a reference.
 */
function referenceOf(schema: JSONSchema): string | undefined {
  if (schema.$ref) return schema.$ref
  if (schema.properties || schema.items) return undefined
  const [branch, ...others] =
    schema.anyOf?.filter(({ type }) => type !== 'null') ?? []
  return branch && others.length === 0 ? unwrapAllOfRef(branch).$ref : undefined
}

/**
 * The map of the definition behind `ref`. A definition that only points to
 * another one uses the map of its target, which zod lists after it.
 */
function mapOf(ref: string, defs: DefinitionMaps): NullWideningMap | undefined {
  const seen = new Set<string>()
  let map: NullWideningMap | undefined
  let next: string | undefined = ref
  while (next && !seen.has(next)) {
    seen.add(next)
    const definition: DefinitionMaps[string] | undefined = defs[next]
    map = definition?.map ?? map
    next = definition && referenceOf(unwrapAllOfRef(definition.source))
  }
  return map
}

/** A `$ref` that has a map in {@link DefinitionMaps}. */
const TRACKED_REF = /^#(\/(\$defs|definitions)\/[^/~%]+)?$/

/**
 * True when a `$ref` sits where the null-widening map can't follow it, such as
 * in a union of several shapes or a record.
 */
function hasUntrackedRef(node: JSONSchema): boolean {
  const schema = unwrapAllOfRef(node)
  const ref = referenceOf(schema)
  if (ref) return !TRACKED_REF.test(ref)
  const { properties, items, $defs, definitions, ...rest } = schema
  const pooled = [$defs, definitions].flatMap((pool) =>
    Object.values(pool ?? {}),
  )
  const children = [Object.values(properties ?? {}), items ?? [], pooled].flat()
  return (
    JSON.stringify(rest).includes('"$ref":') ||
    children.some((child) => child && hasUntrackedRef(child))
  )
}

/**
 * True when every keyword of `schema` that limits values lets null through.
 * An unknown or circular `$ref` counts as not nullable. `knownRefs` holds the
 * answer for each `$ref` already checked.
 */
function allowsNull(
  schema: JSONSchema | boolean,
  defs: DefinitionMaps,
  knownRefs: Map<string, boolean> = new Map(),
): boolean {
  if (typeof schema === 'boolean') return schema

  const branchAllowsNull = (branch: JSONSchema | boolean) =>
    allowsNull(branch, defs, knownRefs)
  const refAllowsNull = (ref: string) => {
    const definition = defs[ref]
    if (definition && !knownRefs.has(ref)) {
      knownRefs.set(ref, false)
      knownRefs.set(ref, branchAllowsNull(definition.source))
    }
    return knownRefs.get(ref) ?? false
  }
  return (
    (schema.type === undefined || [schema.type].flat().includes('null')) &&
    (schema.enum === undefined || schema.enum.includes(null)) &&
    (schema.const === undefined || schema.const === null) &&
    (schema.anyOf === undefined || schema.anyOf.some(branchAllowsNull)) &&
    (schema.oneOf === undefined ||
      schema.oneOf.filter(branchAllowsNull).length === 1) &&
    (schema.allOf === undefined || schema.allOf.every(branchAllowsNull)) &&
    (schema.not === undefined || !branchAllowsNull(schema.not)) &&
    (schema.if === undefined ||
      branchAllowsNull(
        (branchAllowsNull(schema.if) ? schema.then : schema.else) ?? {},
      )) &&
    (schema.$ref === undefined || refAllowsNull(schema.$ref))
  )
}

/** Adds null to each keyword of `schema` that lists what is allowed. */
function addNullToKeywords(
  schema: JSONSchema,
  defs: DefinitionMaps,
): JSONSchema {
  const { const: constValue, ...result } = schema
  if (constValue !== undefined) result.enum = [constValue]
  if (result.enum) result.enum = [...new Set([...result.enum, null])]
  if (result.type) {
    result.type = [...new Set([...[result.type].flat(), 'null'])]
  }
  if (result.anyOf && !allowsNull({ anyOf: result.anyOf }, defs)) {
    result.anyOf = [...result.anyOf, { type: 'null' }]
  }
  return result
}

/**
 * `schema` that also accepts null. When null in its own keywords is not
 * enough (`$ref`, `allOf`, `not`), the whole schema becomes one `anyOf` branch.
 */
function withNullValue(schema: JSONSchema, defs: DefinitionMaps): JSONSchema {
  const nullable = addNullToKeywords(schema, defs)
  return allowsNull(nullable, defs)
    ? nullable
    : { anyOf: [schema, { type: 'null' }] }
}

/** Whether strict mode takes `node` as it is: closed objects, no `oneOf`. */
function isStrict(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return true
  const { type, properties, required, additionalProperties, oneOf } =
    node as JSONSchema
  const isClosed =
    ![type].flat().includes('object') ||
    (additionalProperties === false &&
      Object.keys(properties ?? {}).every((key) => required?.includes(key)))
  return isClosed && oneOf === undefined && Object.values(node).every(isStrict)
}

/**
 * A union this module does not make strict. The strict adapters rebuild it per
 * variant, and add null to it when it is not in `required`. A null branch
 * added here would hide its discriminator from them.
 */
function isLeftToAdapter(schema: JSONSchema): boolean {
  return Boolean(schema.anyOf ?? schema.oneOf) && !isStrict(schema)
}

/** Whether a wider `type` is not enough to let null through. */
function needsMoreThanType(schema: JSONSchema): boolean {
  if (schema.$ref) return false
  const limits = ['const', 'anyOf', 'oneOf', 'allOf', 'not']
  return !schema.type || limits.some((keyword) => keyword in schema)
}

/**
 * `target` with its own `widened` mark. It reads `target` live, because a
 * definition's map may still be filling.
 */
function widenedMap(target: NullWideningMap | undefined): NullWideningMap {
  if (!target) return { widened: true }
  return {
    widened: true,
    get properties() {
      return target.properties
    },
    get items() {
      return target.items
    },
  }
}

/**
 * The scope at the root. A `$ref` to the root (`#`) or into it makes the root a
 * definition too, so it follows the same undo rule as `$defs`.
 */
function rootScope(schema: JSONSchema): ConversionScope {
  const isDefinition = /"\$ref":"(?!#\/(\$defs|definitions)\/)/.test(
    JSON.stringify(schema),
  )
  return { defs: {}, canUndoNulls: !isDefinition || !hasUntrackedRef(schema) }
}

function coerceArrayItems(
  items: JSONSchema | Array<JSONSchema>,
  scope: ConversionScope,
): {
  schema: JSONSchema | Array<JSONSchema>
  itemMap: NullWideningMap | Array<NullWideningMap> | undefined
} {
  if (Array.isArray(items)) {
    const nested = items.map((item) =>
      makeStructuredOutputCompatible(item, item.required || [], scope),
    )
    // The map of a definition can still be empty here: it is filled later.
    const hasItemMap = nested.some((entry) => entry.nullWidening)
    return {
      schema: nested.map((entry) => entry.schema),
      itemMap: hasItemMap
        ? nested.map((entry) => entry.nullWidening ?? {})
        : undefined,
    }
  }
  const nested = makeStructuredOutputCompatible(
    items,
    items.required || [],
    scope,
  )
  return { schema: nested.schema, itemMap: nested.nullWidening }
}

/**
 * Transform a JSON schema to be compatible with OpenAI's structured output requirements.
 * OpenAI requires:
 * - All properties must be in the `required` array (an optional union that the
 *   adapter has to rewrite stays out of it, so the adapter adds the null)
 * - Optional fields should have null added to their type union
 * - additionalProperties must be false for objects
 *
 * Alongside the transformed schema it returns a {@link NullWideningMap} marking
 * exactly the positions where `null` was added, so `undoNullWidening` can strip
 * those synthesized nulls (and only those) from the provider's response.
 *
 * @param schema - JSON schema to transform
 * @param originalRequired - Original required array (to know which fields were optional)
 * @param scope - What the whole schema shares, see {@link ConversionScope}
 * @returns Transformed schema + the null-widening map for the round trip
 */
function makeStructuredOutputCompatible(
  schema: JSONSchema,
  originalRequired: Array<string> = [],
  scope: ConversionScope = rootScope(schema),
): StructuredOutputConversion {
  const { defs, canUndoNulls } = scope
  const result: JSONSchema = { ...unwrapAllOfRef(schema) }
  const map: NullWideningMap = {}
  defs['#'] ??= { map, source: schema }

  // A `$ref` uses its definition's map object. The map can be cyclic for a
  // recursive schema; `undoNullWidening` walks the data, so it still ends.
  if (typeof result.$ref === 'string') {
    return { schema: result, nullWidening: mapOf(result.$ref, defs) }
  }

  // Convert the definition pools. Every map exists before any definition is
  // converted, so definitions can point to each other and to themselves.
  // ponytail: names that need JSON Pointer escaping (`~0`, `~1`) are not found.
  const entries = (['$defs', 'definitions'] as const).flatMap((pool) =>
    Object.entries(result[pool] ?? {}).map(([name, def]) => {
      const defMap: NullWideningMap = {}
      defs[`#/${pool}/${name}`] = { map: defMap, source: def }
      return { pool, name, def, defMap }
    }),
  )
  const defScope = {
    defs,
    canUndoNulls: entries.length === 0 || !hasUntrackedRef(result),
  }
  for (const { pool, name, def, defMap } of entries) {
    const nested = makeStructuredOutputCompatible(
      def,
      def.required || [],
      defScope,
    )
    Object.assign(defMap, nested.nullWidening)
    result[pool] = { ...result[pool], [name]: nested.schema }
  }

  // Handle object types
  if (result.type === 'object' && result.properties) {
    const properties: Record<string, JSONSchema> = { ...result.properties }
    const allPropertyNames = Object.keys(properties)
    const propertyMaps: Record<string, NullWideningMap> = {}
    const leftOptional: Array<string> = []

    // Transform each property
    for (const propName of allPropertyNames) {
      const prop = properties[propName] && unwrapAllOfRef(properties[propName])
      if (!prop) continue
      properties[propName] = prop
      const wasOptional = !originalRequired.includes(propName)
      // `null` synthesized AT this property (the field itself can come back null).
      let widenedHere = false
      // Map describing widened positions INSIDE this property.
      let childMap: NullWideningMap | undefined

      // Recursively transform nested objects/arrays
      if (prop.type === 'object' && prop.properties) {
        const nested = makeStructuredOutputCompatible(
          prop,
          prop.required || [],
          scope,
        )
        properties[propName] = wasOptional
          ? { ...nested.schema, type: ['object', 'null'] }
          : nested.schema
        widenedHere = wasOptional
        childMap = nested.nullWidening
      } else if (prop.type === 'array' && prop.items) {
        const nestedItems = coerceArrayItems(prop.items, scope)
        properties[propName] = {
          ...prop,
          items: nestedItems.schema,
          ...(wasOptional ? { type: ['array', 'null'] } : {}),
        }
        widenedHere = wasOptional
        childMap = nestedItems.itemMap
          ? { items: nestedItems.itemMap }
          : undefined
      } else {
        // Give an optional field a null value, so the model can leave it out
        // (and `next?: Node` can end). A field that already allows null
        // (`.nullish()`) keeps its real null.
        widenedHere =
          wasOptional &&
          !allowsNull(prop, defs) &&
          (canUndoNulls || !needsMoreThanType(prop))
        if (widenedHere && isLeftToAdapter(prop)) leftOptional.push(propName)
        else if (widenedHere) properties[propName] = withNullValue(prop, defs)
        const ref = referenceOf(prop)
        if (ref) childMap = mapOf(ref, defs)
      }

      if (widenedHere) {
        propertyMaps[propName] = widenedMap(childMap)
      } else if (childMap) {
        // Keep the reference: a definition's map may still be filling.
        propertyMaps[propName] = childMap
      }
    }

    result.properties = properties
    // ALL properties must be required for OpenAI structured output
    result.required = allPropertyNames.filter(
      (name) => !leftOptional.includes(name),
    )
    // additionalProperties must be false
    result.additionalProperties = false
    if (Object.keys(propertyMaps).length > 0) map.properties = propertyMaps
  }

  // Handle array item schemas. A tuple (`items: [a, b, …]`) keeps every
  // position. A homogeneous schema stays a single items map so
  // `undoNullWidening` applies it to every element.
  if (result.type === 'array' && result.items) {
    const nestedItems = coerceArrayItems(result.items, scope)
    result.items = nestedItems.schema
    if (nestedItems.itemMap) map.items = nestedItems.itemMap
  }

  const ref = referenceOf(result)
  return {
    schema: result,
    nullWidening: pruneMap(map) ?? (ref ? mapOf(ref, defs) : undefined),
  }
}

/**
 * Options for schema conversion
 */
export interface ConvertSchemaOptions {
  /**
   * When true, transforms the schema to be compatible with OpenAI's structured output requirements:
   * - All properties are added to the `required` array, except an optional
   *   union that the adapter has to rewrite per variant
   * - Optional fields get null added to their type union
   * - additionalProperties is set to false for all objects
   *
   * @default false
   */
  forStructuredOutput?: boolean
  /**
   * Which view of a Standard JSON Schema to convert. A schema with a
   * transform or a pipe has a different `output` view. Use `'output'` to
   * describe the value that parsing returns.
   *
   * @default 'input'
   */
  io?: 'input' | 'output'
}

/** Zod 4.6 emits `type: [T, 'null']` for `.nullable()`. Restore the
 *  `anyOf` form that strict converters and E2E wire assertions expect. */
function jsonSchemaNullTypeToAnyOf(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(jsonSchemaNullTypeToAnyOf)
  if (node === null || typeof node !== 'object') return node
  const mapped: Record<string, unknown> = Object.fromEntries(
    Object.entries(node as Record<string, unknown>).map(([key, value]) => [
      key,
      jsonSchemaNullTypeToAnyOf(value),
    ]),
  )
  if (
    Array.isArray(mapped.type) &&
    mapped.type.includes('null') &&
    mapped.type.length > 1 &&
    mapped.anyOf === undefined
  ) {
    const types = mapped.type.filter((entry) => entry !== 'null')
    const { type: _type, ...rest } = mapped
    return {
      ...rest,
      anyOf: [
        types.length === 1 ? { type: types[0] } : { type: types },
        { type: 'null' },
      ],
    }
  }
  return mapped
}

/**
 * Normalize any supported schema input to a typed, UN-widened `JSONSchema` —
 * the shared first half of conversion, before any structured-output widening.
 *
 * - Standard JSON Schemas are rebuilt structurally (dropping `$schema`, which
 *   LLM providers ignore) and given the explicit `type`/`properties`/`required`
 *   defaults object shapes need downstream. `io` picks the `input` (default)
 *   or `output` view.
 * - Plain `JSONSchema` inputs are rebuilt into the typed view; non-object inputs
 *   are surfaced untouched (they can't be widened).
 * - Standard Schema validators lacking a `~standard.jsonSchema` converter throw
 *   with actionable guidance, rather than shipping `{ '~standard': … }` to the
 *   provider and producing an opaque downstream error.
 */

function toTypedJsonSchema(
  schema: SchemaInput,
  io: 'input' | 'output' = 'input',
): JSONSchema | undefined {
  if (isStandardJSONSchema(schema)) {
    const jsonSchema = schema['~standard'].jsonSchema[io]({
      target: 'draft-07',
    })
    const result: JSONSchema = toJsonSchema(jsonSchema)
    if ('properties' in result && !result.type) result.type = 'object'
    if (result.type === 'object' && !('properties' in result)) {
      result.properties = {}
    }
    if (result.type === 'object' && !('required' in result)) {
      result.required = []
    }
    return jsonSchemaNullTypeToAnyOf(result) as JSONSchema
  }

  if (isStandardSchema(schema)) {
    throw new Error(
      'Schema is a Standard Schema validator but does not expose a JSON Schema ' +
        'converter on `~standard.jsonSchema`. Use Zod v4.2+, ArkType v2.1.28+, ' +
        'or wrap a Valibot schema with `toStandardJsonSchema()` from ' +
        '`@valibot/to-json-schema` before passing it as `outputSchema`.',
    )
  }

  if (typeof schema !== 'object') return schema
  return jsonSchemaNullTypeToAnyOf(toJsonSchema(schema)) as JSONSchema
}

/**
 * Converts a Standard JSON Schema compliant schema or plain JSONSchema to JSON Schema format
 * compatible with LLM providers.
 *
 * Supports any schema library that implements the Standard JSON Schema spec (v1):
 * - Zod v4+ (natively supports StandardJSONSchemaV1)
 * - ArkType (natively supports StandardJSONSchemaV1)
 * - Valibot (via `toStandardJsonSchema()` from `@valibot/to-json-schema`)
 *
 * If the input is already a plain JSONSchema object, it is returned as-is.
 *
 * @param schema - Standard JSON Schema compliant schema or plain JSONSchema object to convert
 * @param options - Conversion options
 * @returns JSON Schema object that can be sent to LLM providers
 *
 * @example
 * ```typescript
 * // Using Zod v4+ (natively supports Standard JSON Schema)
 * import * as z from 'zod';
 *
 * const zodSchema = z.object({
 *   location: z.string().describe('City name'),
 *   unit: z.enum(['celsius', 'fahrenheit']).optional()
 * });
 *
 * const jsonSchema = convertSchemaToJsonSchema(zodSchema);
 *
 * @example
 * // Using ArkType (natively supports Standard JSON Schema)
 * import { type } from 'arktype';
 *
 * const arkSchema = type({
 *   location: 'string',
 *   unit: "'celsius' | 'fahrenheit'"
 * });
 *
 * const jsonSchema = convertSchemaToJsonSchema(arkSchema);
 *
 * @example
 * // Using Valibot (via toStandardJsonSchema)
 * import * as v from 'valibot';
 * import { toStandardJsonSchema } from '@valibot/to-json-schema';
 *
 * const valibotSchema = toStandardJsonSchema(v.object({
 *   location: v.string(),
 *   unit: v.optional(v.picklist(['celsius', 'fahrenheit']))
 * }));
 *
 * const jsonSchema = convertSchemaToJsonSchema(valibotSchema);
 *
 * @example
 * // Using JSONSchema directly (passes through unchanged)
 * const rawSchema = {
 *   type: 'object',
 *   properties: { location: { type: 'string' } },
 *   required: ['location']
 * };
 * const result = convertSchemaToJsonSchema(rawSchema);
 * ```
 */
const inputJsonSchemaCache = new WeakMap<object, JSONSchema>()
const outputJsonSchemaCache = new WeakMap<object, JSONSchema>()
const inputStructuredJsonSchemaCache = new WeakMap<object, JSONSchema>()
const outputStructuredJsonSchemaCache = new WeakMap<object, JSONSchema>()
const structuredOutputResultCache = new WeakMap<
  object,
  {
    jsonSchema: JSONSchema | undefined
    nullWideningMap: NullWideningMap | undefined
  }
>()

function isWeakMapKey(value: unknown): value is object {
  return (
    (typeof value === 'object' && value !== null) || typeof value === 'function'
  )
}

export function convertSchemaToJsonSchema(
  schema: SchemaInput | undefined,
  options: ConvertSchemaOptions = {},
): JSONSchema | undefined {
  if (!schema) return undefined

  const { forStructuredOutput = false, io } = options

  // Plain-JSONSchema passthrough: with no widening requested, return the schema
  // by reference so callers comparing via `===` keep identity. Only the widening
  // path needs the rebuilt, normalized view from `toTypedJsonSchema`.
  if (
    !forStructuredOutput &&
    !isStandardJSONSchema(schema) &&
    !isStandardSchema(schema)
  ) {
    return schema
  }

  const resolvedIo = io ?? 'input'
  const cache = forStructuredOutput
    ? resolvedIo === 'output'
      ? outputStructuredJsonSchemaCache
      : inputStructuredJsonSchemaCache
    : resolvedIo === 'output'
      ? outputJsonSchemaCache
      : inputJsonSchemaCache

  if (isWeakMapKey(schema)) {
    const cached = cache.get(schema)
    if (cached !== undefined) return cached
  }

  const base = toTypedJsonSchema(schema, io)
  // Non-object inputs can't be widened; surface them untouched.
  if (!base || typeof base !== 'object') return base
  const result = forStructuredOutput
    ? makeStructuredOutputCompatible(base, base.required || []).schema
    : base

  if (isWeakMapKey(schema)) {
    cache.set(schema, result)
  }
  return result
}

/**
 * Convert a schema for structured output AND capture the {@link NullWideningMap}
 * recording every `null` the strict-mode widening synthesized. The map lets the
 * caller undo that widening on the provider's response (via `undoNullWidening`)
 * before validating against the original schema — optional fields read back as
 * absent while genuine `.nullable()` nulls survive. The map is `undefined` when
 * the schema isn't a widenable object or when no field needed widening.
 */
export function convertSchemaForStructuredOutput(
  schema: SchemaInput | undefined,
): {
  jsonSchema: JSONSchema | undefined
  nullWideningMap: NullWideningMap | undefined
} {
  if (!schema) return { jsonSchema: undefined, nullWideningMap: undefined }
  if (isWeakMapKey(schema)) {
    const cached = structuredOutputResultCache.get(schema)
    if (cached !== undefined) return cached
  }
  const base = toTypedJsonSchema(schema)
  if (!base || typeof base !== 'object') {
    return { jsonSchema: base, nullWideningMap: undefined }
  }
  const { schema: jsonSchema, nullWidening } = makeStructuredOutputCompatible(
    base,
    base.required || [],
  )
  const result = { jsonSchema, nullWideningMap: nullWidening }
  if (isWeakMapKey(schema)) {
    structuredOutputResultCache.set(schema, result)
  }
  return result
}

/**
 * Validates data against a Standard Schema compliant schema.
 *
 * @param schema - Standard Schema compliant schema
 * @param data - Data to validate
 * @returns Validation result with success status, data or issues
 */
export async function validateWithStandardSchema<T>(
  schema: unknown,
  data: unknown,
): Promise<
  | { success: true; data: T }
  | {
      success: false
      issues: Array<{ message: string; path?: Array<string> | undefined }>
    }
> {
  if (!isStandardSchema(schema)) {
    // If it's not a Standard Schema, just return the data as-is
    return { success: true, data: data as T }
  }

  const result = await schema['~standard'].validate(data)

  if (!result.issues) {
    return { success: true, data: result.value as T }
  }

  return {
    success: false,
    issues: result.issues.map((issue) => ({
      message: issue.message || 'Validation failed',
      path: issue.path?.map(String),
    })),
  }
}

/**
 * Error thrown when Standard Schema validation fails. Carries the original
 * `issues` array so consumers (middleware `onError`, callers catching from
 * `chat({ outputSchema })`) can programmatically inspect each failure.
 */
export class StandardSchemaValidationError extends Error {
  override readonly name = 'StandardSchemaValidationError'
  readonly issues: ReadonlyArray<StandardSchemaV1.Issue>

  constructor(issues: ReadonlyArray<StandardSchemaV1.Issue>) {
    super(
      `Validation failed: ${issues
        .map((i) => i.message || 'Validation failed')
        .join(', ')}`,
    )
    this.issues = issues
  }
}

/**
 * Synchronously validates data against a Standard Schema compliant schema.
 * Note: Some Standard Schema implementations may only support async validation.
 * In those cases, this function will throw.
 *
 * @param schema - Standard Schema compliant schema
 * @param data - Data to validate
 * @returns Parsed/validated data
 * @throws StandardSchemaValidationError if validation fails; Error if the
 *         schema only supports async validation.
 */
export function parseWithStandardSchema<T>(schema: unknown, data: unknown): T {
  if (!isStandardSchema(schema)) {
    // If it's not a Standard Schema, just return the data as-is
    return data as T
  }

  const result = schema['~standard'].validate(data)

  // Handle async result (Promise)
  if (result instanceof Promise) {
    throw new Error(
      'Schema validation returned a Promise. Use validateWithStandardSchema for async validation.',
    )
  }
  // Standard Schema validation returns { value } for success or { issues } for failure
  if (!result.issues) {
    return result.value as T
  }

  throw new StandardSchemaValidationError(result.issues)
}
