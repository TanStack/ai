import type { ModelMessage } from '@tanstack/ai'

/**
 * Convert an MCP GetPromptResult into an array of ModelMessages suitable for
 * passing to `chat()` or any TanStack AI adapter.
 *
 * Keep in sync with `@tanstack/ai`'s internal
 * `activities/chat/mcp/prompt-messages.ts` (used by `chat({ mcp })`).
 *
 * @param prompt - An object with a `messages` array as returned by the MCP
 *   `prompts/get` endpoint.
 * @returns An array of {@link ModelMessage} values.
 */
export function mcpPromptToMessages(prompt: {
  messages: Array<{
    role: string
    content?: { type: string; text?: string } | null
  }>
}): Array<ModelMessage> {
  return prompt.messages.map((m) => {
    const role: 'user' | 'assistant' =
      m.role === 'assistant' ? 'assistant' : 'user'
    if (m.content?.type !== 'text' || m.content.text === undefined) {
      throw new Error('MCP prompt message has no text')
    }
    return { role, content: m.content.text }
  })
}
