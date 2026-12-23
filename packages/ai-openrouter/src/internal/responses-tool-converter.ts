import { undoNullWidening } from '@tanstack/ai-utils'
import {
  literalValue,
  makeStructuredOutputCompatible,
  unionDiscriminator,
} from './schema-converter'
import type { JSONSchema, Tool } from '@tanstack/ai'
import type { NullWideningMap } from '@tanstack/ai-utils'

/**
 * Responses API function tool format.
 *
 * Matches OpenRouter's `ResponsesRequestToolFunction` shape exactly:
 *   { type: 'function', name: string, description?: string, parameters: object, strict?: boolean }
 */
export interface ResponsesFunctionTool {
  type: 'function'
  name: string
  description?: string | null
  parameters: Record<string, any> | null
  strict: boolean | null
}

/**
 * Converts a standard Tool to the Responses API FunctionTool format.
 *
 * Tool schemas are already converted to JSON Schema in the ai layer.
 * We apply OpenAI-compatible transformations for strict mode:
 * - All properties in required array
 * - Optional fields made nullable
 * - additionalProperties: false
 *
 * This enables strict mode for all tools automatically.
 */
export function convertFunctionToolToResponsesFormat(
  tool: Tool,
  schemaConverter: (
    schema: Record<string, any>,
    required: Array<string>,
  ) => Record<string, any> = makeStructuredOutputCompatible,
): ResponsesFunctionTool {
  const inputSchema = (tool.inputSchema ?? {
    type: 'object',
    properties: {},
    required: [],
  }) as JSONSchema

  // Shallow-copy the converter's result before mutating — a subclass-supplied
  // schemaConverter has no contract requirement to return a fresh object;
  // mutating in place could corrupt the caller's tool definition.
  const jsonSchema = {
    ...schemaConverter(inputSchema, inputSchema.required || []),
  }
  jsonSchema.additionalProperties = false

  return {
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: jsonSchema,
    strict: true,
  }
}

function allowsNull(schema: JSONSchema | undefined): boolean {
  if (!schema || typeof schema !== 'object') return false
  if (schema.type === 'null') return true
  if (Array.isArray(schema.type) && schema.type.includes('null')) return true
  if (Array.isArray(schema.enum) && schema.enum.includes(null)) return true
  return Array.isArray(schema.anyOf) && schema.anyOf.some(allowsNull)
}

/**
 * zod 4 writes a recursive reference as `allOf: [{ $ref }]`. The converter
 * emits the bare `$ref` (wrapped in `anyOf` when the field was optional).
 */
function unwrapSingleRefAllOf(schema: JSONSchema): JSONSchema {
  const allOf = schema.allOf
  if (
    !Array.isArray(allOf) ||
    allOf.length !== 1 ||
    !allOf[0] ||
    typeof allOf[0].$ref !== 'string'
  ) {
    return schema
  }
  const { allOf: _allOf, ...rest } = schema
  return { ...rest, ...allOf[0] }
}

function pointerToken(name: string): string {
  return name.replace(/~/g, '~0').replace(/\//g, '~1')
}

/**
 * Copy own keys onto `target`, including a key named `__proto__`.
 * `Object.assign` would set the prototype instead of defining that key.
 */
function assignOwnProperties(
  target: Record<string, NullWideningMap>,
  source: Record<string, NullWideningMap>,
): void {
  for (const [key, value] of Object.entries(source)) {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    })
  }
}

type DefinitionMaps = Map<string, NullWideningMap>

/**
 * One shared map per definition, plus `"#"` for the root, filled in place.
 * A widened `$ref` shares `properties` and reads `items` from the live map:
 * the target may still be filling. `undoNullWidening` walks the data.
 */
function definitionMaps(
  original: JSONSchema,
  wire: JSONSchema,
): DefinitionMaps {
  const maps: DefinitionMaps = new Map()
  maps.set('#', { properties: {} })
  const slots: Array<{
    map: NullWideningMap
    properties: Record<string, NullWideningMap>
    originalDef: JSONSchema | undefined
    wireDef: JSONSchema | undefined
  }> = []

  for (const pool of ['$defs', 'definitions'] as const) {
    const originalDefs = original[pool]
    const wireDefs = wire[pool]
    if (!originalDefs || !wireDefs) continue
    for (const name of Object.keys(wireDefs)) {
      const properties: Record<string, NullWideningMap> = {}
      const map: NullWideningMap = { properties }
      maps.set(`#/${pool}/${pointerToken(name)}`, map)
      slots.push({
        map,
        properties,
        originalDef: originalDefs[name],
        wireDef: wireDefs[name],
      })
    }
  }

  for (const slot of slots) {
    const filled = diffNullWidening(slot.originalDef, slot.wireDef, maps)
    if (!filled) continue
    if (filled.properties) {
      assignOwnProperties(slot.properties, filled.properties)
    }
    if (filled.items) slot.map.items = filled.items
    if (filled.widened) slot.map.widened = true
    if (filled.variants) slot.map.variants = filled.variants
  }
  return maps
}

/**
 * A discriminated union is widened inside each variant. Map each variant by
 * its discriminator value, so the undo picks the right one.
 */
function variantMaps(
  source: JSONSchema,
  sent: JSONSchema,
  defs: DefinitionMaps,
): NullWideningMap['variants'] {
  const originals = source.oneOf ?? source.anyOf ?? []
  const wires = (sent.anyOf ?? []).filter((variant) => variant.type !== 'null')
  const discriminator = unionDiscriminator(originals)
  if (discriminator === undefined || originals.length !== wires.length) {
    return undefined
  }
  const maps = originals.flatMap(
    (variant, index): NonNullable<NullWideningMap['variants']>['maps'] => {
      const map = diffNullWidening(variant, wires[index], defs)
      const literal = literalValue(variant.properties?.[discriminator])
      return map && literal ? [[literal.value, map]] : []
    },
  )
  return maps.length > 0 ? { discriminator, maps } : undefined
}

