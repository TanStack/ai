import { describe, expect, it } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { openaiCompatible, openaiCompatibleText } from '../src/compatible'

const tool = {
  name: 'search',
  description: 'Search by optional filters',
  inputSchema: {
    type: 'object',
    properties: {
      city: { type: 'string' },
      filters: { type: 'object', properties: { role: { type: 'string' } } },
    },
  },
}

describe.each(['chat-completions', 'responses'] as const)(
  '%s tool schemas',
  (api) => {
    const config = {
      api,
      baseURL: 'https://compatible.test/v1',
      apiKey: 'test',
    }

    it.each([false, true, undefined])(
      'sends the expected schema with strictTools=%s',
      async (strictTools) => {
        let body: unknown
        const fetch: typeof globalThis.fetch = async (input, init) => {
          body = await new Request(input, init).json()
          return new Response('data: [DONE]\n\n', {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        const adapter = openaiCompatible({
          ...config,
          models: ['local'],
          strictTools,
          fetch,
        })('local')
        for await (const _ of adapter.chatStream({
          threadId: 'test',
          model: 'local',
          messages: [{ role: 'user', content: 'Search' }],
          logger: resolveDebugOption(false),
          tools: [tool],
        })) {
          // Drain the stream so the adapter sends the request.
        }

        const definition =
          strictTools === false
            ? { strict: false, parameters: tool.inputSchema }
            : {
                strict: true,
                parameters: {
                  required: ['city', 'filters'],
                  properties: { city: { type: ['string', 'null'] } },
                },
              }
        expect(body).toMatchObject({
          tools: [api === 'responses' ? definition : { function: definition }],
        })
        if (strictTools === false) {
          expect(JSON.stringify(body)).not.toMatch(
            /"required"|"additionalProperties"|"strictTools"/,
          )
        }
      },
    )

    it('preserves explicit nulls on resume when strict tools are off', () => {
      const adapter = openaiCompatibleText('local', {
        ...config,
        strictTools: false,
      })
      const input = { city: null }
      expect(adapter.normalizeToolInput('search', input, [tool])).toEqual(input)
    })
  },
)
