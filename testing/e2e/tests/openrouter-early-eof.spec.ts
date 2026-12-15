import { test, expect } from './fixtures'

test.describe('openrouter — early SSE EOF', () => {
  test('reports a cut stream as one terminal error (#2462)', async ({
    request,
    testId,
  }) => {
    const response = await request.post(
      `/api/openrouter-early-eof?testId=${encodeURIComponent(testId)}`,
    )
    expect(response.ok()).toBe(true)

    const body = (await response.json()) as {
      types: Array<string>
      error: string | null
    }
    expect(body.error).toBeNull()
    expect(
      body.types.filter((type) => type === 'TEXT_MESSAGE_END'),
    ).toHaveLength(1)
    expect(body.types).toContain('RUN_ERROR')
    expect(body.types).not.toContain('RUN_FINISHED')
    expect(body.types.indexOf('RUN_ERROR')).toBeGreaterThan(
      body.types.indexOf('TEXT_MESSAGE_CONTENT'),
    )
  })
})
