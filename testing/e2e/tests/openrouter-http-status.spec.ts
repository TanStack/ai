import { chat } from '@tanstack/ai'
import { z } from 'zod'
import { createTextAdapter } from '../src/lib/providers'
import { test, expect } from './fixtures'

for (const api of ['openrouter', 'openrouter-responses'] as const) {
  test(`${api} keeps the HTTP status on a structured output error`, async ({
    aimockPort,
    testId,
  }) => {
    await expect(
      chat({
        // A json_object-only model sends a separate structured output request.
        ...createTextAdapter(api, 'qwen/qwen3.7-flash', aimockPort, testId),
        threadId: testId,
        messages: [{ role: 'user', content: '[retry-after] say hello' }],
        outputSchema: z.object({ city: z.string() }),
      }),
    ).rejects.toMatchObject({
      status: 429,
      code: '429',
      message: 'Rate limit exceeded',
    })
  })
}
