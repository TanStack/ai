import { expect, test } from './fixtures'

/**
 * Chat Completions sends a refusal in `delta.refusal`. When the connection
 * failed after it, the run ended with the connection error and the refusal was
 * lost. It must end as a RUN_ERROR with code `refusal` and the refusal text.
 */
test.describe('chat completions — a stream that fails after a refusal', () => {
  test('a chat stream ends with the refusal error', async ({ request }) => {
    const response = await request.post(
      '/api/chat-completions-refusal-wire?mode=chat',
    )
    expect(response.ok()).toBe(true)
    const { events } = (await response.json()) as {
      events: Array<{ type: string; code?: string; message?: string }>
    }

    expect(events.map((event) => event.type)).not.toContain('RUN_FINISHED')
    expect(events.at(-1)).toEqual({
      type: 'RUN_ERROR',
      code: 'refusal',
      message: "I can't help with that.",
    })
  })

  for (const mode of ['output', 'combined']) {
    test(`structured output (${mode}) rejects with the refusal`, async ({
      request,
    }) => {
      const response = await request.post(
        `/api/chat-completions-refusal-wire?mode=${mode}`,
      )
      expect(response.ok()).toBe(true)
      const result = (await response.json()) as {
        result?: unknown
        error?: string
      }

      expect(result.result).toBeUndefined()
      expect(result.error).toContain("I can't help with that.")
    })
  }
})
