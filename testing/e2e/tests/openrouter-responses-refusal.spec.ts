import { createServer } from 'node:http'
import { test, expect } from './fixtures'

/**
 * A streamed OpenRouter Responses refusal opens with an empty refusal part,
 * then sends its words as deltas and in `response.refusal.done`. The run must
 * end with the words of the refusal, not "Refused without explanation".
 *
 * aimock has no Responses refusal events, so this spec serves the events
 * from a local SSE server.
 */
const refusal = "I'm sorry, I can't help with that."
const ids = { item_id: 'msg_1', output_index: 0, content_index: 0 }
const events = [
  {
    type: 'response.created',
    sequence_number: 0,
    response: {
      id: 'resp_refusal',
      object: 'response',
      created_at: 1,
      model: 'openai/gpt-5.2',
      status: 'in_progress',
      output: [],
    },
  },
  {
    type: 'response.output_item.added',
    sequence_number: 1,
    output_index: 0,
    item: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      status: 'in_progress',
      content: [],
    },
  },
  {
    type: 'response.content_part.added',
    sequence_number: 2,
    ...ids,
    part: { type: 'refusal', refusal: '' },
  },
  {
    type: 'response.refusal.delta',
    sequence_number: 3,
    ...ids,
    delta: "I'm sorry, ",
  },
  {
    type: 'response.refusal.delta',
    sequence_number: 4,
    ...ids,
    delta: "I can't help with that.",
  },
  {
    type: 'response.refusal.done',
    sequence_number: 5,
    ...ids,
    refusal,
  },
  {
    type: 'response.content_part.done',
    sequence_number: 6,
    ...ids,
    part: { type: 'refusal', refusal },
  },
  {
    type: 'response.completed',
    sequence_number: 7,
    response: {
      id: 'resp_refusal',
      object: 'response',
      created_at: 1,
      model: 'openai/gpt-5.2',
      status: 'completed',
      output: [
        {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'refusal', refusal }],
        },
      ],
      usage: {
        input_tokens: 12,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 9,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 21,
      },
    },
  },
]

test.describe('openrouter responses: streamed refusal', () => {
  test('ends with RUN_ERROR that carries the words of the refusal', async ({
    request,
  }) => {
    const server = createServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const event of events) {
        res.write(`data: ${JSON.stringify(event)}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string')
        throw new Error('Missing test server port')

      const res = await request.post('/api/openrouter-responses-incomplete', {
        data: { serverURL: `http://127.0.0.1:${address.port}/api/v1` },
      })
      expect(res.ok()).toBe(true)

      const { ok, error, terminal, hooks } = (await res.json()) as {
        ok: boolean
        error?: string
        terminal?: Record<string, unknown>
        hooks: Array<string>
      }

      expect(error ?? null).toBeNull()
      expect(ok).toBe(true)
      expect(terminal).toEqual({
        type: 'RUN_ERROR',
        code: 'refusal',
        message: refusal,
        usage: {
          promptTokens: 12,
          completionTokens: 9,
          totalTokens: 21,
          completionTokensDetails: { reasoningTokens: 0 },
        },
      })
      expect(hooks).toEqual(['onError'])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
