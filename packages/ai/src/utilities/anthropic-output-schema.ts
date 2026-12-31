/** JSON Schema keywords that Anthropic structured outputs reject. */
const UNSUPPORTED_SCHEMA_KEYWORDS = new Set([
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'not',
])
const SUPPORTED_STRING_FORMATS = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'uri',
  'ipv4',
  'ipv6',
  'uuid',
])
const SCHEMA_MAP_KEYWORDS = new Set(['properties', '$defs', 'definitions'])
const SUBSCHEMA_KEYWORDS = new Set([
  'items',
  'prefixItems',
  'anyOf',
  'allOf',
  'oneOf',
  'additionalProperties',
])

/**
 * Moves the JSON Schema keywords that Anthropic rejects into `description`,
 * like the SDK's `transformJSONSchema`. The SDK helper is not used because it
 * also moves `enum`, `const` and `default`, which Anthropic supports. Like the
 * SDK, it sends `oneOf` as `anyOf` and closes every object with
 * `additionalProperties: false`, which Anthropic requires, including objects
 * that `makeStructuredOutputCompatible` does not reach, such as union
 * branches. Core validates the response against the original schema only
 * when that schema is a Standard Schema: a raw JSON Schema `oneOf` is sent
 * and accepted as `anyOf`.
 */
export function toAnthropicOutputSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toAnthropicOutputSchema)
  if (!schema || typeof schema !== 'object') return schema
  const result: Record<string, unknown> = {}
  const moved: Array<string> = []
  const sendsOneOfAsAnyOf = 'oneOf' in schema && !('anyOf' in schema)
  for (const [schemaKey, value] of Object.entries(schema)) {
    const key = sendsOneOfAsAnyOf && schemaKey === 'oneOf' ? 'anyOf' : schemaKey
    if (
      UNSUPPORTED_SCHEMA_KEYWORDS.has(key) ||
      (key === 'minItems' && typeof value === 'number' && value > 1) ||
      (key === 'format' && !SUPPORTED_STRING_FORMATS.has(String(value)))
    ) {
      moved.push(`${key}: ${JSON.stringify(value)}`)
    } else if (
      SCHEMA_MAP_KEYWORDS.has(key) &&
      value &&
      typeof value === 'object'
    ) {
      result[key] = Object.fromEntries(
        Object.entries(value).map(([name, sub]) => [
          name,
          toAnthropicOutputSchema(sub),
        ]),
      )
    } else {
      result[key] = SUBSCHEMA_KEYWORDS.has(key)
        ? toAnthropicOutputSchema(value)
        : value
    }
  }
  const isObject =
    result.type === 'object' ||
    (Array.isArray(result.type) && result.type.includes('object')) ||
    (!!result.properties && typeof result.properties === 'object')
  if (isObject && !('additionalProperties' in result)) {
    result.additionalProperties = false
  }
  if (moved.length > 0) {
    const description =
      typeof result.description === 'string' ? `${result.description}\n\n` : ''
    result.description = `${description}{${moved.join(', ')}}`
  }
  return result
}
