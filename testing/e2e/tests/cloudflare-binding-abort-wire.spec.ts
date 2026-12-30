import { test, expect } from './fixtures'

test.describe('cloudflare — abort in binding mode', () => {
  test('stopping chat() cancels the env.AI.run request', async ({
    request,
    testId,
  }) => {
    const response = await request.post(
      `/api/cloudflare-binding-abort-wire?testId=${encodeURIComponent(testId)}`,
      { timeout: 10_000 },
    )
    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({ closedByClient: true })
  })
})
