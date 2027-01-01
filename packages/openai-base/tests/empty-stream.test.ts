import { describe, expect, it, vi } from 'vitest'
import { chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createOpenAIClient } from '../src/client'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'

class Responses extends OpenAIBaseResponsesTextAdapter<string> {}
class Completions extends OpenAIBaseChatCompletionsTextAdapter<string> {}

const messages = [{ role: 'user' as const, content: 'Reply' }]

describe.each([
  ['Responses', Responses],
  ['Chat Completions', Completions],
])('%s: a 200 reply with no event', (_api, Adapter) => {
  const adapterFor = (body: BodyInit, type: string) =>
    new Adapter(
      'test-model',
      'test-provider',
      createOpenAIClient({
        apiKey: 'test-placeholder',
        maxRetries: 0,
        fetch: async () =>
          new Response(body, { headers: { 'content-type': type } }),
      }),
    )

  it.each([
    ['an HTML page', 'text/html', '<title>Sign in</title>'],
    // The reply of LM Studio when the base URL has no /v1.
    [
      'a JSON error',
      'application/json',
      '{"error":"Unexpected endpoint or method. (POST /chat/completions)"}',
    ],
    ['only [DONE]', 'text/event-stream', 'data: [DONE]\n\n'],
  ])('reports %s as a run error', async (_name, type, body) => {
    const onFinish = vi.fn()
    const onError = vi.fn()
    const events = []
    for await (const event of chat({
      threadId: 'thread-1',
      adapter: adapterFor(body, type),
      messages,
      debug: false,
      middleware: [{ name: 'observe', onFinish, onError }],
    })) {
      events.push(event)
    }

    expect(events.map((event) => event.type)).toEqual([
      'RUN_STARTED',
      'RUN_ERROR',
    ])
    expect(events[1]).toMatchObject({
      code: 'incomplete-stream',
      message:
        'test-provider.chatStream ended before the provider sent any event',
    })
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onFinish).not.toHaveBeenCalled()
  })

  it('sends the start event to a direct caller too', async () => {
    const events = []
    for await (const event of adapterFor('', 'text/event-stream').chatStream({
      model: 'test-model',
      threadId: 'thread-1',
      messages,
      logger: resolveDebugOption(false),
    })) {
      events.push(event.type)
    }

    expect(events).toEqual(['RUN_STARTED', 'RUN_ERROR'])
  })

  it('does not report a caller abort before the first event', async () => {
    const abort = new AbortController()
    // Aborts when the client reads the body, not when the stream is made.
    const body = new ReadableStream(
      { pull: () => abort.abort() },
      { highWaterMark: 0 },
    )
    const events = []
    for await (const event of adapterFor(body, 'text/event-stream').chatStream({
      model: 'test-model',
      threadId: 'thread-1',
      messages,
      request: { signal: abort.signal },
      logger: resolveDebugOption(false),
    })) {
      events.push(event)
    }

    expect(events).toEqual([])
  })
})
