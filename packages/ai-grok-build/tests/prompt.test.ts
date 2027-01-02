import { describe, expect, it } from 'vitest'
import { buildPrompt } from '../src/messages/prompt'
import type { ModelMessage } from '@tanstack/ai'

describe('buildPrompt', () => {
  // `useChat` sends such a turn without a `content` field, not with `null`.
  it('skips an assistant tool-call-only turn that has no content field', () => {
    const toolCallOnly = {
      role: 'assistant',
      toolCalls: [
        {
          id: 't1',
          type: 'function',
          function: { name: 'ls', arguments: '{}' },
        },
      ],
    } as unknown as ModelMessage
    const { prompt } = buildPrompt(
      [
        { role: 'user', content: 'list files' },
        toolCallOnly,
        { role: 'tool', content: 'file-a', toolCallId: 't1' },
        { role: 'assistant', content: 'There is one file.' },
        { role: 'user', content: 'thanks, which one?' },
      ],
      undefined,
    )
    expect(prompt).toBe(
      'Previous conversation:\nUser: list files\nAssistant: There is one file.\n\nthanks, which one?',
    )
  })
})
