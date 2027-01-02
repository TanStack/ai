import { toAnthropicOutputSchema } from '@tanstack/ai/adapter-internals'
import type {
  OutputConfig,
  ToolConfiguration,
} from '@aws-sdk/client-bedrock-runtime'
import type { DocumentType } from '@smithy/types'

export const STRUCTURED_TOOL_NAME = 'structured_output'

/**
 * Structured output is achieved by forcing a single tool whose input schema is
 * the requested output schema; the model's tool-use `input` is the structured
 * result. Claude models that reject a forced tool use
 * {@link buildStructuredOutputConfig}.
 */
export function buildStructuredToolConfig(schema: unknown): ToolConfiguration {
  return {
    tools: [
      {
        toolSpec: {
          name: STRUCTURED_TOOL_NAME,
          description: 'Return the final answer as structured JSON.',
          inputSchema: { json: schema as DocumentType },
        },
      },
    ],
    toolChoice: { tool: { name: STRUCTURED_TOOL_NAME } },
  }
}

/**
 * The native JSON Schema output format. The model answers with JSON text. Only
 * for Claude: the schema is limited to the keywords Claude accepts.
 */
export function buildStructuredOutputConfig(schema: unknown): OutputConfig {
  return {
    textFormat: {
      type: 'json_schema',
      structure: {
        jsonSchema: {
          name: STRUCTURED_TOOL_NAME,
          schema: JSON.stringify(toAnthropicOutputSchema(schema)),
        },
      },
    },
  }
}
