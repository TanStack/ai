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

/**
 * Recursively drop JSON-Schema `format` keywords whose value isn't in OpenAI's
 * strict-mode allowlist. Pure — returns a fresh tree and never mutates `node`,
 * so the caller's original tool definition is left intact.
 *
 * A property *named* `format` always has a schema (object/boolean) value, never
 * a bare string, so it is preserved and recursed into; only the `format`
 * *keyword* (whose value is a string) is subject to removal.
 */
export function stripUnsupportedFormats(node: any): any {
  if (Array.isArray(node)) return node.map(stripUnsupportedFormats)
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
      .map(([key, value]) => [key, stripUnsupportedFormats(value)]),
  )
}

/**
 * Transform a JSON schema to be compatible with OpenAI's structured output requirements.
 * OpenAI requires:
 * - All properties must be in the `required` array
 * - Optional fields should have null added to their type union
 * - additionalProperties must be false for objects
 * - String `format` keywords must be from a fixed allowlist (others are stripped)
 *
 * @param schema - JSON schema to transform
 * @param originalRequired - Original required array (to know which fields were optional)
 * @returns Transformed schema compatible with OpenAI structured output
 */
export function makeStructuredOutputCompatible(
  schema: Record<string, any>,
  originalRequired?: Array<string>,
): Record<string, any> {
  return makeStructuredOutputCompatibleWithMap(schema, originalRequired).schema
}

export interface StructuredOutputCompatibility {
  schema: Record<string, any>
  nullWideningMap: NullWideningMap | undefined
}

