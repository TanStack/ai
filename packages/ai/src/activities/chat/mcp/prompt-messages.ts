import type { ModelMessage } from '../../../types'

/**
 * Internal converter for `chat({ mcp: { prompts } })`.
 * Public API: `@tanstack/ai-mcp`'s `mcpPromptToMessages` — keep in sync.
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
