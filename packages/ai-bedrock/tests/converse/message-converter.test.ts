import { describe, expect, it } from 'vitest'
import { toConverseMessages } from '../../src/converse/message-converter'
import type { ModelMessage } from '@tanstack/ai'

describe('toConverseMessages', () => {
  it('lifts system prompts into the Converse system field', () => {
    const { system, messages } = toConverseMessages(
      [{ role: 'user', content: 'hi' }],
      ['be terse'],
    )
    expect(system).toEqual([{ text: 'be terse' }])
    expect(messages).toEqual([{ role: 'user', content: [{ text: 'hi' }] }])
  })

  it('normalizes object system prompts and joins multiple', () => {
    const { system } = toConverseMessages(
      [{ role: 'user', content: 'hi' }],
      ['a', { content: 'b' }],
    )
    expect(system).toEqual([{ text: 'a' }, { text: 'b' }])
  })

  it('follows a system prompt with a cachePoint when its metadata asks for one', () => {
    const { system } = toConverseMessages(
      [{ role: 'user', content: 'hi' }],
      [
        { content: 'stable', metadata: { cachePoint: { type: 'default' } } },
        'volatile',
      ],
    )
    expect(system).toEqual([
      { text: 'stable' },
      { cachePoint: { type: 'default' } },
      { text: 'volatile' },
    ])
  })

  it('follows a text part with a cachePoint when its metadata asks for one', () => {
    const { messages } = toConverseMessages([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            content: 'a',
            metadata: { cachePoint: { type: 'default', ttl: '1h' } },
          },
        ],
      },
    ])
    expect(messages[0]!.content).toEqual([
      { text: 'a' },
      { cachePoint: { type: 'default', ttl: '1h' } },
    ])
  })

  it('reads cachePoint only from text parts', () => {
    const { messages } = toConverseMessages([
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'data', value: 'aGk=', mimeType: 'image/png' },
            metadata: { cachePoint: { type: 'default' } },
          },
        ],
      },
    ])
    expect(messages[0]!.content).toHaveLength(1)
    expect(messages[0]!.content![0]).toHaveProperty('image')
  })

  it('sends no block for an empty text part next to an image', () => {
    const { messages } = toConverseMessages([
      {
        role: 'user',
        content: [
          { type: 'text', content: '' },
          {
            type: 'image',
            source: { type: 'data', value: 'aGk=', mimeType: 'image/png' },
          },
        ],
      },
    ])
    expect(messages[0]!.content).toHaveLength(1)
    expect(messages[0]!.content![0]).toHaveProperty('image')
  })

  it('sends no block for an empty text part next to a tool call', () => {
    const { messages } = toConverseMessages([
      {
        role: 'assistant',
        content: [{ type: 'text', content: '' }],
        toolCalls: [
          {
            id: 't1',
            type: 'function',
            function: { name: 'getX', arguments: '{"a":1}' },
          },
        ],
      },
    ])
    expect(messages[0]!.content).toEqual([
      { toolUse: { toolUseId: 't1', name: 'getX', input: { a: 1 } } },
    ])
  })

  it('sends no message when the only part is an empty text part', () => {
    const { messages } = toConverseMessages([
      { role: 'user', content: [{ type: 'text', content: '' }] },
    ])
    expect(messages).toEqual([])
  })

  it('merges consecutive same-role messages (Converse requires alternation)', () => {
    const { messages } = toConverseMessages([
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
    ])
    expect(messages).toEqual([
      { role: 'user', content: [{ text: 'a' }, { text: 'b' }] },
    ])
  })

  it('maps assistant tool calls to toolUse and tool results to a user toolResult', () => {
    const msgs: ModelMessage[] = [
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 't1',
            type: 'function',
            function: { name: 'getX', arguments: '{"a":1}' },
          },
        ],
      },
      { role: 'tool', content: '{"ok":true}', toolCallId: 't1' },
    ]
    const { messages } = toConverseMessages(msgs)
    expect(messages[0]).toEqual({
      role: 'assistant',
      content: [
        { toolUse: { toolUseId: 't1', name: 'getX', input: { a: 1 } } },
      ],
    })
    expect(messages[1]).toEqual({
      role: 'user',
      content: [
        {
          toolResult: {
            toolUseId: 't1',
            content: [{ text: '{"ok":true}' }],
            status: 'success',
          },
        },
      ],
    })
  })

  it('sends malformed JSON tool-call arguments as {}', () => {
    const {
      messages: [message],
    } = toConverseMessages([
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 't1',
            type: 'function',
            function: { name: 'getX', arguments: '{"a":' },
          },
        ],
      },
    ])
    expect(message?.content).toEqual([
      { toolUse: { toolUseId: 't1', name: 'getX', input: {} } },
    ])
  })

  it('throws when tool-call arguments parse to a non-object', () => {
    expect(() =>
      toConverseMessages([
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 't1',
              type: 'function',
              function: { name: 'getX', arguments: '[1,2]' },
            },
          ],
        },
      ]),
    ).toThrow(/must be a JSON object/)
  })

  it('maps a data-source image part to a Converse image block', () => {
    const { messages } = toConverseMessages([
      {
        role: 'user',
        content: [
          { type: 'text', content: 'look' },
          {
            type: 'image',
            source: { type: 'data', value: btoa('xy'), mimeType: 'image/png' },
          },
        ],
      },
    ])
    const content = messages[0]!.content!
    const textBlock = content[0]!
    const imageBlock = content[1]!
    expect(textBlock).toEqual({ text: 'look' })
    expect(imageBlock).toMatchObject({ image: { format: 'png' } })
    // bytes decoded from base64
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((imageBlock as any).image.source.bytes).toEqual(
      new Uint8Array([120, 121]),
    )
  })

  it('maps tool result images to Converse tool result image blocks', () => {
    const image = {
      type: 'image' as const,
      source: {
        type: 'data' as const,
        value: btoa('xy'),
        mimeType: 'image/png',
      },
    }
    const imageBlock = {
      image: { format: 'png', source: { bytes: new Uint8Array([120, 121]) } },
    }
    const { messages } = toConverseMessages(
      [
        {
          role: 'tool',
          content: [{ type: 'text', content: 'screenshot' }, image],
          toolCallId: 't1',
        },
        { role: 'assistant', content: 'ok' },
        { role: 'tool', content: [image], toolCallId: 't2' },
      ],
      undefined,
      { model: 'us.amazon.nova-pro-v1:0' },
    )
    expect(messages[0]!.content![0]!.toolResult?.content).toEqual([
      { text: 'screenshot' },
      imageBlock,
    ])
    expect(messages[2]!.content![0]!.toolResult?.content).toEqual([imageBlock])
  })

  it('drops a tool result image the model or the MIME cannot send', () => {
    const image = (mimeType: string) => ({
      type: 'image' as const,
      source: { type: 'data' as const, value: btoa('xy'), mimeType },
    })
    const content = (model: string, mimeType: string) =>
      toConverseMessages(
        [
          {
            role: 'tool',
            content: [{ type: 'text', content: 'screenshot' }, image(mimeType)],
            toolCallId: 't1',
          },
        ],
        undefined,
        { model },
      ).messages[0]!.content![0]!.toolResult?.content

    expect(
      content('us.meta.llama4-maverick-17b-instruct-v1:0', 'image/png'),
    ).toEqual([{ text: 'screenshot' }])
    expect(content('us.amazon.nova-pro-v1:0', 'image/svg+xml')).toEqual([
      { text: 'screenshot' },
    ])
    expect(
      content('us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'image/png')?.[1],
    ).toMatchObject({ image: { format: 'png' } })
  })

  it('keeps the text of a tool result whose image has a URL source', () => {
    const { messages } = toConverseMessages([
      {
        role: 'tool',
        content: [
          { type: 'text', content: 'screenshot' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/a.png' },
          },
        ],
        toolCallId: 't1',
      },
    ])
    expect(messages[0]!.content![0]!.toolResult?.content).toEqual([
      { text: 'screenshot' },
    ])
  })

  it('throws on a URL image source (Converse needs inline bytes)', () => {
    expect(() =>
      toConverseMessages([
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'url', value: 'https://x/y.png' },
            },
          ],
        },
      ]),
    ).toThrow(/inline|bytes|URL/i)
  })

  it('gives distinct names to multiple document parts in one message', () => {
    const { messages } = toConverseMessages([
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: {
              type: 'data',
              value: btoa('doc1'),
              mimeType: 'application/pdf',
            },
          },
          {
            type: 'document',
            source: {
              type: 'data',
              value: btoa('doc2'),
              mimeType: 'text/plain',
            },
          },
        ],
      },
    ])
    const content = messages[0]!.content!
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const name0 = (content[0] as any).document.name as string
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const name1 = (content[1] as any).document.name as string
    expect(name0).not.toBe(name1)
    expect(name0).toMatch(/document-\d+/)
    expect(name1).toMatch(/document-\d+/)
  })

  it('gives distinct names to document parts across multiple messages', () => {
    const { messages } = toConverseMessages([
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: {
              type: 'data',
              value: btoa('doc1'),
              mimeType: 'application/pdf',
            },
          },
        ],
      },
      {
        role: 'assistant',
        content: 'noted',
      },
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: {
              type: 'data',
              value: btoa('doc2'),
              mimeType: 'text/plain',
            },
          },
        ],
      },
    ])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const name0 = (messages[0]!.content![0] as any).document.name as string
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const name1 = (messages[2]!.content![0] as any).document.name as string
    expect(name0).not.toBe(name1)
  })

  it('marks a tool result with an error, even an empty one, as status error', () => {
    for (const error of ['boom', '']) {
      const { messages } = toConverseMessages([
        { role: 'tool', content: 'failed', toolCallId: 't1', error },
      ])
      expect(messages[0]!.content![0]!.toolResult?.status).toBe('error')
    }
  })
})
