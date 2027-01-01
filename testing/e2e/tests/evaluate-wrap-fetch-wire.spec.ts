import { test, expect } from './fixtures'

/**
 * Evaluate adapters that support `wrapFetch` and take a base URL with a path,
 * so they reach the `/evaluate-wrap-fetch` aimock mount. OpenRouter,
 * Cloudflare, and Vercel AI Gateway send to a fixed host or path, and
 * `@tanstack/ai-ollaya` is not a dependency of this app. Their unit wire
 * tests cover them.
 */
const providers = [
  { provider: 'openai', path: '/v1/decisions' },
  { provider: 'gemini', path: '/v1beta/decisions' },
  { provider: 'typesafe', path: '/v1/systemone' },
  { provider: 'neon', path: '/typesafe/v1/systemone' },
]

for (const { provider, path } of providers) {
  test(`${provider} -- a decide() wrapFetch header reaches the provider`, async ({
    request,
    aimockPort,
    testId,
  }) => {
    const response = await request.post('/api/evaluate-wrap-fetch-wire', {
      data: { testId, provider },
    })
    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({ refund: true })

    const seen = await request.get(
      `http://127.0.0.1:${aimockPort}/evaluate-wrap-fetch/requests?testId=${encodeURIComponent(testId)}`,
    )
    expect(await seen.json()).toEqual([{ path, wrapFetch: 'e2e-trace' }])
  })
}
