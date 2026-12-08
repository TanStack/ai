import { validateWithStandardSchema } from '@tanstack/ai'
import type { CallToolResult } from '@modelcontextprotocol/server'

/**
 * Internal. Parses a tool output with its `outputSchema`, like chat() does,
 * so the result matches the advertised output view. When the output is a
 * result the tool built itself (`isOwnResult`), parses `structuredContent`
 * with the schema and keeps the rest of the result.
 * This module loads no MCP SDK, so the direct client can use it.
 */
export async function parseToolOutput(
  tool: { name: string; outputSchema?: unknown },
  output: unknown,
  isOwnResult: (value: unknown) => boolean,
) {
  const parsed = await validateWithStandardSchema(tool.outputSchema, output)
  if (parsed.success) return parsed.data
  if (isOwnResult(output)) {
    const own = output as Record<string, unknown>
    const structured = await validateWithStandardSchema(
      tool.outputSchema,
      own.structuredContent,
    )
    if (structured.success) {
      return { ...own, structuredContent: structured.data }
    }
    throw outputSchemaError(tool.name, structured.issues)
  }
  throw outputSchemaError(tool.name, parsed.issues)
}

function outputSchemaError(name: string, issues: Array<{ message: string }>) {
  const text = issues.map((issue) => issue.message).join(', ')
  return new Error(
    `Tool ${name} returned output that does not match its outputSchema: ${text}`,
  )
}

/**
 * Returns a whole MCP `CallToolResult` from a `.server()` tool that has an
 * `outputSchema`, with no cast.
 *
 * `.server()` types the return value as the tool output. This function
 * types `result` as that output, so the return type-checks. The object does
 * not change. `createMCPServer` sends it as it is: its content blocks, its
 * `structuredContent`, and its `isError`. `createMCPClient({ server })`
 * returns it as it is.
 * `structuredContent` must match the output type.
 *
 * Use it only in a tool that an MCP server serves. `chat()` does not know
 * a `CallToolResult`, so the `outputSchema` check there fails.
 *
 * @param result - The `CallToolResult`. `structuredContent` is the output.
 *
 * @example
 * ```ts
 * const compose = toolDefinition({
 *   name: 'compose',
 *   description: 'Build a surface',
 *   outputSchema: z.object({ surfaceId: z.string() }),
 * }).server(async () =>
 *   mcpToolResult({
 *     content: [{ type: 'text', text: 'Showing the surface.' }],
 *     structuredContent: { surfaceId: 'revenue' },
 *   }),
 * )
 * ```
 */
export function mcpToolResult<TOutput>(
  result: Omit<CallToolResult, 'structuredContent'> & {
    structuredContent: TOutput
  },
): TOutput
export function mcpToolResult(result: unknown) {
  return result
}
