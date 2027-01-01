import { describe, expect, it } from 'vitest'
import { HTTPClient } from '@openrouter/sdk'
import { chat } from '@tanstack/ai'
import { OpenRouterResponsesTextAdapter } from '../src/adapters/responses-text'

describe('OpenRouter Responses: a stream with no event', () => {
  it('reports a run error', async () => {
    const httpClient = new HTTPClient({
      fetcher: async () =>
        new Response('', { headers: { 'content-type': 'text/event-stream' } }),
    })
    const events = []
    for await (const event of chat({
      threadId: 'thread-1',
      adapter: new OpenRouterResponsesTextAdapter(
        { apiKey: 'test-key', httpClient },
        'openai/gpt-5.5',
      ),
      messages: [{ role: 'user', content: 'Reply' }],
      debug: false,
    })) {
      events.push(event)
    }

    expect(events.map((event) => event.type)).toEqual([
      'RUN_STARTED',
      'RUN_ERROR',
    ])
    expect(events[1]).toMatchObject({ code: 'incomplete-stream' })
  })
})
