import { makeStructuredOutputCompatibleWithMap } from '@tanstack/openai-base'
import type {
  StrictSchemaOptions,
  StructuredOutputCompatibility,
} from '@tanstack/openai-base'

/**
 * Recursively removes `required: []` from a schema object.
 * Groq rejects `required` when it is an empty array, even though
 * OpenAI-compatible schemas allow it.
 */
function removeEmptyRequired(schema: Record<string, any>): Record<string, any> {
  const result = { ...schema }

  if (Array.isArray(result.required) && result.required.length === 0) {
    delete result.required
  }

  if (result.properties && typeof result.properties === 'object') {
    const properties: Record<string, any> = {}
    for (const [key, value] of Object.entries(
      result.properties as Record<string, any>,
    )) {
      properties[key] =
        typeof value === 'object' && value !== null && !Array.isArray(value)
          ? removeEmptyRequired(value)
          : value
    }
    result.properties = properties
  }

  if (
    result.items &&
    typeof result.items === 'object' &&
    !Array.isArray(result.items)
  ) {
    result.items = removeEmptyRequired(result.items)
  }

  // Recurse into combinator arrays (anyOf, oneOf, allOf)
  for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(result[keyword])) {
      result[keyword] = result[keyword].map((entry: Record<string, any>) =>
        removeEmptyRequired(entry),
      )
    }
  }

  // Recurse into additionalProperties if it's a schema object
  if (
    result.additionalProperties &&
    typeof result.additionalProperties === 'object' &&
    !Array.isArray(result.additionalProperties)
  ) {
    result.additionalProperties = removeEmptyRequired(
      result.additionalProperties,
    )
  }

  return result
}

/**
 * Recursively normalise object schemas so any `{ type: 'object' }` node
 * without `properties` gets an empty `properties: {}` object. The
 * ai-openai-base transformer only descends into objects that already have
 * `properties` set, so a Zod `z.object({})` nested inside `properties`,
 * `items`, `additionalProperties`, or a combinator branch would otherwise
 * skip the strict-mode rewrite and fail Groq validation.
 */
function normalizeObjectSchemas(
  schema: Record<string, any>,
): Record<string, any> {
  const result: Record<string, any> =
    schema.type === 'object' && !schema.properties
      ? { ...schema, properties: {} }
      : { ...schema }

  if (result.properties && typeof result.properties === 'object') {
    result.properties = Object.fromEntries(
      Object.entries(result.properties as Record<string, any>).map(
        ([key, value]) => [
          key,
          typeof value === 'object' && value !== null && !Array.isArray(value)
            ? normalizeObjectSchemas(value)
            : value,
        ],
      ),
    )
  }

  if (
    result.items &&
    typeof result.items === 'object' &&
    !Array.isArray(result.items)
  ) {
    result.items = normalizeObjectSchemas(result.items)
  }

  for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
    const branch = result[keyword]
    if (Array.isArray(branch)) {
      result[keyword] = branch.map((entry) =>
        typeof entry === 'object' && entry !== null
          ? normalizeObjectSchemas(entry as Record<string, any>)
          : entry,
      )
    }
  }

  if (
    result.additionalProperties &&
    typeof result.additionalProperties === 'object' &&
    !Array.isArray(result.additionalProperties)
  ) {
    result.additionalProperties = normalizeObjectSchemas(
      result.additionalProperties as Record<string, any>,
    )
  }

  return result
}

/**
 * Transform a JSON schema to be compatible with Groq's structured output requirements.
 *
 * Groq requires:
 * - All properties must be in the `required` array
 * - Optional fields should have null added to their type union
 * - additionalProperties must be false for objects
 * - `required` must be omitted (not empty array) when there are no properties
 *
 * Delegates to the shared OpenAI-compatible transformer and applies the
 * Groq-specific quirk of removing empty `required` arrays.
 *
 * @param schema - JSON schema to transform
 * @param originalRequired - Original required array (to know which fields were optional)
 * @returns Transformed schema compatible with Groq structured output
 */
export function makeGroqStructuredOutputCompatibleWithMap(
  schema: Record<string, any>,
  originalRequired: Array<string> = [],
  options?: StrictSchemaOptions,
): StructuredOutputCompatibility {
  // Recursively patch every `{ type: 'object' }` node so the ai-openai-base
  // transformer descends into nested empty objects too.
  const normalised = normalizeObjectSchemas(schema)
  const {
    schema: converted,
    nullWideningMap,
    recordMap,
  } = makeStructuredOutputCompatibleWithMap(
    normalised,
    originalRequired,
    options,
  )

  // Groq rejects `required` when it is an empty array. Keep the inverse map:
  // a tool input converted to key/value lists needs it to restore the record.
  return {
    schema: removeEmptyRequired(converted),
    nullWideningMap,
    recordMap,
  }
}

export function makeGroqStructuredOutputCompatible(
  schema: Record<string, any>,
  originalRequired: Array<string> = [],
): Record<string, any> {
  return makeGroqStructuredOutputCompatibleWithMap(schema, originalRequired)
    .schema
}
