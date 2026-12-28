import { expect, test } from './fixtures'

/**
 * OpenRouter Chat Completions sends a refusal in `delta.refusal`, not in
 * `delta.content`. The adapter read only the content, so a refusal ended as
 * an empty answer with `finishReason: 'stop'`. It must end as a RUN_ERROR
 * with code `refusal` and the refusal text, like `openaiCompatibleText`, also
 * when the stream fails after the refusal.
 */
test.describe('openrouter — chat completions refusal', () => {
  for (const cutOff of [false, true]) {
    const suffix = cutOff ? ' when the stream then fails' : ''

    test(`a chat stream ends with a refusal error${suffix}`, async ({
      request,
    }) => {
      const response = await request.post(
        `/api/openrouter-chat-refusal-wire?mode=chat&cutOff=${cutOff}`,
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
      test(`structured output (${mode}) rejects with the refusal${suffix}`, async ({
        request,
      }) => {
        const response = await request.post(
          `/api/openrouter-chat-refusal-wire?mode=${mode}&cutOff=${cutOff}`,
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
  }
})
