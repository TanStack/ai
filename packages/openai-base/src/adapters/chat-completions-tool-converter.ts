import {
  TOOL_SCHEMA_OPTIONS,
  isStrictModeCompatible,
  makeStructuredOutputCompatible,
  stripUnsupportedFormats,
} from '../utils/schema-converter'
import type { ChatCompletionTool } from 'openai/resources/chat/completions/completions'
import type { JSONSchema, Tool } from '@tanstack/ai'
import type { StrictSchemaOptions } from '../utils/schema-converter'

/**
 * Chat Completions API tool format. The SDK's `ChatCompletionTool` is the
 * union `ChatCompletionFunctionTool | ChatCompletionCustomTool`; we only
 * emit the function variant here. Re-exported as our own alias so consumers
 * importing the converter's output don't have to reach into the SDK.
 */
export type ChatCompletionFunctionTool = Extract<
  ChatCompletionTool,
  { type: 'function' }
>

/**
 * Converts a standard Tool to OpenAI Chat Completions ChatCompletionTool format.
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
 * strict-valid shape, and `strict: true` would make the API reject the ENTIRE
 * request with a 400. Such tools are emitted with `strict: false` (their schema
 * passed through, only unsupported `format` keywords stripped) so they stay
 * callable.
 */
export function convertFunctionToolToChatCompletionsFormat(
  tool: Tool,
  schemaConverter: (
    schema: Record<string, any>,
    required: Array<string>,
    options?: StrictSchemaOptions,
  ) => Record<string, any> = makeStructuredOutputCompatible,
  strictTools = true,
): ChatCompletionFunctionTool {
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
    function: {
      name: tool.name,
      description: tool.description,
      parameters,
      strict,
    },
  } satisfies ChatCompletionFunctionTool
}

/**
 * Converts an array of standard Tools to Chat Completions format.
 * Chat Completions API primarily supports function tools.
 */
export function convertToolsToChatCompletionsFormat(
  tools: Array<Tool>,
  schemaConverter?: (
    schema: Record<string, any>,
    required: Array<string>,
  ) => Record<string, any>,
  strictTools = true,
): Array<ChatCompletionFunctionTool> {
  return tools.map((tool) =>
    convertFunctionToolToChatCompletionsFormat(
      tool,
      schemaConverter,
      strictTools,
    ),
  )
}
