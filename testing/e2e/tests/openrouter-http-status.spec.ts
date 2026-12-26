import { chat } from '@tanstack/ai'
import {
  createOpenRouterResponsesText,
  createOpenRouterText,
} from '@tanstack/ai-openrouter'
import { z } from 'zod'
import { test, expect } from './fixtures'

for (const [api, create] of [
  ['Chat Completions', createOpenRouterText],
  ['Responses', createOpenRouterResponsesText],
] as const) {
  test(`OpenRouter ${api} keeps the HTTP status on a structured output error`, async () => {
    await expect(
      chat({
        // A json_object-only model sends a separate structured output request.
        adapter: create('qwen/qwen3.7-flash', 'test-key'),
        threadId: 'quota',
        messages: [{ role: 'user', content: 'Suggest a city' }],
        outputSchema: z.object({ city: z.string() }),
        wrapFetch: () => async () =>
          new Response('No credits', { status: 402 }),
      }),
    ).rejects.toMatchObject({ status: 402, code: '402' })
  })
}
