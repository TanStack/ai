import {
  TOOL_SCHEMA_OPTIONS,
  isStrictModeCompatible,
  makeStructuredOutputCompatible,
  stripUnsupportedFormats,
} from '../utils/schema-converter'
import type { JSONSchema, Tool } from '@tanstack/ai'
import type { StrictSchemaOptions } from '../utils/schema-converter'

/**
 * Responses API function tool format.
 * This is distinct from the Chat Completions API tool format.
 *
 * The Responses API uses a flatter structure:
 *   { type: 'function', name: string, description?: string, parameters: object, strict?: boolean }
 *
 * vs. Chat Completions:
 *   { type: 'function', function: { name, description, parameters }, strict?: boolean }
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
 * This enables strict mode for tools whose schemas fit OpenAI's strict subset.
 *
 * Schemas using keywords outside that subset (`oneOf`/`allOf`/`not`/`$ref`/
 * `$defs` — common with MCP servers like Notion) can't be coerced to a
 * strict-valid shape, and `strict: true` would make the Responses API reject
 * the ENTIRE request with a 400. Such tools are emitted with `strict: false`
 * (their schema passed through, only unsupported `format` keywords stripped) so
 * they stay callable.
 */
export function convertFunctionToolToResponsesFormat(
  tool: Tool,
  schemaConverter: (
    schema: Record<string, any>,
    required: Array<string>,
    options?: StrictSchemaOptions,
  ) => Record<string, any> = makeStructuredOutputCompatible,
  strictTools = true,
): ResponsesFunctionTool {
  const inputSchema = (tool.inputSchema ?? {
    type: 'object',
    properties: {},
    required: [],
  }) as JSONSchema

  // Schema outside OpenAI's strict subset: send non-strict so the tool still
  // works instead of 400-ing the whole request.
  let strict =
    strictTools && isStrictModeCompatible(inputSchema, TOOL_SCHEMA_OPTIONS)
  let parameters = strictTools
    ? stripUnsupportedFormats(inputSchema)
    : inputSchema
  if (strict) {
    // Copy the converter's result: a subclass-supplied schemaConverter may
    // return its input, which must not be mutated.
    const converted = {
      ...schemaConverter(
        inputSchema,
        inputSchema.required || [],
        TOOL_SCHEMA_OPTIONS,
      ),
      additionalProperties: false,
    }
    // A converter that ignores `records` leaves the record open, and an open
    // object under `strict: true` fails the whole request.
    if (isStrictModeCompatible(converted)) parameters = converted
    else strict = false
  }

  return {
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters,
    strict,
  }
}

/**
 * Converts an array of standard Tools to Responses API format.
 * The Responses API primarily supports function tools at the base level.
 */
export function convertToolsToResponsesFormat(
  tools: Array<Tool>,
  schemaConverter?: (
    schema: Record<string, any>,
    required: Array<string>,
  ) => Record<string, any>,
  strictTools = true,
): Array<ResponsesFunctionTool> {
  return tools.map((tool) =>
    convertFunctionToolToResponsesFormat(tool, schemaConverter, strictTools),
  )
}
