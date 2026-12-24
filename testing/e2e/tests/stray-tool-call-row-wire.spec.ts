import { test, expect } from './fixtures'

/**
 * A stored transcript can hold a non-`tool` row that carries a `toolCallId`.
 * It must not hide a waiting client call: the run stops on the client-tool
 * interrupt and never calls the model. `/api/stray-tool-call-row-wire` runs
 * both transcripts and returns the model calls and the interrupts.
 */
test.describe('stray toolCallId row — waiting client call', () => {
  test('interrupts for the client tool without a model call', async ({
    request,
  }) => {
    const response = await request.post('/api/stray-tool-call-row-wire')
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      strayRow: { modelCalls: number; interruptedCallIds: Array<string> }
      splitTurn: { modelCalls: number; interruptedCallIds: Array<string> }
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    const waiting = { modelCalls: 0, interruptedCallIds: ['client-0'] }
    expect(result.strayRow).toEqual(waiting)
    expect(result.splitTurn).toEqual(waiting)
  })
})
