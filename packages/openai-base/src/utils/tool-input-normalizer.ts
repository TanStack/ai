import { convertSchemaToJsonSchema } from '@tanstack/ai'
import { undoNullWidening } from '@tanstack/ai-utils'
import {
  TOOL_SCHEMA_OPTIONS,
  isStrictModeCompatible,
  makeStructuredOutputCompatibleWithMap,
} from './schema-converter'
import type { JSONSchema, Tool } from '@tanstack/ai'
import type { NullWideningMap } from '@tanstack/ai-utils'
import type {
  StrictRecordMap,
  StrictSchemaOptions,
  StructuredOutputCompatibility,
} from './schema-converter'

type ToolInputNormalizer = (toolName: string, input: unknown) => unknown

type SchemaConverterWithMap = (
  schema: Record<string, any>,
  originalRequired?: Array<string>,
  options?: StrictSchemaOptions,
) => StructuredOutputCompatibility

type ToolConversionMap = Pick<
  StructuredOutputCompatibility,
  'nullWideningMap' | 'recordMap'
>

/**
 * The null-widening map for a record's value schema. `coerceRecordSchema`
 * stores it under the list item's `value` property. A record always has
 * homogeneous items, so a tuple-shaped map is not valid here.
 */
function recordValueNullMap(
  map: NullWideningMap | undefined,
): NullWideningMap | undefined {
  const items = map?.items
  if (!items || Array.isArray(items)) return undefined
  return items.properties?.value
}

/**
 * Turn the strict wire's `[{ key, value }]` back into the original object.
 * When the converter's null-widening map is supplied, synthesized nulls inside
 * record values are removed first; nulls outside the record stay untouched so
 * the engine's own undo pass keeps behaving exactly as before.
 */
export function restoreRecords(
  value: unknown,
  map: StrictRecordMap | undefined,
  nullWideningMap?: NullWideningMap,
): unknown {
  if (!map) return value

  let next = value
  if (map.record && Array.isArray(next)) {
    const entries: Array<[string, unknown]> = []
    const valueNullMap = recordValueNullMap(nullWideningMap)
    for (const entry of next) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        // Not the key/value shape strict mode asks for. Leave the value alone
        // so schema validation reports the real problem.
        return value
      }
      const { key, value: entryValue } = entry as Record<string, unknown>
      if (typeof key !== 'string') return value
      const unwidened = valueNullMap
        ? undoNullWidening(entryValue, valueNullMap)
        : entryValue
      entries.push([key, restoreRecords(unwidened, map.values, valueNullMap)])
    }
    // `Object.fromEntries` keeps an own key named `__proto__`.
    const record = Object.fromEntries(entries)
    // A repeated key would drop a value. Leave the list so validation fails.
    if (Object.keys(record).length !== entries.length) return value
    next = record
  }

  if (Array.isArray(next)) {
    const items = map.items
    if (!items) return next
    const nullItems = nullWideningMap?.items
    return Array.isArray(items)
      ? next.map((item, index) =>
          restoreRecords(
            item,
            items[index],
            Array.isArray(nullItems) ? nullItems[index] : nullItems,
          ),
        )
      : next.map((item) =>
          restoreRecords(
            item,
            items,
            Array.isArray(nullItems) ? undefined : nullItems,
          ),
        )
  }

  if (next !== null && typeof next === 'object' && map.properties) {
    return Object.fromEntries(
      Object.entries(next as Record<string, unknown>).map(([key, child]) => [
        key,
        restoreRecords(
          child,
          map.properties?.[key],
          nullWideningMap?.properties?.[key],
        ),
      ]),
    )
  }

  return next
}

/**
 * Build the inverse transform for the strict tool schemas sent in one request.
 * Pass the same converter the request used so subclass schema tweaks stay
 * aligned with undo. Non-strict tools are excluded because they were not
 * rewritten on the wire.
 */
export function createToolInputNormalizer(
  tools: ReadonlyArray<Pick<Tool, 'name' | 'inputSchema'>> | undefined,
  convertSchema: SchemaConverterWithMap = makeStructuredOutputCompatibleWithMap,
): ToolInputNormalizer {
  const maps = new Map<string, ToolConversionMap>()
  const seenNames = new Set<string>()
  const ambiguousNames = new Set<string>()

  for (const tool of tools ?? []) {
    if (ambiguousNames.has(tool.name)) continue
    if (seenNames.has(tool.name)) {
      maps.delete(tool.name)
      ambiguousNames.add(tool.name)
      continue
    }
    seenNames.add(tool.name)

    // Resume hands the tool's original schema. The request path already
    // converted that to JSON Schema before strict widening.
    const inputSchema = (convertSchemaToJsonSchema(tool.inputSchema) ?? {
      type: 'object',
      properties: {},
      required: [],
    }) as JSONSchema
    if (!isStrictModeCompatible(inputSchema, TOOL_SCHEMA_OPTIONS)) continue

    const { nullWideningMap, recordMap } = convertSchema(
      inputSchema,
      inputSchema.required || [],
      TOOL_SCHEMA_OPTIONS,
    )
    if (nullWideningMap || recordMap) {
      maps.set(tool.name, { nullWideningMap, recordMap })
    }
  }

  return (toolName, input) => {
    const map = maps.get(toolName)
    if (!map) return input
    // Undo nulls while the record is still a list, then collapse the list.
    return restoreRecords(
      undoNullWidening(input, map.nullWideningMap),
      map.recordMap,
    )
  }
}
