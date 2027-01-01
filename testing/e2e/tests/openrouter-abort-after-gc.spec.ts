import { test, expect } from './fixtures'

/** See `api.openrouter-abort-after-gc.ts` for the server that never answers. */
test.describe('openrouter — abort after a garbage collection', () => {
  test('the request to OpenRouter is closed', async ({ request }) => {
    const res = await request.post('/api/openrouter-abort-after-gc')
    expect(res.ok()).toBe(true)
    expect(await res.json()).toEqual({ requestClosed: true })
  })
})
