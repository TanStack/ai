import { describe, expect, it } from 'vitest'
import { HTTPClient } from '@openrouter/sdk'
import { chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { OpenRouterResponsesTextAdapter } from '../src/adapters/responses-text'

const model = 'openai/gpt-5.5'
const messages = [{ role: 'user' as const, content: 'Reply' }]

function emptyStreamAdapter() {
  const httpClient = new HTTPClient({
    fetcher: async () =>
      new Response('', { headers: { 'content-type': 'text/event-stream' } }),
  })
  return new OpenRouterResponsesTextAdapter(
    { apiKey: 'test-key', httpClient },
    model,
  )
}

describe('OpenRouter Responses: a stream with no event', () => {
  it('reports a run error', async () => {
    const events = []
    for await (const event of chat({
      threadId: 'thread-1',
      adapter: emptyStreamAdapter(),
      messages,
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

  it('sends the start event to a direct caller too', async () => {
    const events = []
    for await (const event of emptyStreamAdapter().chatStream({
      model,
      threadId: 'thread-1',
      messages,
      logger: resolveDebugOption(false),
    })) {
      events.push(event.type)
    }

    expect(events).toEqual(['RUN_STARTED', 'RUN_ERROR'])
  })
})
