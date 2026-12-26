import { test, expect } from './fixtures'

/**
 * A server tool whose `outputSchema` has a `z.custom()` field. JSON Schema
 * cannot describe it. `chat()` must still call the model, run the tool, check
 * the result, and finish the run. Before the fix, `chat()` threw
 * "Custom types cannot be represented in JSON Schema" before any request.
 */
test.describe('server tool with a z.custom() outputSchema', () => {
  test('chat() completes and the tool result reaches the model', async ({
    request,
    testId,
  }) => {
    const res = await request.post(
      `/api/custom-output-schema-tool?testId=${encodeURIComponent(testId)}`,
    )
    expect(res.ok()).toBe(true)
    const result = (await res.json()) as {
      ok: boolean
      text?: string
      toolResults?: Array<string>
      error?: string
    }

    expect(result, result.error).toMatchObject({ ok: true })
    expect(result.toolResults?.join('')).toContain('rec_7')
    expect(result.text).toContain('CUSTOM_SCHEMA_OK')
  })
})

/**
 * A server tool whose `outputSchema` has an async validator. Before the fix,
 * the tool ran, but the model got "Schema validation returned a Promise" as a
 * tool error in place of the result.
 */
test.describe('server tool with an async outputSchema', () => {
  test('the checked tool result reaches the model', async ({
    request,
    testId,
  }) => {
    const res = await request.post(
      `/api/custom-output-schema-tool?async&testId=${encodeURIComponent(testId)}`,
    )
    expect(res.ok()).toBe(true)
    const result = (await res.json()) as {
      ok: boolean
      text?: string
      toolResults?: Array<string>
      error?: string
    }

    expect(result, result.error).toMatchObject({ ok: true })
    expect(result.toolResults).toEqual([JSON.stringify('{"id":"rec_7"}')])
    expect(result.text).toContain('CUSTOM_SCHEMA_OK')
  })
})
