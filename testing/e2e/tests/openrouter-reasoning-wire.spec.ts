import { test, expect } from './fixtures'

type JournalEntry = {
  headers?: Record<string, string>
  body: {
    reasoning?: Record<string, unknown>
  } | null
}

test.describe('openrouter — reasoning wire format', () => {
  for (const replay of ['details', 'text', 'malformed', 'fallback'] as const) {
    test(`handles ${replay} reasoning on the next tool iteration (#2191)`, async ({
      request,
    }) => {
      const response = await request.post(
        `/api/openrouter-reasoning-wire?replay=${replay}`,
      )
      expect(response.ok()).toBe(true)
      const { requests, errors, text } = await response.json()
      expect(errors).toEqual([])
      expect(text).toBe('Done')
      expect(requests).toHaveLength(2)
      expect(requests[1].messages).toEqual([
        { role: 'user', content: 'Look up Boston' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_lookup',
              type: 'function',
              function: { name: 'lookup', arguments: '{"city":"Boston"}' },
            },
          ],
          ...(replay === 'details'
            ? {
                reasoning_details: [
                  {
                    type: 'reasoning.text',
                    index: 0,
                    id: 'reason-1',
                    format: 'anthropic-claude-v1',
                    text: 'Look up Boston',
                    signature: 'opaque-signature',
                  },
                  {
                    type: 'reasoning.encrypted',
                    index: 1,
                    data: 'opaque-reasoning',
                  },
                  {
                    type: 'reasoning.summary',
                    id: 'summary-1',
                    summary: 'Use the city',
                  },
                ],
              }
            : replay === 'text'
              ? { reasoning: 'Look up Boston' }
              : {}),
        },
        { role: 'tool', tool_call_id: 'call_lookup', content: 'Boston' },
      ])
    })
  }

  for (const scenario of ['disabled', 'empty'] as const) {
    test(`${scenario} reasoning is normalized on the wire (#1006)`, async ({
      request,
      aimockPort,
      testId,
    }) => {
      const response = await request.post(
        `/api/openrouter-reasoning-wire?testId=${encodeURIComponent(testId)}&scenario=${scenario}`,
      )
      expect(response.ok()).toBe(true)
      expect(((await response.json()) as { ok: boolean }).ok).toBe(true)

      const journalResponse = await request.get(
        `http://127.0.0.1:${aimockPort}/v1/_requests`,
      )
      const entries = (await journalResponse.json()) as Array<JournalEntry>
      const captured = entries.find(
        (entry) => entry.headers?.['x-test-id'] === testId,
      )
      expect(captured).toBeDefined()
      expect(captured?.body).toEqual(expect.any(Object))

      if (scenario === 'disabled') {
        expect(captured?.body?.reasoning).toEqual({ effort: 'none' })
      } else {
        expect(captured?.body).not.toHaveProperty('reasoning')
      }
    })
  }
})
