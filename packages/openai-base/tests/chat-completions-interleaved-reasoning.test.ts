import { describe, expect, it } from 'vitest'
import { chat } from '@tanstack/ai'
import { createOpenAIClient } from '../src/client'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import type { StreamChunk } from '@tanstack/ai'

const frame = (
  delta: Record<string, unknown>,
  finish_reason: string | null = null,
) => ({
  id: 'chatcmpl-interleaved',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'test-model',
  choices: [{ index: 0, delta, finish_reason }],
})

/** Streams `chunks` over SSE and reads reasoning from `delta.reasoning`. */
class SSEAdapter extends OpenAIBaseChatCompletionsTextAdapter<string> {
  constructor(chunks: Array<Record<string, unknown>>) {
    const body =
      chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') +
      'data: [DONE]\n\n'
    super(
      'test-model',
      'test-provider',
      createOpenAIClient({
        apiKey: 'test-placeholder',
        maxRetries: 0,
        fetch: async () =>
          new Response(body, {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      }),
    )
  }

  protected override extractReasoning(chunk: { choices?: Array<unknown> }) {
    const delta = (chunk.choices?.[0] as { delta?: { reasoning?: unknown } })
      ?.delta
    return typeof delta?.reasoning === 'string'
      ? { text: delta.reasoning }
      : undefined
  }
}

/** Runs `chunks` through chat() and keeps the reasoning events. */
async function reasoningEvents(chunks: Array<Record<string, unknown>>) {
  const events: Array<StreamChunk> = []
  for await (const event of chat({
    threadId: 'thread-1',
    adapter: new SSEAdapter(chunks),
    messages: [{ role: 'user', content: 'Reply' }],
    debug: false,
  })) {
    if (event.type.startsWith('REASONING_')) events.push(event)
  }
  return events.map((event) => ({
    type: event.type,
    messageId: 'messageId' in event ? event.messageId : undefined,
    delta: 'delta' in event ? event.delta : undefined,
  }))
}

describe('Chat Completions interleaved reasoning', () => {
  it('opens a new reasoning block for reasoning that follows text', async () => {
    const events = await reasoningEvents([
      frame({ reasoning: 'Plan A' }),
      frame({ content: 'First. ' }),
      frame({ reasoning: 'Check B' }),
      frame({ content: 'Second.' }),
      frame({}, 'stop'),
    ])

    const [first, second] = [events[0]!.messageId, events[5]!.messageId]
    expect(first).not.toBe(second)
    expect(events).toEqual([
      { type: 'REASONING_START', messageId: first },
      { type: 'REASONING_MESSAGE_START', messageId: first },
      { type: 'REASONING_MESSAGE_CONTENT', messageId: first, delta: 'Plan A' },
      { type: 'REASONING_MESSAGE_END', messageId: first },
      { type: 'REASONING_END', messageId: first },
      { type: 'REASONING_START', messageId: second },
      { type: 'REASONING_MESSAGE_START', messageId: second },
      {
        type: 'REASONING_MESSAGE_CONTENT',
        messageId: second,
        delta: 'Check B',
      },
      { type: 'REASONING_MESSAGE_END', messageId: second },
      { type: 'REASONING_END', messageId: second },
    ])
  })

  it('closes reasoning that follows text at the end of the stream', async () => {
    const events = await reasoningEvents([
      frame({ reasoning: 'Plan A' }),
      frame({ content: 'First. ' }),
      frame({ reasoning: 'Afterthought' }),
      frame({}, 'stop'),
    ])

    const second = events[5]!.messageId
    expect(second).not.toBe(events[0]!.messageId)
    expect(events.slice(5)).toEqual([
      { type: 'REASONING_START', messageId: second },
      { type: 'REASONING_MESSAGE_START', messageId: second },
      {
        type: 'REASONING_MESSAGE_CONTENT',
        messageId: second,
        delta: 'Afterthought',
      },
      { type: 'REASONING_MESSAGE_END', messageId: second },
      { type: 'REASONING_END', messageId: second },
    ])
  })
})
