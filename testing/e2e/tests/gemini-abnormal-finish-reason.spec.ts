import { test, expect } from './fixtures'

for (const [scenario, code] of [
  ['malformed-function-call', 'malformed_function_call'],
  ['language', 'language'],
]) {
  test(`Gemini reports a ${scenario} finish as an error`, async ({
    request,
  }) => {
    const response = await request.post(
      `/api/gemini-abnormal-finish-reason/${scenario}`,
    )
    expect(response.ok()).toBe(true)
    const result = await response.json()
    expect(result).toMatchObject({
      finishCount: 0,
      errorCount: 1,
      toolCallCount: 0,
      errorCode: code,
      providerStopReason: code.toUpperCase(),
      usage: { promptTokens: 5, completionTokens: 3, totalTokens: 8 },
    })
    expect(result.events.at(-1)).toBe('RUN_ERROR')
    expect(result.events).not.toContain('RUN_FINISHED')
  })
}
