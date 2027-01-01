import { createServer } from 'node:http'
import { chat } from '@tanstack/ai'
import { openaiCompatible } from '@tanstack/ai-openai/compatible'
import { expect, test } from '@playwright/test'

/**
 * LM Studio answers 200 with a JSON error when the base URL has no `/v1`. The
 * reply has no stream event, and the run must still end with an error. A local
 * server plays LM Studio. No LLM call is made.
 */
for (const api of ['chat-completions', 'responses'] as const) {
  test(`${api}: a 200 reply with no event ends with RUN_ERROR`, async () => {
    const server = createServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          error: `Unexpected endpoint or method. (${req.method} ${req.url})`,
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string')
        throw new Error('Missing test server port')
      const lmstudio = openaiCompatible({
        api,
        name: 'lmstudio',
        baseURL: `http://127.0.0.1:${address.port}`,
        apiKey: 'lm-studio',
        models: ['local-model'],
      })

      const events = []
      for await (const event of chat({
        adapter: lmstudio('local-model'),
        threadId: 'openai-empty-stream',
        messages: [{ role: 'user', content: 'hi' }],
        debug: false,
      })) {
        events.push(event)
      }

      expect(events.map((event) => event.type)).toEqual([
        'RUN_STARTED',
        'RUN_ERROR',
      ])
      expect(events[1]).toMatchObject({ code: 'incomplete-stream' })
    } finally {
      server.close()
    }
  })
}
