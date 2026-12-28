import type { JSONSchema } from '@tanstack/ai'

const ONE_OF_ERROR =
  'oneOf is not supported in OpenAI structured output schemas. Check the supported outputs here: https://platform.openai.com/docs/guides/structured-outputs#supported-types'

function isSchemaObject(schema: unknown): schema is Record<string, any> {
  return typeof schema === 'object' && schema !== null && !Array.isArray(schema)
}

/** True when a JSON Schema `type` is, or includes, `name` (a nullable object). */
function hasType(schema: JSONSchema, name: string): boolean {
  const type = schema.type
  return type === name || (Array.isArray(type) && type.includes(name))
}

type DiscriminatorValue = string | number | boolean

/** The literals a property allows. Empty when it also allows other values. */
export function literalValues(schema: unknown): Array<DiscriminatorValue> {
  if (!isSchemaObject(schema)) return []
  const values: Array<unknown> =
    'const' in schema ? [schema.const] : (schema.enum ?? [])
  const literals = values.filter(
    (value): value is DiscriminatorValue =>
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean',
  )
  return literals.length === values.length ? literals : []
}

/** Whether `schema` is a union's plain `{ type: 'null' }` branch. */
export function isNullBranch(schema: unknown): boolean {
  return isSchemaObject(schema) && schema.type === 'null'
}

/** Whether a union branch can hold fields: an object, a list or such a literal. */
function canHoldFields(branch: JSONSchema): boolean {
  const literals = 'const' in branch ? [branch.const] : branch.enum
  if (Array.isArray(literals)) {
    return literals.some((value) => value !== null && typeof value === 'object')
  }
  return !branch.type || hasType(branch, 'object') || hasType(branch, 'array')
}

/** The union branches that can hold fields: all but the plain scalars. */
export function nestedBranches(
  branches: Array<JSONSchema> | undefined,
): Array<JSONSchema> {
  return (branches ?? []).filter(
    (branch) => isSchemaObject(branch) && canHoldFields(branch),
  )
}

/**
 * The property that tells the variants of a union apart: every variant is an
 * object that requires it and gives it literals no other variant has. A null
 * branch (an optional or nullable union) needs no tag.
 */
export function unionDiscriminator(
  branches: Array<unknown>,
): string | undefined {
  const variants = branches.filter((branch) => !isNullBranch(branch))
  if (variants.length < 2) return undefined
  const objects = variants.filter(
    (variant): variant is JSONSchema & { properties: object } =>
      isSchemaObject(variant) &&
      variant.type === 'object' &&
      isSchemaObject(variant.properties),
  )
  const [first] = objects
  if (!first || objects.length !== variants.length) return undefined
  return Object.keys(first.properties).find((key) => {
    const values = objects.map((variant) =>
      Array.isArray(variant.required) && variant.required.includes(key)
        ? literalValues(variant.properties[key])
        : [],
    )
    return (
      values.every((literals) => literals.length > 0) &&
      new Set(values.flat()).size === values.flat().length
    )
  })
}

/**
 * A discriminated union's variants never overlap, so its `oneOf` means the
 * same as `anyOf`, which strict mode accepts. Other `oneOf`s are kept.
 */
function discriminatedOneOfToAnyOf(schema: JSONSchema): JSONSchema {
  if (
    !Array.isArray(schema.oneOf) ||
    'anyOf' in schema ||
    schema.oneOf.filter(isNullBranch).length > 1 ||
    unionDiscriminator(schema.oneOf) === undefined
  ) {
    return schema
  }
  const { oneOf, ...rest } = schema
  return { ...rest, anyOf: oneOf }
}

/** Target of a `$ref` to the root or to a root definition pool entry. */
function resolveRef(ref: string, root: Record<string, any>): unknown {
  if (ref === '#') return root
  const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(ref)
  if (!match) return undefined
  const pool = match[1] ?? ''
  const name = (match[2] ?? '').replace(/~1/g, '/').replace(/~0/g, '~')
  const defs = root[pool]
  if (!isSchemaObject(defs)) return undefined
  return defs[name]
}