/**
 * Diff the original tool schema against the strict wire schema and mark every
 * position where the converter added `null`. Diffing the actual wire schema
 * keeps the map aligned with a subclass-supplied `schemaConverter`. A field
 * that already allowed `null` (`.nullable()`, `.nullish()`) is not marked, so
 * its `null` survives. `$ref` properties use the shared definition map, so
 * nulls synthesized inside `$defs` / `definitions` are stripped too.
 */
function diffNullWidening(
  original: JSONSchema | undefined,
  wire: JSONSchema | undefined,
  maps?: DefinitionMaps,
): NullWideningMap | undefined {
  if (!original || !wire || typeof original !== 'object') return undefined
  const defs = maps ?? definitionMaps(original, wire)
  const rootMap = maps ? undefined : defs.get('#')
  const source = unwrapSingleRefAllOf(original)
  const sent = unwrapSingleRefAllOf(wire)

  if (typeof source.$ref === 'string') {
    const defMap = defs.get(source.$ref)
    const widened = allowsNull(sent) && !allowsNull(source)
    if (!defMap) return widened ? { widened: true } : undefined
    if (!widened) return defMap
    const view: NullWideningMap = {
      widened: true,
      properties: defMap.properties,
    }
    // ponytail: getter, not a copy. `items` is assigned after refs are taken.
    Object.defineProperty(view, 'items', {
      enumerable: true,
      get: () => defMap.items,
    })
    return view
  }

  const map: NullWideningMap = {}
  if (allowsNull(sent) && !allowsNull(source)) map.widened = true

  if (source.properties && sent.properties) {
    // Entries, not assignment: `map['__proto__'] = x` sets the prototype and
    // drops a property that is really named `__proto__`.
    const properties: Array<[string, NullWideningMap]> = []
    for (const key of Object.keys(sent.properties)) {
      const child = diffNullWidening(
        source.properties[key],
        sent.properties[key],
        defs,
      )
      if (child) properties.push([key, child])
    }
    if (properties.length > 0) map.properties = Object.fromEntries(properties)
  }

  if (
    source.items &&
    sent.items &&
    !Array.isArray(source.items) &&
    !Array.isArray(sent.items)
  ) {
    const items = diffNullWidening(source.items, sent.items, defs)
    if (items) map.items = items
  }

  // A `.nullable()` object reaches the wire as `anyOf: [object, null]`, and
  // the converter widens inside the object variant. Descend into that one
  // variant. A union of several shapes is ambiguous, so it is left alone.
  const nonNullVariants = (schema: JSONSchema) =>
    (schema.anyOf ?? []).filter((variant) => variant.type !== 'null')
  const originalVariants = nonNullVariants(source)
  const wireVariants = nonNullVariants(sent)
  if (originalVariants.length === 1 && wireVariants.length === 1) {
    const inner = diffNullWidening(originalVariants[0], wireVariants[0], defs)
    if (inner?.properties) map.properties = inner.properties
    if (inner?.items) map.items = inner.items
    if (inner?.variants) map.variants = inner.variants
  }
  const variants = variantMaps(source, sent, defs)
  if (variants) map.variants = variants

  const built = Object.keys(map).length > 0 ? map : undefined
  if (!rootMap) return built
  const rootProperties = rootMap.properties
  if (rootProperties && built?.properties) {
    // Define, not assign: assigning `__proto__` sets the prototype.
    assignOwnProperties(rootProperties, built.properties)
  }
  if (built?.items) rootMap.items = built.items
  if (built?.widened) rootMap.widened = true
  if (
    rootMap.widened ||
    rootMap.items ||
    (rootProperties && Object.keys(rootProperties).length > 0)
  ) {
    return rootMap
  }
  return undefined
}

/**
 * Build the inverse of the strict null-widening applied to the tools of one
 * request. Strict tools reach the model with every optional field promoted to
 * required + nullable, so the model sends `null` for an omitted optional. The
 * returned function strips exactly those synthesized nulls, so the engine
 * validates the input against the original schema and `execute` sees the
 * field as absent. Pass the same converter the request used.
 */
export function createToolInputNormalizer(
  tools: Array<Tool> | undefined,
  schemaConverter?: Parameters<typeof convertFunctionToolToResponsesFormat>[1],
): (toolName: string, input: unknown) => unknown {
  const maps = new Map<string, NullWideningMap>()
  for (const tool of tools ?? []) {
    const map = diffNullWidening(
      tool.inputSchema,
      convertFunctionToolToResponsesFormat(tool, schemaConverter).parameters ??
        undefined,
    )
    if (map) maps.set(tool.name, map)
  }
  return (toolName, input) => undoNullWidening(input, maps.get(toolName))
}

/**
 * Strip the nulls the strict wire schema added where the engine's own undo
 * does not reach, such as inside discriminated-union variants.
 */
export function undoWireNullWidening(
  value: unknown,
  schema: JSONSchema,
  schemaConverter: NonNullable<
    Parameters<typeof convertFunctionToolToResponsesFormat>[1]
  >,
): unknown {
  let wire: JSONSchema
  try {
    wire = schemaConverter(schema, schema.required ?? [])
  } catch {
    // JSON mode sends no schema, so a schema the converter rejects gets here.
    return value
  }
  return undoNullWidening(value, diffNullWidening(schema, wire))
}