interface CoercedStrictSchema extends StructuredOutputCompatibility {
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
): StructuredOutputCompatibility {
  const { schema: strictSchema, nullWideningMap } = coerceStrictSchema(
    schema,
    originalRequired,
  )
  return {
    schema: stripUnsupportedFormats(strictSchema),
    nullWideningMap,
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
 * - `$ref` / `$defs` / `definitions` — references and definition pools whose
 *   object subschemas escape the `additionalProperties: false` normalization
 *   strict mode requires
 */
const STRICT_UNSUPPORTED_KEYWORDS: ReadonlyArray<string> = [
  'oneOf',
  'allOf',
  'not',
  'prefixItems',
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
 * 4. An `anyOf` variant itself needs null widening. The inverse map is
 *    intentionally schema-blind, so it cannot select a variant without risking
 *    removal of a genuine nullable value accepted by another variant.
 *
 * Conservative by design: for (1) keywords are matched as object keys, so a
 * property literally named e.g. `oneOf` also trips it. That only costs that one
 * tool its strict mode, which is strictly safer than a false "compatible"
 * verdict that 400s the whole request.
 */
export function isStrictModeCompatible(schema: unknown): boolean {
  return strictModeFallbackReason(schema) === undefined
}

/**
 * Why `schema` must be sent with `strict: false`, or `undefined` when it can be
 * strict. Runs the same checks as `isStrictModeCompatible`, in the same order.
 */
export function strictModeFallbackReason(schema: unknown): string | undefined {
  const keyword = findStrictUnsupportedKeyword(schema)
  if (keyword !== undefined) {
    return `schema uses ${keyword}, which strict mode does not support`
  }
  if (containsTypelessSchema(schema)) {
    return 'schema has a node with no type (for example z.any() or z.unknown())'
  }
  if (containsOpenObject(schema)) {
    return 'schema has an open object (for example z.record())'
  }
  if (containsUntrackableAnyOfWidening(schema)) {
    return 'schema has an optional field inside an anyOf variant'
  }
  return undefined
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
    const reason = strictModeFallbackReason(tool.inputSchema)
    if (reason === undefined) continue
    warnedStrictFallback.add(tool)
    logger.warn(`tool "${tool.name}" sent with strict: false: ${reason}`, {
      tool: tool.name,
    })
  }
}

/**
 * Reports strict conversions whose synthesized nulls cannot be represented by
 * the schema-blind inverse map. Optional `anyOf` wrappers remain supported:
 * only widening introduced inside one of their variants triggers fallback.
 */
function containsUntrackableAnyOfWidening(schema: unknown): boolean {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    return false
  }
  return coerceStrictSchema(schema as Record<string, any>)
    .hasUntrackableAnyOfWidening
}

/**
 * Reports object schemas that cannot be closed without changing their input
 * semantics. Objects with `properties` and no explicit
 * `additionalProperties` are safe because `coerceStrictSchema` closes them.
 */
function containsOpenObject(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some(containsOpenObject)
  }
  if (node === null || typeof node !== 'object') return false

  const schema = node as Record<string, unknown>
  const type = schema['type']
  const isObjectSchema =
    type === 'object' || (Array.isArray(type) && type.includes('object'))

  if (isObjectSchema) {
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

  return Object.values(schema).some(containsOpenObject)
}

function findStrictUnsupportedKeyword(node: unknown): string | undefined {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findStrictUnsupportedKeyword(item)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (node === null || typeof node !== 'object') return undefined
  for (const [key, value] of Object.entries(node)) {
    if (STRICT_UNSUPPORTED_KEYWORDS.includes(key)) return key
    const found = findStrictUnsupportedKeyword(value)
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
): CoercedStrictSchema {
  const result = { ...schema }
  const nullWideningMap: NullWideningMap = {}
  let hasUntrackableAnyOfWidening = false
  const required =
    originalRequired ??
    (Array.isArray(result['required']) ? result['required'] : [])

  if (result.type === 'object' && result.properties) {
    const properties = { ...result.properties }
    const allPropertyNames = Object.keys(properties)
    // Entries, not assignment: `map['__proto__'] = x` sets the prototype
    // and drops a property that is really named `__proto__`.
    const propertyMaps: Array<[string, NullWideningMap]> = []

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
      let widenedHere = false

      // Step 1: Recurse into nested structures
      if (isSchemaObject(prop) && prop.type === 'object' && prop.properties) {
        const nested = coerceStrictSchema(prop, prop.required || [], root)
        prop = nested.schema
        childMap = nested.nullWideningMap
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
      } else if (isSchemaObject(prop) && prop.type === 'array') {
        const nested = coerceStrictSchema(prop, [], root)
        prop = nested.schema
        childMap = nested.nullWideningMap
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
      } else if (isSchemaObject(prop) && prop.anyOf) {
        const nested = coerceStrictSchema(prop, prop.required || [], root)
        prop = nested.schema
        childMap = nested.nullWideningMap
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
    }

    result.properties = properties
    result.required = allPropertyNames
    result.additionalProperties = false
    if (propertyMaps.length > 0) {
      nullWideningMap.properties = Object.fromEntries(propertyMaps)
    }
  }

  if (result.type === 'array' && result.items) {
    if (Array.isArray(result.items)) {
      const itemMaps: Array<NullWideningMap> = []
      result.items = result.items.map((item) => {
        if (!isSchemaObject(item)) {
          itemMaps.push({})
          return item
        }
        const nested = coerceStrictSchema(item, item.required || [], root)
        itemMaps.push(nested.nullWideningMap ?? {})
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
        return nested.schema
      })
      if (itemMaps.some((map) => Object.keys(map).length > 0)) {
        nullWideningMap.items = itemMaps
      }
    } else {
      const nested = coerceStrictSchema(
        result.items,
        result.items.required || [],
        root,
      )
      result.items = nested.schema
      if (nested.nullWideningMap) {
        nullWideningMap.items = nested.nullWideningMap
      }
      hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
    }
  }

  if (result.anyOf && Array.isArray(result.anyOf)) {
    const variants = result.anyOf.map((variant) =>
      coerceStrictSchema(variant, variant.required || [], root),
    )
    result.anyOf = variants.map((variant) => variant.schema)
    hasUntrackableAnyOfWidening ||= variants.some(
      (variant) =>
        variant.nullWideningMap !== undefined ||
        variant.hasUntrackableAnyOfWidening,
    )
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
        const nested = coerceStrictSchema(def, def.required || [], root)
        hasUntrackableAnyOfWidening ||= nested.hasUntrackableAnyOfWidening
        return [name, nested.schema]
      }),
    )
  }

  return {
    schema: result,
    nullWideningMap: pruneMap(nullWideningMap),
    hasUntrackableAnyOfWidening,
  }
}
