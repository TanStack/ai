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

const IMAGE_PART: ContentPart = {
  type: 'image',
  source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
}

const EXPECTED_IMAGE_BLOCK = {
  type: 'image',
  source: { type: 'base64', data: 'AAAA', media_type: 'image/png' },
}

async function runToolTurn(
  toolMessages: Array<ModelMessage>,
  promptCache?: 'none',
) {
  mocks.betaMessagesCreate.mockResolvedValueOnce(
    (async function* () {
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
    })(),
  )

  const adapter = new AnthropicTextAdapter(
    { apiKey: 'test-key' },
    'claude-sonnet-4-5',
  )

  for await (const _ of chat({
    threadId: 'thread-1',
    adapter,
    ...(promptCache && { promptCache }),
    messages: [
      { role: 'user', content: 'look' },
      {
        role: 'assistant',
        content: '',
        toolCalls: toolMessages.map((msg) => ({
          id: msg.toolCallId!,
          type: 'function' as const,
          function: { name: 'shot', arguments: '{}' },
        })),
      },
      ...toolMessages,
    ],
  })) {
    // consume stream
  }

  expect(mocks.betaMessagesCreate).toHaveBeenCalledTimes(1)
  const [payload] = mocks.betaMessagesCreate.mock.calls[0]!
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
    const toolMsg = await runToolTurn([
      {
        role: 'tool',
        toolCallId: 'tu_1',
        content: [{ type: 'text', content: 'screenshot' }, IMAGE_PART],
      },
    ])

    expect(toolMsg).toBeDefined()
    const block = toolMsg.content[0]
    expect(Array.isArray(block.content)).toBe(true)
    expect(block.content[0]).toEqual({ type: 'text', text: 'screenshot' })
    expect(block.content[1]).toEqual(EXPECTED_IMAGE_BLOCK)
  })

  it('omits blank text parts in tool_result arrays and falls back to empty string', async () => {
    const toolMsg = await runToolTurn(
      [
        {
          role: 'tool',
          toolCallId: 'tu_1',
          content: [
            { type: 'text', content: '' },
            { type: 'text', content: 'caption' },
            { type: 'text', content: '   \n\t' },
            IMAGE_PART,
            { type: 'text', content: ' ' },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'tu_2',
          content: [{ type: 'text', content: '   \n\t' }],
          error: 'failed',
        },
        {
          role: 'tool',
          toolCallId: 'tu_3',
          content: [],
        },
        {
          role: 'tool',
          toolCallId: 'tu_4',
          content: 'ok',
        },
      ],
      'none',
    )

    expect(toolMsg.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'tu_1',
        content: [{ type: 'text', text: 'caption' }, EXPECTED_IMAGE_BLOCK],
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu_2',
        content: '',
        is_error: true,
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu_3',
        content: [],
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu_4',
        content: 'ok',
      },
    ])
  })
})
