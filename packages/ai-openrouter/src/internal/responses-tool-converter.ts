import { undoNullWidening } from '@tanstack/ai-utils'
import {
  acceptsNull,
  isNullBranch,
  literalValues,
  makeStructuredOutputCompatible,
  nestedBranches,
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

/** The two schemas of one diff, and one shared map per `$ref` target. */
interface SchemaDiff {
  original: JSONSchema
  wire: JSONSchema
  maps: Map<string, NullWideningMap>
}

/** Whether the converter added null at this position. */
function gainedNull(
  source: JSONSchema,
  sent: JSONSchema,
  { original, wire }: SchemaDiff,
): boolean {
  return acceptsNull(sent, wire) && !acceptsNull(source, original)
}

/** Fill a shared map in place, so every link to it sees the result. */
function fillMap(target: NullWideningMap, filled: NullWideningMap): void {
  if (filled.properties) {
    target.properties ??= {}
    assignOwnProperties(target.properties, filled.properties)
  }
  if (filled.items) target.items = filled.items
  if (filled.widened) target.widened = true
  if (filled.variants) target.variants = filled.variants
}

/**
 * A map that reads what is inside `target` live: `target` may still be
 * filling. It has its own `widened` mark.
 */
function linkMap(target: NullWideningMap, widened: boolean): NullWideningMap {
  return {
    ...(widened && { widened }),
    get properties() {
      return target.properties
    },
    get items() {
      return target.items
    },
    get variants() {
      return target.variants
    },
  }
}

/**
 * Start a diff: one empty map per definition, plus `"#"` for the root, then
 * fill each definition. `undoNullWidening` walks the data, so cycles are fine.
 */
function startDiff(original: JSONSchema, wire: JSONSchema): SchemaDiff {
  const diff: SchemaDiff = { original, wire, maps: new Map([['#', {}]]) }
  const slots = (['$defs', 'definitions'] as const).flatMap((pool) => {
    const originalDefs = original[pool]
    const wireDefs = wire[pool]
    if (!originalDefs || !wireDefs) return []
    return Object.keys(wireDefs).map((name) => {
      const map: NullWideningMap = {}
      diff.maps.set(`#/${pool}/${pointerToken(name)}`, map)
      return { map, originalDef: originalDefs[name], wireDef: wireDefs[name] }
    })
  })
  for (const { map, originalDef, wireDef } of slots) {
    const filled = diffNullWidening(originalDef, wireDef, diff)
    if (filled) fillMap(map, filled)
  }
  return diff
}

function nonNullBranches(
  branches: Array<JSONSchema> | undefined,
): Array<JSONSchema> {
  return (branches ?? []).filter((branch) => !isNullBranch(branch))
}

/**
 * A discriminated union is widened inside each variant. Map each variant by
 * its discriminator value, so the undo picks the right one.
 */
function variantMaps(
  source: JSONSchema,
  sent: JSONSchema,
  diff: SchemaDiff,
): NullWideningMap['variants'] {
  const originals = nonNullBranches(source.oneOf ?? source.anyOf)
  const wires = nonNullBranches(sent.anyOf)
  const discriminator = unionDiscriminator(originals)
  if (discriminator === undefined || originals.length !== wires.length) {
    return undefined
  }
  const maps = originals.flatMap(
    (variant, index): NonNullable<NullWideningMap['variants']>['maps'] => {
      const map = diffNullWidening(variant, wires[index], diff)
      const literals = literalValues(variant.properties?.[discriminator])
      return map ? literals.map((literal) => [literal, map]) : []
    },
  )
  return maps.length > 0 ? { discriminator, maps } : undefined
}

/**
 * Diff the original schema against the strict wire schema and mark every
 * position where the converter added `null`. Diffing the actual wire schema
 * keeps the map aligned with a subclass-supplied `schemaConverter`. A field
 * that already allowed `null` (`.nullable()`, `.nullish()`) is not marked, so
 * its `null` survives.
 */
function nullWideningMap(
  original: JSONSchema | undefined,
  wire: JSONSchema | undefined,
): NullWideningMap | undefined {
  if (!original || !wire || typeof original !== 'object') return undefined
  const diff = startDiff(original, wire)
  const root = diff.maps.get('#')
  const filled = diffNullWidening(original, wire, diff)
  if (root && filled) fillMap(root, filled)
  return filled && root
}

/** The maps of an object's properties. */
function propertyMaps(
  source: JSONSchema,
  sent: JSONSchema,
  diff: SchemaDiff,
): NullWideningMap['properties'] {
  // Entries, not assignment: `map['__proto__'] = x` sets the prototype and
  // drops a property that is really named `__proto__`.
  const entries = Object.entries(sent.properties ?? {}).flatMap(
    ([key, property]): Array<[string, NullWideningMap]> => {
      const map = diffNullWidening(source.properties?.[key], property, diff)
      return map ? [[key, map]] : []
    },
  )
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** The map that a list applies to every element. */
function itemMap(
  source: JSONSchema,
  sent: JSONSchema,
  diff: SchemaDiff,
): NullWideningMap | undefined {
  if (Array.isArray(source.items) || Array.isArray(sent.items)) return undefined
  return diffNullWidening(source.items, sent.items, diff)
}

/**
 * The map of the only union branch that can hold fields, such as the object of
 * a `.nullable()` object. Several of them need a discriminator.
 */
function onlyBranchMap(
  source: JSONSchema,
  sent: JSONSchema,
  diff: SchemaDiff,
): NullWideningMap | undefined {
  const sourceBranches = nestedBranches(source.anyOf)
  const sentBranches = nestedBranches(sent.anyOf)
  return sourceBranches.length === 1 && sentBranches.length === 1
    ? diffNullWidening(sourceBranches[0], sentBranches[0], diff)
    : undefined
}

/**
 * One node of the diff. `$ref`s use the shared definition map, so nulls
 * synthesized inside `$defs` / `definitions` are stripped too.
 */
function diffNullWidening(
  original: JSONSchema | undefined,
  wire: JSONSchema | undefined,
  diff: SchemaDiff,
): NullWideningMap | undefined {
  if (!original || !wire || typeof original !== 'object') return undefined
  const source = unwrapSingleRefAllOf(original)
  const sent = unwrapSingleRefAllOf(wire)
  const widened = gainedNull(source, sent, diff)

  const target = source.$ref
    ? diff.maps.get(source.$ref)
    : onlyBranchMap(source, sent, diff)
  if (target) return linkMap(target, widened)

  const map: NullWideningMap = {}
  if (widened) map.widened = true
  const properties = propertyMaps(source, sent, diff)
  if (properties) map.properties = properties
  const items = itemMap(source, sent, diff)
  if (items) map.items = items
  const variants = variantMaps(source, sent, diff)
  if (variants) map.variants = variants
  return Object.keys(map).length > 0 ? map : undefined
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
    const map = nullWideningMap(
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
  return undoNullWidening(value, nullWideningMap(schema, wire))
}
