import { describe, expect, it } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createAnthropicChat } from '../src/adapters/text'
import type { StreamChunk } from '@tanstack/ai'

const logger = resolveDebugOption(false)
const model = 'claude-haiku-4-5'

async function terminal(stopReason: string) {
  const adapter = createAnthropicChat(model, 'test-key', {
    maxRetries: 0,
    fetch: async () =>
      new Response(
        [
          {
            type: 'message_start',
            message: {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 3, output_tokens: 1 },
            },
          },
          {
            type: 'message_delta',
            delta: { stop_reason: stopReason, stop_sequence: null },
            usage: { output_tokens: 2 },
          },
          { type: 'message_stop' },
        ]
          .map(
            (event) =>
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
          )
          .join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  })
  const chunks: Array<StreamChunk> = []
  for await (const chunk of adapter.chatStream({
    threadId: 'thread-1',
    logger,
    model,
    messages: [{ role: 'user', content: 'Hi' }],
  })) {
    chunks.push(chunk)
  }
  return chunks.find(
    (chunk) => chunk.type === 'RUN_ERROR' || chunk.type === 'RUN_FINISHED',
  )
}

describe('Anthropic stop reasons that are not a clean stop', () => {
  it('reports schema_enforcement_failed as RUN_ERROR', async () => {
    const chunk = await terminal('schema_enforcement_failed')
    expect(chunk).toMatchObject({
      type: 'RUN_ERROR',
      code: 'schema_enforcement_failed',
    })
  })

  it('reports server_timeout as RUN_ERROR', async () => {
    const chunk = await terminal('server_timeout')
    expect(chunk).toMatchObject({
      type: 'RUN_ERROR',
      code: 'server_timeout',
    })
  })
})
