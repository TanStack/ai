import { beforeEach, describe, it, expect, vi } from 'vitest'
import { chat } from '@tanstack/ai'
import type { ContentPart, ModelMessage } from '@tanstack/ai'
import { AnthropicTextAdapter } from '../src/adapters/text'

const mocks = vi.hoisted(() => {
  const betaMessagesCreate = vi.fn()
  const messagesCreate = vi.fn()

  const client = {
    beta: {
      messages: {
        create: betaMessagesCreate,
      },
    },
    messages: {
      create: messagesCreate,
    },
  }

  return { betaMessagesCreate, messagesCreate, client }
})

vi.mock('../src/client', () => {
  const { client } = mocks

  class MockAnthropic {
    beta = client.beta
    messages = client.messages

    constructor(_: { apiKey: string }) {}
  }

  return {
    createAnthropicClient: (options: { apiKey: string }) =>
      new MockAnthropic(options),
  }
})

function createDoneStream() {
  return (async function* () {
    yield {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }
    yield {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'done' },
    }
    yield { type: 'content_block_stop', index: 0 }
    yield {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 1 },
    }
    yield { type: 'message_stop' }
  })()
}

async function runToolResultMessages(toolMessages: Array<ModelMessage>) {
  mocks.betaMessagesCreate.mockResolvedValueOnce(createDoneStream())

  const adapter = new AnthropicTextAdapter(
    { apiKey: 'test-key' },
    'claude-sonnet-4-5',
  )

  for await (const _ of chat({
    threadId: 'thread-1',
    adapter,
    promptCache: 'none',
    messages: [
      { role: 'user', content: 'look' },
      {
        role: 'assistant',
        content: '',
        toolCalls: toolMessages.map((msg, i) => ({
          id: msg.toolCallId ?? `tu_${i + 1}`,
          type: 'function' as const,
          function: { name: 'shot', arguments: '{}' },
        })),
      },
      ...toolMessages,
    ],
  })) {
    // consume stream
  }

  const [payload] = mocks.betaMessagesCreate.mock.calls.at(-1)!
  return payload.messages.find(
    (m: any) =>
      Array.isArray(m.content) && m.content[0]?.type === 'tool_result',
  )
}

describe('anthropic multimodal tool result', () => {
  beforeEach(() => {
    mocks.betaMessagesCreate.mockReset()
  })

  it('maps a ContentPart[] tool result to tool_result blocks', async () => {
    mocks.betaMessagesCreate.mockResolvedValueOnce(createDoneStream())

    const adapter = new AnthropicTextAdapter(
      { apiKey: 'test-key' },
      'claude-sonnet-4-5',
    )

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        { role: 'user', content: 'look' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'tu_1',
              type: 'function',
              function: { name: 'shot', arguments: '{}' },
            },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'tu_1',
          content: [
            { type: 'text', content: 'screenshot' },
            {
              type: 'image',
              source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
            },
          ],
        },
      ],
    })) {
      // consume stream
    }

    expect(mocks.betaMessagesCreate).toHaveBeenCalledTimes(1)
    const [payload] = mocks.betaMessagesCreate.mock.calls[0]!

    const toolMsg = payload.messages.find(
      (m: any) =>
        Array.isArray(m.content) && m.content[0]?.type === 'tool_result',
    )
    expect(toolMsg).toBeDefined()
    const block = toolMsg.content[0]
    expect(Array.isArray(block.content)).toBe(true)
    expect(block.content[0]).toEqual({ type: 'text', text: 'screenshot' })
    expect(block.content[1]).toEqual({
      type: 'image',
      source: { type: 'base64', data: 'AAAA', media_type: 'image/png' },
    })
  })

  it('omits blank text parts next to media in tool_result content', async () => {
    const image: ContentPart = {
      type: 'image',
      source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
    }
    const toolMsg = await runToolResultMessages([
      {
        role: 'tool',
        toolCallId: 'tu_1',
        content: [{ type: 'text', content: '' }, image],
      },
    ])

    expect(toolMsg.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'tu_1',
        content: [
          {
            type: 'image',
            source: { type: 'base64', data: 'AAAA', media_type: 'image/png' },
          },
        ],
      },
    ])
  })

  it('keeps non-empty text and image while omitting blank text parts', async () => {
    const image: ContentPart = {
      type: 'image',
      source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
    }
    const toolMsg = await runToolResultMessages([
      {
        role: 'tool',
        toolCallId: 'tu_1',
        content: [
          { type: 'text', content: 'caption' },
          { type: 'text', content: '   \n\t' },
          image,
        ],
      },
    ])

    expect(toolMsg.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'tu_1',
        content: [
          { type: 'text', text: 'caption' },
          {
            type: 'image',
            source: { type: 'base64', data: 'AAAA', media_type: 'image/png' },
          },
        ],
      },
    ])
  })

  it('falls back to empty string when tool_result array has only blank text or is empty', async () => {
    const whitespaceMsg = await runToolResultMessages([
      {
        role: 'tool',
        toolCallId: 'tu_1',
        content: [{ type: 'text', content: '   \n\t' }],
      },
    ])
    expect(whitespaceMsg.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'tu_1',
        content: '',
      },
    ])

    const emptyArrayMsg = await runToolResultMessages([
      {
        role: 'tool',
        toolCallId: 'tu_1',
        content: [],
      },
    ])
    expect(emptyArrayMsg.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'tu_1',
        content: '',
      },
    ])
  })

  it('preserves is_error, string tool results, and merged consecutive tool results', async () => {
    const image: ContentPart = {
      type: 'image',
      source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
    }
    const toolMsg = await runToolResultMessages([
      {
        role: 'tool',
        toolCallId: 'tu_1',
        content: [
          {
            type: 'text',
            content: '  ',
            metadata: { cache_control: { type: 'ephemeral' } },
          },
        ],
        error: 'failed',
      },
      {
        role: 'tool',
        toolCallId: 'tu_2',
        content: [{ type: 'text', content: '' }, image],
      },
      {
        role: 'tool',
        toolCallId: 'tu_3',
        content: '',
      },
      {
        role: 'tool',
        toolCallId: 'tu_4',
        content: 'ok',
      },
    ])

    expect(toolMsg.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'tu_1',
        content: '',
        is_error: true,
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu_2',
        content: [
          {
            type: 'image',
            source: { type: 'base64', data: 'AAAA', media_type: 'image/png' },
          },
        ],
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu_3',
        content: '',
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu_4',
        content: 'ok',
      },
    ])
  })
})
