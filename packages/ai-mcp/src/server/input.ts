import { validateWithStandardSchema } from '@tanstack/ai'

/**
 * Internal. Parses a tool input with its `inputSchema`, like chat() does
 * before it executes a tool. The MCP SDK checks the JSON Schema view of the
 * schema, which cannot carry a transform or a default, so without this the
 * tool receives the raw arguments: a `.trim()` keeps its spaces and a
 * `.default(false)` field stays missing.
 */
export async function parseToolInput(
  tool: { name: string; inputSchema?: unknown },
  args: unknown,
): Promise<unknown> {
  const parsed = await validateWithStandardSchema(tool.inputSchema, args)
  if (parsed.success) return parsed.data
  const issues = parsed.issues
    .map((issue) =>
      issue.path === undefined || issue.path.length === 0
        ? issue.message
        : `${issue.path.join('.')}: ${issue.message}`,
    )
    .join(', ')
  throw new ToolInputError(
    `Tool ${tool.name} received input that does not match its inputSchema: ${issues}`,
  )
}

/**
 * Internal. An input that the tool's own `inputSchema` refused. The call
 * answers as a tool error, so the model can correct its arguments.
 */
export class ToolInputError extends Error {
  override readonly name = 'ToolInputError'
}
