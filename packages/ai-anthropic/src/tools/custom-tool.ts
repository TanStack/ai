import type { JSONSchema, SchemaInput, Tool } from '@tanstack/ai'
import type { CacheControl } from '../text/text-provider-options'

export interface CustomToolConfig {
  /**
   * The name of the tool.
   */
  name: string
  type: 'custom'
  /**
   * A brief description of what the tool does. Tool descriptions should be as detailed as possible. The more information that the model has about what the tool is and how to use it, the better it will perform. You can use natural language descriptions to reinforce important aspects of the tool input JSON schema.
   */
  description: string
  /**
   * This defines the shape of the input that your tool accepts and that the model will produce.
   */
  input_schema: {
    type: 'object'
    properties: Record<string, any> | null
    required?: Array<string> | null
  }

  cache_control?: CacheControl | null
}

export function convertCustomToolToAdapterFormat(tool: Tool): CustomToolConfig {
  const metadata =
    (tool.metadata as { cacheControl?: CacheControl | null } | undefined) || {}

  const fallback = {
    type: 'object',
    properties: {},
    required: [],
  }
  // A Standard Schema (Zod and others) is converted to JSON Schema before
  // `chat()` calls the adapter. Spreading one here would send `~standard`.
  const plain =
    tool.inputSchema &&
    typeof tool.inputSchema === 'object' &&
    !('~standard' in tool.inputSchema)
      ? (tool.inputSchema as JSONSchema)
      : undefined
  const jsonSchema = (plain ?? tool.inputSchema ?? fallback) as JSONSchema

  const inputSchema = plain
    ? {
        ...plain,
        type: 'object' as const,
        properties: plain.properties || null,
        required: plain.required || null,
      }
    : {
        type: 'object' as const,
        properties: jsonSchema.properties || null,
        required: jsonSchema.required || null,
      }

  return {
    name: tool.name,
    type: 'custom',
    description: tool.description,
    input_schema: inputSchema,
    cache_control: metadata.cacheControl || null,
  }
}

export function customTool(
  name: string,
  description: string,
  inputSchema: SchemaInput,
  cacheControl?: CacheControl | null,
): Tool {
  return {
    name,
    description,
    inputSchema,
    metadata: {
      cacheControl,
    },
  }
}
