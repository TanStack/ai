import { describe, expect, it } from 'vitest'
import {
  sanitizeJsonArguments,
  sanitizeProviderRequest,
  sanitizeUnicode,
} from '../src/utilities/sanitize-unicode'
import type { SystemPrompt } from '../src/system-prompts'
import type { ModelMessage } from '../src/types'

describe('sanitize-unicode', () => {
  it('strips lone raw high and low surrogates while preserving valid surrogate pairs', () => {
    const validEmoji = '😀'
    expect(sanitizeUnicode(`a\uD800b\uDC00c${validEmoji}`)).toBe(
      `abc${validEmoji}`,
    )
    expect(sanitizeUnicode(`clean-${validEmoji}`)).toBe(`clean-${validEmoji}`)
  })

  it('strips lone escaped surrogates in JSON arguments while preserving valid escaped pairs and clean JSON bytes', () => {
    const cleanJson = '{"a": 1,  "b": "hello 😀 \\u0041"}'
    expect(sanitizeJsonArguments(cleanJson)).toBe(cleanJson)

    const validEscapedPair = '{"emoji":"\\uD83D\\uDE00"}'
    expect(sanitizeJsonArguments(validEscapedPair)).toBe(validEscapedPair)

    const loneEscapedHigh = '{"bad":"hi\\uD800there"}'
    expect(sanitizeJsonArguments(loneEscapedHigh)).toBe('{"bad":"hithere"}')

    const loneEscapedLow = '{"bad":"hi\\uDC00there"}'
    expect(sanitizeJsonArguments(loneEscapedLow)).toBe('{"bad":"hithere"}')

    const invalidJson = '{"bad":"\\uD800'
    expect(sanitizeJsonArguments(invalidJson)).toBe(invalidJson)
  })

  it('returns identical references for clean messages, parts, toolCalls, and systemPrompts', () => {
    const cleanMessages: Array<ModelMessage> = [
      { role: 'user', content: 'Hello 😀' },
      {
        role: 'user',
        content: [{ type: 'text', content: 'Multimodal clean' }],
      },
      {
        role: 'assistant',
        content: 'Calling tool',
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'lookup', arguments: '{"q":"ok"}' },
          },
        ],
      },
    ]
    const cleanPrompts: Array<SystemPrompt> = [
      'Be helpful',
      { content: 'Tagged prompt' },
    ]

    const result = sanitizeProviderRequest(cleanMessages, cleanPrompts)
    expect(result.messages).toBe(cleanMessages)
    expect(result.messages[0]).toBe(cleanMessages[0])
    expect(result.messages[1]).toBe(cleanMessages[1])
    expect(result.messages[1]!.content).toBe(cleanMessages[1]!.content)
    expect(result.messages[2]).toBe(cleanMessages[2])
    expect(result.messages[2]!.toolCalls).toBe(cleanMessages[2]!.toolCalls)
    expect(result.systemPrompts).toBe(cleanPrompts)
    expect(result.systemPrompts![1]).toBe(cleanPrompts[1])
  })

  it('leaves object-shaped tool-call arguments untouched', () => {
    const message: ModelMessage = {
      role: 'assistant',
      content: null,
      toolCalls: [
        {
          id: 'call_obj',
          type: 'function',
          function: {
            name: 'lookup_weather',
            arguments: { location: 'Berlin' } as unknown as string,
          },
        },
      ],
    }
    const result = sanitizeProviderRequest([message], undefined)
    expect(result.messages[0]).toBe(message)
  })

  it('clones only dirty messages/prompts while keeping clean siblings by reference', () => {
    const cleanMsg: ModelMessage = { role: 'user', content: 'Clean' }
    const dirtyMsg: ModelMessage = {
      role: 'assistant',
      content: 'Bad\uD800text',
      toolCalls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'a', arguments: '{"k":"ok"}' },
        },
        {
          id: 'c2',
          type: 'function',
          function: { name: 'b', arguments: '{"k":"x\\uD800y"}' },
        },
      ],
    }
    const cleanPrompt: SystemPrompt = { content: 'Clean prompt' }
    const dirtyPrompt = 'Dirty\uDC00prompt'

    const result = sanitizeProviderRequest(
      [cleanMsg, dirtyMsg],
      [cleanPrompt, dirtyPrompt],
    )
    expect(result.messages[0]).toBe(cleanMsg)
    expect(result.messages[1]).not.toBe(dirtyMsg)
    expect(result.messages[1]!.content).toBe('Badtext')
    expect(result.messages[1]!.toolCalls![0]).toBe(dirtyMsg.toolCalls![0])
    expect(result.messages[1]!.toolCalls![1]!.function.arguments).toBe(
      '{"k":"xy"}',
    )
    expect(result.systemPrompts![0]).toBe(cleanPrompt)
    expect(result.systemPrompts![1]).toBe('Dirtyprompt')
  })
})
