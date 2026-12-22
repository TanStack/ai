import {
  isStrictModeCompatible,
  makeStructuredOutputCompatible,
  stripUnsupportedFormats,
} from '../utils/schema-converter'
import type { FunctionTool as FunctionToolConfig } from 'openai/resources/responses/responses'
import type { JSONSchema, Tool } from '@tanstack/ai'
import type { StrictSchemaOptions } from '../utils/schema-converter'

export type { FunctionToolConfig }

/**
 * Converts a standard Tool to OpenAI FunctionTool format.
 *
 * Tool schemas are already converted to JSON Schema in the ai layer.
 * We apply OpenAI-specific transformations for strict mode:
 * - All properties in required array
 * - Optional fields made nullable
 * - additionalProperties: false
 *
 * This enables strict mode for all tools automatically.
 *
 * Some tool schemas (e.g. MCP server tools that use `oneOf`, `$ref`, or
 * `$defs`) cannot be expressed under OpenAI's strict Structured Outputs
 * subset. For those we fall back to a non-strict tool definition — stripping
 * only the formats OpenAI rejects — so the tool is still usable instead of
 * failing the request with a 400 "Invalid schema" error.
 *
 * Pass `TOOL_SCHEMA_OPTIONS` only when the caller restores the tool input with
 * `createToolInputNormalizer`. Without it a record stays an open object and
 * the tool is sent non-strict.
 */
export function convertFunctionToolToAdapterFormat(
  tool: Tool,
  options?: StrictSchemaOptions,
): FunctionToolConfig {
  const inputSchema = (tool.inputSchema ?? {
    type: 'object',
    properties: {},
    required: [],
  }) as JSONSchema

  if (!isStrictModeCompatible(inputSchema, options)) {
    return {
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: stripUnsupportedFormats(inputSchema),
      strict: false,
    } satisfies FunctionToolConfig
  }

  const jsonSchema = makeStructuredOutputCompatible(
    inputSchema,
    inputSchema.required || [],
    options,
  )

  jsonSchema.additionalProperties = false

  return {
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: jsonSchema,
    strict: true,
  } satisfies FunctionToolConfig
}