/** Whether every active JSON Schema constraint at this node admits null. */
export function acceptsNull(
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
  if (
    Array.isArray(schema.oneOf) &&
    schema.oneOf.filter((variant: unknown) => acceptsNull(variant, root, seen))
      .length !== 1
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

/**
 * zod 4 writes a recursive reference as `allOf: [{ $ref }]`. Strict mode has
 * no `allOf`, so use the bare `$ref`.
 */
function unwrapSingleRefAllOf(
  schema: Record<string, any>,
): Record<string, any> {
  if (
    !Array.isArray(schema.allOf) ||
    schema.allOf.length !== 1 ||
    !isSchemaObject(schema.allOf[0]) ||
    typeof schema.allOf[0].$ref !== 'string'
  ) {
    return schema
  }
  const { allOf, ...rest } = schema
  return { ...rest, ...allOf[0] }
}

/** Adds null to each keyword of `schema` that lists what is allowed. */
function addNullToKeywords(schema: JSONSchema, root: JSONSchema): JSONSchema {
  const { const: constValue, ...result } = schema
  if (constValue !== undefined) result.enum = [constValue]
  if (Array.isArray(result.enum)) {
    result.enum = [...new Set([...result.enum, null])]
  }
  if (result.type) {
    result.type = [...new Set([...[result.type].flat(), 'null'])]
  }
  if (result.anyOf && !acceptsNull({ anyOf: result.anyOf }, root)) {
    result.anyOf = [...result.anyOf, { type: 'null' }]
  }
  return result
}

/**
 * `schema` that also accepts null, so the model can leave the field out. A
 * `$ref` has no keyword to add null to, so it becomes one `anyOf` branch. That
 * also lets a recursive schema end.
 */
function withNullValue(schema: JSONSchema, root: JSONSchema): JSONSchema {
  const nullable = addNullToKeywords(schema, root)
  return acceptsNull(nullable, root)
    ? nullable
    : { anyOf: [schema, { type: 'null' }] }
}

/** Keywords whose value maps names to schemas. */
const SCHEMA_MAPS = ['properties', '$defs', 'definitions']

/** Whether the null-widening map goes into the schemas under a keyword. */
function mapFollows(keyword: string, value: unknown): boolean {
  if (SCHEMA_MAPS.includes(keyword)) return true
  if (!Array.isArray(value)) return keyword === 'items'
  if (keyword === 'anyOf' && nestedBranches(value).length <= 1) return true
  return (
    (keyword === 'anyOf' || keyword === 'oneOf') &&
    unionDiscriminator(value) !== undefined
  )
}

/**
 * The schemas used at least once where the null-widening map can't follow a
 * value, such as in a tuple. A definition is converted once for all its uses.
 */
function schemasWithoutUndo(root: JSONSchema): ReadonlySet<unknown> {
  const found = new Set<unknown>()
  function visit(schema: unknown, followed: boolean): void {
    if (!isSchemaObject(schema) || found.has(schema)) return
    if (!followed) found.add(schema)
    const { $ref, ...keywords } = unwrapSingleRefAllOf(schema)
    const target = $ref && resolveRef($ref, root)
    // An unknown `$ref` can point anywhere, so then nothing is safe.
    if ($ref && !target) visit(root, false)
    if (!followed) visit(target, false)
    for (const [keyword, value] of Object.entries(keywords)) {
      const isList = Array.isArray(value) || SCHEMA_MAPS.includes(keyword)
      for (const child of isList ? Object.values(value ?? {}) : [value]) {
        visit(child, followed && mapFollows(keyword, value))
      }
    }
  }
  visit(root, true)
  return found
}

/** What holds for a schema because of where it sits in the root schema. */
interface SchemaPosition {
  root: JSONSchema
  /** The schemas in which an added null could not be removed again. */
  withoutUndo: ReadonlySet<unknown>
  /** False inside a nullable list or object, which keeps such a `oneOf`. */
  rejectsOneOf: boolean
}

function coerceItems(items: unknown, position: SchemaPosition): unknown {
  if (Array.isArray(items)) {
    return items.map((item) =>
      isSchemaObject(item)
        ? coerceStrictSchema(item, item.required || [], position)
        : item,
    )
  }
  if (!isSchemaObject(items)) return items
  return coerceStrictSchema(items, items.required || [], position)
}

function coerceStrictSchema(
  schema: Record<string, any>,
  originalRequired: Array<string> | undefined,
  position: SchemaPosition,
): Record<string, any> {
  const { root, withoutUndo } = position
  // The root keeps its `oneOf`: strict mode needs an object root.
  const unwrapped = unwrapSingleRefAllOf(schema)
  const result = {
    ...(schema === root ? unwrapped : discriminatedOneOfToAnyOf(unwrapped)),
  }
  const required =
    originalRequired ??
    (Array.isArray(result['required']) ? result['required'] : [])
  const childPosition = {
    ...position,
    rejectsOneOf: position.rejectsOneOf && !hasType(result, 'null'),
  }

  if (hasType(result, 'object') && result.properties) {
    const properties = { ...result.properties }
    const allPropertyNames = Object.keys(properties)

    for (const propName of allPropertyNames) {
      const prop = properties[propName]
      if (!isSchemaObject(prop)) continue
      const strictProp = coerceStrictSchema(
        prop,
        prop.required || [],
        childPosition,
      )
      const wasOptional = !required.includes(propName)
      const canAddNull = !strictProp.enum || !withoutUndo.has(schema)
      // A field that already accepts null keeps its real null.
      properties[propName] =
        wasOptional && canAddNull && !acceptsNull(strictProp, root)
          ? withNullValue(strictProp, root)
          : strictProp
    }

    result.properties = properties
    result.required = allPropertyNames
    result.additionalProperties = false
  }

  if (hasType(result, 'array') && result.items) {
    result.items = coerceItems(result.items, childPosition)
  }

  if (Array.isArray(result.anyOf)) {
    result.anyOf = result.anyOf.map((branch) =>
      coerceStrictSchema(branch, branch.required || [], position),
    )
  }

  if (result.oneOf && position.rejectsOneOf) {
    throw new Error(ONE_OF_ERROR)
  }

  // Definition pools are reached through `$ref`, so they need the same strict
  // conversion as the inline schemas. The input pool is not mutated.
  for (const defsKey of ['$defs', 'definitions']) {
    const defs = result[defsKey]
    if (!isSchemaObject(defs)) continue
    result[defsKey] = Object.fromEntries(
      Object.entries(defs).map(([name, def]) => {
        if (!isSchemaObject(def)) return [name, def]
        return [name, coerceStrictSchema(def, def.required || [], position)]
      }),
    )
  }

  return result
}

/**
 * Transform a JSON schema to be compatible with OpenAI-style structured output requirements.
 * The base requirements (which OpenRouter inherits because it routes to upstream OpenAI-compatible
 * structured-output backends) are:
 * - All properties must be in the `required` array
 * - Optional fields should have null added to their type union
 * - additionalProperties must be false for objects
 * - Object schemas in `$defs` / `definitions` get the same conversion. An optional
 *   `$ref` gains a null alternative so a recursive schema can end.
 *
 * @param schema - JSON schema to transform
 * @param originalRequired - Original required array (to know which fields were optional)
 * @returns Transformed schema compatible with strict structured output
 */
export function makeStructuredOutputCompatible(
  schema: Record<string, any>,
  originalRequired?: Array<string>,
): Record<string, any> {
  return coerceStrictSchema(schema, originalRequired, {
    root: schema,
    withoutUndo: schemasWithoutUndo(schema),
    rejectsOneOf: true,
  })
}
