import { test, expect } from './fixtures'

test('an already canceled embed skips the provider', async ({ request }) => {
  const response = await request.post('/api/embedding-abort?preAborted')
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({ canceled: true, calls: 0 })
})

test.describe('embed() timeout', () => {
  test('rejects and cancels the provider request', async ({
    request,
    testId,
  }) => {
    const response = await request.post(
      `/api/embedding-abort?testId=${encodeURIComponent(testId)}`,
    )
    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({
      errorName: 'TimeoutError',
      closedByClient: true,
    })
  })
})
