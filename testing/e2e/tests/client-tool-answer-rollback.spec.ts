import { expect, test } from '@playwright/test'

type Answer = {
  state?: string
  output?: unknown
  hasToolResult: boolean
}

/**
 * Issue #2401: the request with a client-tool answer fails. The client must
 * take the answer off the tool call, and a successful retry must put it back.
 * `/api/client-tool-answer-rollback` runs a `ChatClient` against `chat()` and
 * returns what the tool call holds after each step.
 */
test.describe('client tool answer that does not go through', () => {
  test('is removed on failure and comes back on a successful retry', async ({
    request,
  }) => {
    const response = await request.post('/api/client-tool-answer-rollback')
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      ok: boolean
      error?: string
      afterFailure: Answer
      afterRetry: Answer
      openInterrupts: number
      requests: number
    }
    if (!result.ok) throw new Error(`Route failed: ${result.error}`)

    expect(result.afterFailure).toEqual({
      state: 'input-complete',
      hasToolResult: false,
    })
    expect(result.afterRetry).toEqual({
      state: 'complete',
      output: { team: 'Blue' },
      hasToolResult: true,
    })
    expect(result.openInterrupts).toBe(0)
    expect(result.requests).toBe(3)
  })
})
