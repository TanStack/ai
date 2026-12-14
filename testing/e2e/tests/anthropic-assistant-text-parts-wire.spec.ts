import { test, expect } from './fixtures'

/**
 * An assistant message can hold its text as content parts beside its tool
 * calls. Anthropic rejects an empty text block, so the request must carry
 * each non-empty part as a text block before the tool_use.
 * `/api/anthropic-assistant-text-parts-wire` sends such a history and returns
 * the blocks of that assistant message on the wire.
 */
test.describe('anthropic — assistant text parts beside tool calls on the wire', () => {
  test('sends each text part, and no empty text block', async ({ request }) => {
    const response = await request.post(
      '/api/anthropic-assistant-text-parts-wire',
    )
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      blocks: unknown
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.blocks).toEqual([
      { type: 'text', text: 'Let me ask ' },
      { type: 'text', text: 'you.' },
      { type: 'tool_use', id: 'toolu_1', name: 'ask', input: {} },
    ])
  })
})
