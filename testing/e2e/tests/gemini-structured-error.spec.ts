import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createGeminiChat } from '@tanstack/ai-gemini'
import { test, expect } from './fixtures'

test('Gemini structuredOutput keeps the HTTP status on a quota error', async () => {
  const model = 'gemini-2.5-flash'
  const httpOptions = {
    baseUrl: 'https://gemini.invalid',
    fetch: async () =>
      Response.json({ error: { message: 'Quota exceeded' } }, { status: 429 }),
  }
  const adapter = createGeminiChat(model, 'test-placeholder', { httpOptions })

  await expect(
    adapter.structuredOutput({
      chatOptions: {
        model,
        threadId: 'quota',
        messages: [{ role: 'user', content: 'Return a city' }],
        logger: resolveDebugOption(false),
      },
      outputSchema: {
        type: 'object',
        properties: { city: { type: 'string' } },
      },
    }),
  ).rejects.toMatchObject({ name: 'ApiError', status: 429 })
})
