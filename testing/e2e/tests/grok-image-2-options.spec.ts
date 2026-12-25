import { test, expect } from './fixtures'

/**
 * `/api/grok-image-2-options` calls `generateImage()` on
 * `grok-imagine-image-2.0` with the sizes `21:9`, `5:2` and `16:9_1.5k`
 * and quality `auto`, against aimock's images handler.
 */
test.describe('grok — grok-imagine-image-2.0 options', () => {
  for (const size of ['21:9', '5:2', '16:9_1.5k']) {
    test(`size ${size} generates an image`, async ({ request }) => {
      const res = await request.post('/api/grok-image-2-options')
      expect(res.ok()).toBe(true)

      const results = (await res.json()) as Record<
        string,
        { imageCount?: number; error?: string }
      >
      expect(results[size]?.error ?? null).toBeNull()
      expect(results[size]?.imageCount).toBe(1)
    })
  }
})
