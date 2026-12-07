import { expect, test } from './fixtures'

/**
 * An OpenRouter Responses stream can carry one more
 * `response.function_call_arguments.delta` for a call that already completed.
 * The adapter must not emit it as TOOL_CALL_ARGS after TOOL_CALL_END, and the
 * tool must run once with the finalized arguments.
 */
test.describe('openrouter responses late arguments delta', () => {
  for (const completion of ['arguments-done', 'item-done'] as const) {
    test(`drops a delta that arrives after ${completion}`, async ({
      request,
    }) => {
      const response = await request.post(
        '/api/openrouter-responses-late-args-delta-wire',
        { data: { completion } },
      )
      expect(response.ok()).toBe(true)
      const result = (await response.json()) as {
        ok: boolean
        error?: string
        requestCount: number
        executedInputs: Array<unknown>
        toolEvents: Array<string>
        text: string
      }

      if (!result.ok) throw new Error(`Route failed: ${result.error}`)

      expect(result.toolEvents).toEqual([
        'TOOL_CALL_START',
        'TOOL_CALL_ARGS',
        'TOOL_CALL_END',
      ])
      expect(result.executedInputs).toEqual([{ city: 'Paris' }])
      expect(result.requestCount).toBe(2)
      expect(result.text).toBe('Sunny in Paris.')
    })
  }
})
