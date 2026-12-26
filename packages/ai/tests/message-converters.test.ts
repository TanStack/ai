import { describe, expect, it } from 'vitest'
import {
  convertMessagesToModelMessages,
  modelMessageToUIMessage,
  modelMessagesToUIMessages,
  normalizeToUIMessage,
  uiMessageToModelMessages,
} from '../src/activities/chat/messages'
import type {
  ContentPart,
  ModelMessage,
  ToolCallPart,
  UIMessage,
} from '../src/types'

describe('Message Converters', () => {
  describe('uiMessageToModelMessages', () => {
    it('keeps the run id and drops the run timings (#1061)', () => {
      const [assistant] = uiMessageToModelMessages({
        id: 'a1',
        role: 'assistant',
        parts: [{ type: 'text', content: 'hi' }],
        metadata: {
          tanstack: { run: { id: 'r1', startedAt: 1, finishedAt: 2 } },
        },
      })

      expect(assistant?.metadata).toEqual({ tanstack: { run: { id: 'r1' } } })
    })

    it('does not inherit assistant id or date for an unowned tool result', () => {
      const result = uiMessageToModelMessages({
        id: 'assistant-1',
        role: 'assistant',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        parts: [
          {
            type: 'tool-result',
            toolCallId: 'call-1',
            content: 'ok',
            state: 'complete',
          },
        ],
      })

      expect(result).toEqual([
        {
          id: 'assistant-1',
          role: 'assistant',
          content: null,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
        {
          role: 'tool',
          content: 'ok',
          toolCallId: 'call-1',
        },
      ])
    })

    it('persists a tool result outcome in TanStack metadata', () => {
      const result = uiMessageToModelMessages({
        id: 'assistant-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-result',
            toolCallId: 'call-1',
            content: '{"error":"User declined tool execution"}',
            state: 'error',
            outcome: 'denied',
          },
        ],
      })

      expect(result).toContainEqual({
        role: 'tool',
        content: '{"error":"User declined tool execution"}',
        toolCallId: 'call-1',
        metadata: { tanstack: { toolResultOutcome: 'denied' } },
      })
    })

    it('should convert simple text message', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [{ type: 'text', content: 'Hello' }],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result).toEqual([
        {
          id: 'msg-1',
          role: 'user',
          content: 'Hello',
        },
      ])
    })

    it('keeps multiple user text parts as parts', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'Hello ' },
          { type: 'text', content: 'world!' },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result).toEqual([
        {
          id: 'msg-1',
          role: 'user',
          content: [
            { type: 'text', content: 'Hello ' },
            { type: 'text', content: 'world!' },
          ],
        },
      ])
    })

    it('drops empty user text parts, which providers reject', () => {
      const result = uiMessageToModelMessages({
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'Hi' },
          { type: 'text', content: '' },
        ],
      })

      expect(result).toEqual([{ id: 'msg-1', role: 'user', content: 'Hi' }])
    })

    it('should convert multimodal message with image to ContentPart array', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'What is in this image?' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/cat.jpg' },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result.length).toBe(1)
      expect(result[0]?.role).toBe('user')
      expect(Array.isArray(result[0]?.content)).toBe(true)

      const contentParts = result[0]?.content as Array<ContentPart>
      expect(contentParts.length).toBe(2)
      expect(contentParts[0]).toEqual({
        type: 'text',
        content: 'What is in this image?',
      })
      expect(contentParts[1]).toEqual({
        type: 'image',
        source: { type: 'url', value: 'https://example.com/cat.jpg' },
      })
    })

    it('should convert multimodal message with audio', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'Transcribe this' },
          {
            type: 'audio',
            source: {
              type: 'data',
              value: 'base64audio',
              mimeType: 'audio/mp3',
            },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      const contentParts = result[0]?.content as Array<ContentPart>
      expect(contentParts[1]).toEqual({
        type: 'audio',
        source: { type: 'data', value: 'base64audio', mimeType: 'audio/mp3' },
      })
    })

    it('should convert multimodal message with video', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'Describe this video' },
          {
            type: 'video',
            source: { type: 'url', value: 'https://example.com/video.mp4' },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      const contentParts = result[0]?.content as Array<ContentPart>
      expect(contentParts[1]).toEqual({
        type: 'video',
        source: { type: 'url', value: 'https://example.com/video.mp4' },
      })
    })

    it('should convert multimodal message with document', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'Summarize this document' },
          {
            type: 'document',
            source: {
              type: 'data',
              value: 'base64pdf',
              mimeType: 'application/pdf',
            },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      const contentParts = result[0]?.content as Array<ContentPart>
      expect(contentParts[1]).toEqual({
        type: 'document',
        source: {
          type: 'data',
          value: 'base64pdf',
          mimeType: 'application/pdf',
        },
      })
    })

    it('should preserve order of text and multimodal parts', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/img1.jpg' },
          },
          { type: 'text', content: 'First image above' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/img2.jpg' },
          },
          { type: 'text', content: 'Second image above' },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      const contentParts = result[0]?.content as Array<ContentPart>
      expect(contentParts.length).toBe(4)
      expect(contentParts[0]?.type).toBe('image')
      expect(contentParts[1]?.type).toBe('text')
      expect(contentParts[2]?.type).toBe('image')
      expect(contentParts[3]?.type).toBe('text')
    })

    it('should preserve thinking parts in conversion', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'thinking', content: 'Let me think...' },
          { type: 'text', content: 'Here is my answer' },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result.length).toBe(1)
      expect(result[0]?.content).toBe('Here is my answer')
      expect(result[0]?.thinking).toEqual([{ content: 'Let me think...' }])
    })

    it('should preserve thinking order around provider-executed tool calls', () => {
      const providerToolMetadata = {
        providerExecuted: true,
        anthropic: {
          serverToolType: 'web_search',
          resultBlockType: 'web_search_tool_result',
          result: [
            {
              type: 'web_search_result',
              title: 'Example result',
              url: 'https://example.com',
              encrypted_content: 'opaque-provider-payload',
            },
          ],
        },
      }
      const uiMessage: UIMessage = {
        id: 'assistant-message',
        role: 'assistant',
        parts: [
          {
            type: 'thinking',
            content: 'First signed thinking block',
            signature: 'signature-1',
          },
          {
            type: 'tool-call',
            id: 'srvtoolu_search',
            name: 'web_search',
            arguments: '{"query":"top AI companies"}',
            state: 'input-complete',
            metadata: providerToolMetadata,
          },
          {
            type: 'thinking',
            content: 'Second signed thinking block',
            signature: 'signature-2',
          },
          {
            type: 'tool-call',
            id: 'toolu_create_block',
            name: 'createBlock',
            arguments: '{"block":{"type":"entity-grid"}}',
            state: 'complete',
            output: { ok: true },
          },
          {
            type: 'tool-result',
            toolCallId: 'toolu_create_block',
            content: '{"ok":true}',
            state: 'complete',
          },
        ],
      }

      const result = convertMessagesToModelMessages([uiMessage])

      expect(result).toEqual([
        {
          id: 'assistant-message',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'srvtoolu_search',
              type: 'function',
              function: {
                name: 'web_search',
                arguments: '{"query":"top AI companies"}',
              },
              metadata: providerToolMetadata,
            },
          ],
          thinking: [
            {
              content: 'First signed thinking block',
              signature: 'signature-1',
            },
          ],
        },
        {
          id: 'assistant-message',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'toolu_create_block',
              type: 'function',
              function: {
                name: 'createBlock',
                arguments: '{"block":{"type":"entity-grid"}}',
              },
            },
          ],
          thinking: [
            {
              content: 'Second signed thinking block',
              signature: 'signature-2',
            },
          ],
        },
        {
          role: 'tool',
          content: '{"ok":true}',
          toolCallId: 'toolu_create_block',
        },
      ])
    })

    it('should keep a trailing signed thinking block after a provider-executed tool', () => {
      const providerToolMetadata = {
        providerExecuted: true,
        anthropic: {
          serverToolType: 'web_search',
          resultBlockType: 'web_search_tool_result',
          result: [{ type: 'web_search_result', url: 'https://example.com' }],
        },
      }
      const uiMessage: UIMessage = {
        id: 'assistant-message',
        role: 'assistant',
        parts: [
          {
            type: 'thinking',
            content: 'First signed thinking block',
            signature: 'signature-1',
          },
          {
            type: 'tool-call',
            id: 'srvtoolu_search',
            name: 'web_search',
            arguments: '{"query":"top AI companies"}',
            state: 'input-complete',
            metadata: providerToolMetadata,
          },
          {
            type: 'thinking',
            content: 'Second signed thinking block',
            signature: 'signature-2',
          },
        ],
      }

      expect(convertMessagesToModelMessages([uiMessage])).toEqual([
        {
          id: 'assistant-message',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'srvtoolu_search',
              type: 'function',
              function: {
                name: 'web_search',
                arguments: '{"query":"top AI companies"}',
              },
              metadata: providerToolMetadata,
            },
          ],
          thinking: [
            {
              content: 'First signed thinking block',
              signature: 'signature-1',
            },
          ],
        },
        {
          id: 'assistant-message',
          role: 'assistant',
          content: null,
          thinking: [
            {
              content: 'Second signed thinking block',
              signature: 'signature-2',
            },
          ],
        },
      ])
    })

    it('should keep local tool calls and results in the same assistant turn', () => {
      const uiMessage: UIMessage = {
        id: 'assistant-message',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'tool-call-a',
            name: 'toolA',
            arguments: '{"value":"a"}',
            state: 'input-complete',
          },
          {
            type: 'thinking',
            content: 'Thinking between local tool calls',
          },
          {
            type: 'tool-call',
            id: 'tool-call-b',
            name: 'toolB',
            arguments: '{"value":"b"}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tool-call-a',
            content: '{"result":"a"}',
            state: 'complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tool-call-b',
            content: '{"result":"b"}',
            state: 'complete',
          },
        ],
      }

      const modelMessages = uiMessageToModelMessages(uiMessage)

      expect(modelMessages).toEqual([
        {
          id: 'assistant-message',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tool-call-a',
              type: 'function',
              function: {
                name: 'toolA',
                arguments: '{"value":"a"}',
              },
            },
            {
              id: 'tool-call-b',
              type: 'function',
              function: {
                name: 'toolB',
                arguments: '{"value":"b"}',
              },
            },
          ],
          thinking: [{ content: 'Thinking between local tool calls' }],
          blockOrder: [
            { type: 'tool-call', id: 'tool-call-a' },
            { type: 'thinking', index: 0 },
            { type: 'tool-call', id: 'tool-call-b' },
          ],
        },
        {
          role: 'tool',
          content: '{"result":"a"}',
          toolCallId: 'tool-call-a',
        },
        {
          role: 'tool',
          content: '{"result":"b"}',
          toolCallId: 'tool-call-b',
        },
      ])

      const roundTripped = modelMessagesToUIMessages(modelMessages)

      expect(roundTripped).toHaveLength(1)
      expect(roundTripped[0]?.parts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'thinking',
            content: 'Thinking between local tool calls',
          }),
          expect.objectContaining({ type: 'tool-call', id: 'tool-call-a' }),
          expect.objectContaining({ type: 'tool-call', id: 'tool-call-b' }),
          expect.objectContaining({
            type: 'tool-result',
            toolCallId: 'tool-call-a',
          }),
          expect.objectContaining({
            type: 'tool-result',
            toolCallId: 'tool-call-b',
          }),
        ]),
      )
    })

    it('should skip system messages', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'system',
        parts: [{ type: 'text', content: 'You are a helpful assistant' }],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result).toEqual([])
    })

    it('should handle text-only message without multimodal parts as string content', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [{ type: 'text', content: 'Just text' }],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should be string, not array
      expect(typeof result[0]?.content).toBe('string')
      expect(result[0]?.content).toBe('Just text')
    })

    it('should handle empty parts array', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result.length).toBe(1)
      expect(result[0]?.content).toBe(null)
    })

    it('should handle multimodal message with only image (no text)', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/cat.jpg' },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(Array.isArray(result[0]?.content)).toBe(true)
      const contentParts = result[0]?.content as Array<ContentPart>
      expect(contentParts.length).toBe(1)
      expect(contentParts[0]?.type).toBe('image')
    })

    it('should include metadata in multimodal parts', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'Analyze' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/cat.jpg' },
            metadata: { detail: 'high' },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      const contentParts = result[0]?.content as Array<ContentPart>
      expect(contentParts[1]).toEqual({
        type: 'image',
        source: { type: 'url', value: 'https://example.com/cat.jpg' },
        metadata: { detail: 'high' },
      })
    })

    it('should handle tool call parts', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'tool-1',
            name: 'getWeather',
            arguments: '{"city": "NYC"}',
            state: 'input-complete',
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result[0]?.toolCalls).toBeDefined()
      expect(result[0]?.toolCalls?.length).toBe(1)
      expect(result[0]?.toolCalls?.[0]).toEqual({
        id: 'tool-1',
        type: 'function',
        function: {
          name: 'getWeather',
          arguments: '{"city": "NYC"}',
        },
      })
    })

    it('should handle tool result parts', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'tool-1',
            name: 'getWeather',
            arguments: '{"city": "NYC"}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tool-1',
            content: '{"temp": 72}',
            state: 'complete',
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should have assistant message (with tool call) + tool result message
      expect(result.length).toBe(2)
      expect(result[0]?.role).toBe('assistant')
      expect(result[0]?.toolCalls?.[0]?.id).toBe('tool-1')
      expect(result[1]?.role).toBe('tool')
      expect(result[1]?.toolCallId).toBe('tool-1')
      expect(result[1]?.content).toBe('{"temp": 72}')
    })

    it('keeps assistant identity off synthetic tool results', () => {
      const uiMessage: UIMessage = {
        id: 'assistant-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Let me check.' },
          {
            type: 'tool-call',
            id: 'tc-explicit',
            name: 'getWeather',
            arguments: '{}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-explicit',
            content: '{}',
            state: 'complete',
          },
          { type: 'text', content: 'I found it.' },
          {
            type: 'tool-call',
            id: 'tc-output',
            name: 'getForecast',
            arguments: '{}',
            state: 'complete',
            output: { temperature: 72 },
          },
          {
            type: 'tool-call',
            id: 'tc-approval',
            name: 'deleteForecast',
            arguments: '{}',
            state: 'approval-responded',
            approval: {
              id: 'approval-tc-approval',
              needsApproval: true,
              approved: false,
            },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result).toHaveLength(5)
      expect(
        result
          .filter((message) => message.role !== 'tool')
          .every((message) => message.id === uiMessage.id),
      ).toBe(true)
      expect(result.map((message) => message.role)).toEqual([
        'assistant',
        'tool',
        'assistant',
        'tool',
        'tool',
      ])
      expect(result.filter((message) => message.role === 'tool')).toEqual([
        expect.objectContaining({
          role: 'tool',
          toolCallId: 'tc-explicit',
        }),
        expect.objectContaining({
          role: 'tool',
          toolCallId: 'tc-output',
        }),
        expect.objectContaining({
          role: 'tool',
          toolCallId: 'tc-approval',
        }),
      ])
      for (const message of result.filter(
        (candidate) =>
          candidate.role === 'tool' && candidate.toolCallId !== 'tc-explicit',
      )) {
        expect(message).not.toHaveProperty('id')
        expect(message).not.toHaveProperty('name')
        expect(message).not.toHaveProperty('createdAt')
      }
    })

    it('should preserve the UI message id on an empty assistant fallback', () => {
      const uiMessage: UIMessage = {
        id: 'assistant-empty',
        role: 'assistant',
        parts: [],
      }

      expect(uiMessageToModelMessages(uiMessage)).toEqual([
        { id: uiMessage.id, role: 'assistant', content: null },
      ])
    })

    it('should preserve interleaving of text, tool calls, and tool results', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Let me check the weather.' },
          {
            type: 'tool-call',
            id: 'tc-1',
            name: 'getWeather',
            arguments: '{"city": "NYC"}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-1',
            content: '{"temp": 72}',
            state: 'complete',
          },
          { type: 'text', content: 'The temperature is 72F.' },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should produce: assistant(text1 + toolCall) → tool(result) → assistant(text2)
      expect(result.length).toBe(3)

      expect(result[0]?.role).toBe('assistant')
      expect(result[0]?.content).toBe('Let me check the weather.')
      expect(result[0]?.toolCalls).toHaveLength(1)
      expect(result[0]?.toolCalls?.[0]?.id).toBe('tc-1')

      expect(result[1]?.role).toBe('tool')
      expect(result[1]?.toolCallId).toBe('tc-1')
      expect(result[1]?.content).toBe('{"temp": 72}')

      expect(result[2]?.role).toBe('assistant')
      expect(result[2]?.content).toBe('The temperature is 72F.')
      expect(result[2]?.toolCalls).toBeUndefined()
    })

    it('should handle multi-round tool flow (text1 -> tool1 -> result1 -> text2 -> tool2 -> result2)', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Let me check our inventory.' },
          {
            type: 'tool-call',
            id: 'tc-get',
            name: 'getGuitars',
            arguments: '',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-get',
            content: '[{"id":7,"name":"Travelin Man"}]',
            state: 'complete',
          },
          {
            type: 'text',
            content: 'I found a great guitar! Let me recommend it.',
          },
          {
            type: 'tool-call',
            id: 'tc-rec',
            name: 'recommendGuitar',
            arguments: '{"id": 7}',
            state: 'input-complete',
            output: { id: 7 },
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-rec',
            content: '{"id":7}',
            state: 'complete',
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should produce:
      // 1. assistant(text1 + getGuitars)
      // 2. tool(getGuitars result)
      // 3. assistant(text2 + recommendGuitar)
      // 4. tool(recommendGuitar result) -- only once, no duplicate
      expect(result.length).toBe(4)

      expect(result[0]?.role).toBe('assistant')
      expect(result[0]?.content).toBe('Let me check our inventory.')
      expect(result[0]?.toolCalls?.[0]?.function.name).toBe('getGuitars')

      expect(result[1]?.role).toBe('tool')
      expect(result[1]?.toolCallId).toBe('tc-get')

      expect(result[2]?.role).toBe('assistant')
      expect(result[2]?.content).toBe(
        'I found a great guitar! Let me recommend it.',
      )
      expect(result[2]?.toolCalls?.[0]?.function.name).toBe('recommendGuitar')

      expect(result[3]?.role).toBe('tool')
      expect(result[3]?.toolCallId).toBe('tc-rec')

      // No duplicate tool result for recommendGuitar (has both output and tool-result)
      const toolMessages = result.filter((m) => m.role === 'tool')
      expect(toolMessages).toHaveLength(2)
    })

    it('should handle tool-call-only segment (no text before tool call)', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'tc-1',
            name: 'getGuitars',
            arguments: '{}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-1',
            content: '[]',
            state: 'complete',
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      expect(result.length).toBe(2)
      expect(result[0]?.role).toBe('assistant')
      expect(result[0]?.content).toBeNull()
      expect(result[0]?.toolCalls).toHaveLength(1)
      expect(result[1]?.role).toBe('tool')
    })
  })

  describe('modelMessageToUIMessage', () => {
    it('should convert simple text ModelMessage', () => {
      const modelMessage: ModelMessage = {
        role: 'user',
        content: 'Hello',
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.role).toBe('user')
      expect(result.parts).toEqual([{ type: 'text', content: 'Hello' }])
      expect(result.id).toBeTruthy()
    })

    it('should use provided id', () => {
      const modelMessage: ModelMessage = {
        role: 'user',
        content: 'Hello',
      }

      const result = modelMessageToUIMessage(modelMessage, 'custom-id')

      expect(result.id).toBe('custom-id')
    })

    it('should preserve message metadata', () => {
      const modelMessage: ModelMessage = {
        role: 'user',
        content: 'Hello',
        metadata: { author: { id: 'user-42' } },
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.metadata).toEqual({ author: { id: 'user-42' } })
    })

    it('should preserve multimodal content parts', () => {
      const modelMessage: ModelMessage = {
        role: 'user',
        content: [
          { type: 'text', content: 'What is this?' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/img.jpg' },
          },
        ],
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.parts).toEqual([
        { type: 'text', content: 'What is this?' },
        {
          type: 'image',
          source: { type: 'url', value: 'https://example.com/img.jpg' },
        },
      ])
    })

    it('should handle tool message', () => {
      const modelMessage: ModelMessage = {
        role: 'tool',
        content: '{"result": "success"}',
        toolCallId: 'tool-1',
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.role).toBe('assistant') // Tool messages become assistant
      expect(result.parts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tool-1',
        content: '{"result": "success"}',
        state: 'complete',
      })
    })

    it('should preserve a tool message error', () => {
      const modelMessage: ModelMessage = {
        role: 'tool',
        content: '{"error":"boom"}',
        toolCallId: 'tool-1',
        error: 'boom',
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.parts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tool-1',
        content: '{"error":"boom"}',
        state: 'error',
        error: 'boom',
      })
    })

    it('should preserve a cancelled tool result outcome', () => {
      const modelMessage: ModelMessage = {
        role: 'tool',
        content: '{"error":"Tool execution cancelled"}',
        toolCallId: 'tool-1',
        metadata: { tanstack: { toolResultOutcome: 'cancelled' } },
      }

      expect(modelMessageToUIMessage(modelMessage).parts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tool-1',
        content: '{"error":"Tool execution cancelled"}',
        state: 'error',
        outcome: 'cancelled',
        metadata: { tanstack: { toolResultOutcome: 'cancelled' } },
      })
    })

    // A persisted or client-sent value is untrusted: only 'cancelled' and
    // 'denied' may turn a result into an error or set `outcome`.
    it.each([null, 'foo', 42])(
      'ignores an invalid persisted toolResultOutcome (%s)',
      (value) => {
        const modelMessage: ModelMessage = {
          role: 'tool',
          content: '{"ok":true}',
          toolCallId: 'tool-1',
          metadata: { tanstack: { toolResultOutcome: value } },
        }

        const part = modelMessageToUIMessage(modelMessage).parts.find(
          (p) => p.type === 'tool-result',
        )
        expect(part).toMatchObject({ state: 'complete' })
        expect(part).not.toHaveProperty('outcome')

        const restored = modelMessagesToUIMessages([
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              {
                id: 'tool-1',
                type: 'function',
                function: { name: 'example', arguments: '{}' },
              },
            ],
          },
          modelMessage,
        ])
        expect(restored[0]?.parts).toContainEqual(
          expect.objectContaining({ type: 'tool-call', state: 'complete' }),
        )
        const restoredPart = restored[0]?.parts.find(
          (p) => p.type === 'tool-result',
        )
        expect(restoredPart).toMatchObject({ state: 'complete' })
        expect(restoredPart).not.toHaveProperty('outcome')
      },
    )

    it('does not infer a tool result outcome from arbitrary content', () => {
      const modelMessage: ModelMessage = {
        role: 'tool',
        content: '{"outcome":"cancelled"}',
        toolCallId: 'tool-1',
      }

      expect(modelMessageToUIMessage(modelMessage).parts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tool-1',
        content: '{"outcome":"cancelled"}',
        state: 'complete',
      })

      const restored = modelMessagesToUIMessages([
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tool-1',
              type: 'function',
              function: { name: 'example', arguments: '{}' },
            },
          ],
        },
        modelMessage,
      ])

      expect(restored[0]?.parts).toContainEqual(
        expect.objectContaining({ type: 'tool-call', state: 'complete' }),
      )
      const restoredToolResult = restored[0]?.parts.find(
        (part) => part.type === 'tool-result',
      )
      expect(restoredToolResult).toMatchObject({
        type: 'tool-result',
        state: 'complete',
      })
      expect(restoredToolResult?.outcome).toBeUndefined()
    })

    it('should convert assistant message with toolCalls and text', () => {
      const modelMessage: ModelMessage = {
        role: 'assistant',
        content: 'Let me check the weather.',
        toolCalls: [
          {
            id: 'tc-1',
            type: 'function',
            function: {
              name: 'getWeather',
              arguments: '{"city": "NYC"}',
            },
          },
        ],
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.role).toBe('assistant')
      expect(result.parts).toEqual([
        { type: 'text', content: 'Let me check the weather.' },
        {
          type: 'tool-call',
          id: 'tc-1',
          name: 'getWeather',
          arguments: '{"city": "NYC"}',
          input: { city: 'NYC' },
          state: 'input-complete',
        },
      ])
    })

    it('should convert assistant thinking into UIMessage parts', () => {
      const modelMessage: ModelMessage = {
        role: 'assistant',
        content: 'Here is my answer.',
        thinking: [
          {
            content: 'Signed thought.',
            signature: 'sig-1',
          },
          {
            content: 'Unsigned thought.',
          },
        ],
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.parts).toEqual([
        {
          type: 'thinking',
          content: 'Signed thought.',
          signature: 'sig-1',
        },
        {
          type: 'thinking',
          content: 'Unsigned thought.',
        },
        { type: 'text', content: 'Here is my answer.' },
      ])
    })

    it('should convert assistant message with toolCalls and null content', () => {
      const modelMessage: ModelMessage = {
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'tc-1',
            type: 'function',
            function: {
              name: 'getWeather',
              arguments: '{"city": "NYC"}',
            },
          },
        ],
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.role).toBe('assistant')
      // Should have only tool-call part, no text part
      expect(result.parts).toEqual([
        {
          type: 'tool-call',
          id: 'tc-1',
          name: 'getWeather',
          arguments: '{"city": "NYC"}',
          input: { city: 'NYC' },
          state: 'input-complete',
        },
      ])
    })

    it('should preserve multimodal content parts (image, audio, video, document)', () => {
      const modelMessage: ModelMessage = {
        role: 'user',
        content: [
          { type: 'text', content: 'What is this?' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/img.jpg' },
          },
          {
            type: 'audio',
            source: {
              type: 'data',
              value: 'base64audio',
              mimeType: 'audio/mp3',
            },
          },
          {
            type: 'video',
            source: { type: 'url', value: 'https://example.com/video.mp4' },
          },
          {
            type: 'document',
            source: {
              type: 'data',
              value: 'base64pdf',
              mimeType: 'application/pdf',
            },
          },
        ],
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.parts.length).toBe(5)
      expect(result.parts[0]).toEqual({
        type: 'text',
        content: 'What is this?',
      })
      expect(result.parts[1]).toEqual({
        type: 'image',
        source: { type: 'url', value: 'https://example.com/img.jpg' },
      })
      expect(result.parts[2]).toEqual({
        type: 'audio',
        source: {
          type: 'data',
          value: 'base64audio',
          mimeType: 'audio/mp3',
        },
      })
      expect(result.parts[3]).toEqual({
        type: 'video',
        source: { type: 'url', value: 'https://example.com/video.mp4' },
      })
      expect(result.parts[4]).toEqual({
        type: 'document',
        source: {
          type: 'data',
          value: 'base64pdf',
          mimeType: 'application/pdf',
        },
      })
    })

    it('should handle null content', () => {
      const modelMessage: ModelMessage = {
        role: 'assistant',
        content: null,
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.role).toBe('assistant')
      expect(result.parts).toEqual([])
    })

    it('should handle empty string content', () => {
      const modelMessage: ModelMessage = {
        role: 'assistant',
        content: '',
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.role).toBe('assistant')
      // Empty string has no text content, so no text part
      expect(result.parts).toEqual([])
    })

    it('should not produce redundant text part for tool messages', () => {
      const modelMessage: ModelMessage = {
        role: 'tool',
        content: '{"temp": 72}',
        toolCallId: 'tool-1',
      }

      const result = modelMessageToUIMessage(modelMessage)

      // Should have only the tool-result part, NOT a text part + tool-result
      const textParts = result.parts.filter((p) => p.type === 'text')
      const toolResultParts = result.parts.filter(
        (p) => p.type === 'tool-result',
      )
      expect(textParts).toHaveLength(0)
      expect(toolResultParts).toHaveLength(1)
      expect(toolResultParts[0]).toEqual({
        type: 'tool-result',
        toolCallId: 'tool-1',
        content: '{"temp": 72}',
        state: 'complete',
      })
    })

    it('normalizes a standalone tool createdAt string on the message and part', () => {
      const source: ModelMessage = {
        role: 'tool',
        content: 'ok',
        toolCallId: 'tool-1',
        createdAt: new Date('2026-08-20T00:00:00.000Z'),
      }
      const modelMessage: ModelMessage = JSON.parse(JSON.stringify(source))

      const result = modelMessageToUIMessage(modelMessage)
      const part = result.parts[0]

      expect(result.createdAt).toEqual(new Date('2026-08-20T00:00:00.000Z'))
      expect(part).toHaveProperty('createdAt', result.createdAt)
      if (part?.type !== 'tool-result')
        throw new Error('expected a tool result')
      expect(part.createdAt).toBe(result.createdAt)
    })

    it('removes an invalid standalone tool createdAt from the message and part', () => {
      const source = {
        role: 'tool',
        content: 'ok',
        toolCallId: 'tool-1',
        createdAt: 'invalid',
      }
      const modelMessage: ModelMessage = JSON.parse(JSON.stringify(source))

      const result = modelMessageToUIMessage(modelMessage)

      expect(result).not.toHaveProperty('createdAt')
      expect(result.parts[0]).not.toHaveProperty('createdAt')
    })

    it('should preserve multimodal content with metadata', () => {
      const modelMessage: ModelMessage = {
        role: 'user',
        content: [
          { type: 'text', content: 'Analyze' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/cat.jpg' },
            metadata: { detail: 'high' },
          },
        ],
      }

      const result = modelMessageToUIMessage(modelMessage)

      expect(result.parts.length).toBe(2)
      expect(result.parts[1]).toEqual({
        type: 'image',
        source: { type: 'url', value: 'https://example.com/cat.jpg' },
        metadata: { detail: 'high' },
      })
    })
  })

  describe('uiMessageToModelMessages - duplicate tool result prevention', () => {
    it('should not create duplicate tool results when tool-call has output AND tool-result exists', () => {
      // This scenario happens when a client tool executes: the UIMessage has both
      // a tool-call part with output AND a tool-result part for the same toolCallId
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'text',
            content: 'Let me recommend a guitar.',
          },
          {
            type: 'tool-call',
            id: 'tc-1',
            name: 'recommendGuitar',
            arguments: '{"id": 7}',
            state: 'input-complete',
            output: { id: 7 },
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-1',
            content: '{"id":7}',
            state: 'complete',
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should have: 1 assistant message + 1 tool result (NOT 2)
      const toolMessages = result.filter((m) => m.role === 'tool')
      expect(toolMessages).toHaveLength(1)
      expect(toolMessages[0]?.toolCallId).toBe('tc-1')
    })

    it('should handle multi-round tool calls without duplicating results', () => {
      // This scenario simulates the full multi-round message:
      // text1 + getGuitars tool call + getGuitars result + text2 + recommendGuitar tool call + recommendGuitar result
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Let me check our inventory.' },
          {
            type: 'tool-call',
            id: 'tc-get',
            name: 'getGuitars',
            arguments: '',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-get',
            content: '[{"id":7,"name":"Travelin Man Guitar"}]',
            state: 'complete',
          },
          { type: 'text', content: 'I found a great guitar!' },
          {
            type: 'tool-call',
            id: 'tc-rec',
            name: 'recommendGuitar',
            arguments: '{"id": 7}',
            state: 'input-complete',
            output: { id: 7 },
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-rec',
            content: '{"id":7}',
            state: 'complete',
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should have exactly 2 tool result messages (one per tool call, no duplicates)
      const toolMessages = result.filter((m) => m.role === 'tool')
      expect(toolMessages).toHaveLength(2)
      expect(toolMessages[0]?.toolCallId).toBe('tc-get')
      expect(toolMessages[1]?.toolCallId).toBe('tc-rec')
    })
  })

  describe('modelMessagesToUIMessages', () => {
    const callThen = (tool: ModelMessage) =>
      modelMessagesToUIMessages([
        {
          id: 'a1',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'act', arguments: '{}' },
            },
          ],
        },
        tool,
      ])[0]?.parts

    it('gives a repeated stored id a free name, and keeps it on a second reload', () => {
      const stored: Array<ModelMessage> = [
        { id: 'm1', role: 'user', content: 'first' },
        { id: 'm1', role: 'assistant', content: 'answer' },
        { id: 'm1', role: 'user', content: 'second' },
        { id: 'm1-2', role: 'assistant', content: 'again' },
      ]

      const reloaded = modelMessagesToUIMessages(stored)
      const twice = modelMessagesToUIMessages(
        convertMessagesToModelMessages(reloaded),
      )

      expect(reloaded.map((m) => m.id)).toEqual([
        'm1',
        'm1-2',
        'm1-3',
        'm1-2-2',
      ])
      expect(twice.map((m) => m.id)).toEqual(['m1', 'm1-2', 'm1-3', 'm1-2-2'])
    })

    it('still merges the later rows of an assistant message whose id was repeated', () => {
      const reloaded = modelMessagesToUIMessages([
        { id: 'm1', role: 'user', content: 'question' },
        { id: 'm1', role: 'assistant', content: 'one' },
        { id: 'm1', role: 'assistant', content: 'two' },
      ])

      expect(reloaded).toEqual([
        {
          id: 'm1',
          role: 'user',
          parts: [{ type: 'text', content: 'question' }],
        },
        {
          id: 'm1-2',
          role: 'assistant',
          parts: [
            { type: 'text', content: 'one' },
            { type: 'text', content: 'two' },
          ],
        },
      ])
    })

    it('restores a denial reply as a denied call that has not run', () => {
      const parts = callThen({
        role: 'tool',
        toolCallId: 'call_1',
        content: '{"approved":false,"message":"User denied this action"}',
        metadata: { tanstack: { toolResultOutcome: 'denied' } },
      })

      expect(parts).toEqual([
        {
          type: 'tool-call',
          id: 'call_1',
          name: 'act',
          arguments: '{}',
          input: {},
          state: 'approval-responded',
          approval: {
            id: 'approval_call_1',
            needsApproval: true,
            approved: false,
          },
        },
      ])
    })

    it('keeps an approval reply whose call the store lost, as a result', () => {
      const parts = callThen({
        role: 'tool',
        toolCallId: 'call_2',
        content: '{}',
        metadata: { tanstack: { toolResultKind: 'approval' } },
      })

      expect(parts?.map((part) => part.type)).toEqual([
        'tool-call',
        'tool-result',
      ])
      expect(parts?.[1]).toMatchObject({ toolCallId: 'call_2', content: '{}' })
    })

    it('rebuilds the approval of a call from its stored tool row', () => {
      const approved = callThen({
        role: 'tool',
        toolCallId: 'call_1',
        content: 'done',
        metadata: {
          tanstack: {
            toolResultKind: 'text',
            approval: { id: 'approval_call_1', approved: true },
          },
        },
      })
      const cancelled = callThen({
        role: 'tool',
        toolCallId: 'call_1',
        content: '{"error":"Tool execution cancelled"}',
        error: 'Tool execution cancelled',
        metadata: {
          tanstack: {
            toolResultOutcome: 'cancelled',
            approval: { id: 'approval_call_1' },
          },
        },
      })

      expect(approved?.[0]).toMatchObject({
        approval: {
          id: 'approval_call_1',
          needsApproval: true,
          approved: true,
        },
      })
      expect(cancelled?.[0]).toMatchObject({
        approval: { id: 'approval_call_1', needsApproval: true },
      })
      expect(cancelled?.[0]).not.toHaveProperty('approval.approved')
    })

    it('restores an approval reply as an approved call that has not run', () => {
      const parts = callThen({
        role: 'tool',
        toolCallId: 'call_1',
        content: '{}',
        metadata: { tanstack: { toolResultKind: 'approval' } },
      })

      expect(parts).toEqual([
        {
          type: 'tool-call',
          id: 'call_1',
          name: 'act',
          arguments: '{}',
          input: {},
          state: 'approval-responded',
          approval: {
            id: 'approval_call_1',
            needsApproval: true,
            approved: true,
          },
        },
      ])
    })

    it('keeps a tool value with pendingExecution as the output', () => {
      const parts = callThen({
        role: 'tool',
        toolCallId: 'call_1',
        content: '{"pendingExecution":true}',
      })

      expect(parts).toEqual([
        {
          type: 'tool-call',
          id: 'call_1',
          name: 'act',
          arguments: '{}',
          input: {},
          state: 'complete',
          output: { pendingExecution: true },
        },
        {
          type: 'tool-result',
          toolCallId: 'call_1',
          content: '{"pendingExecution":true}',
          state: 'complete',
        },
      ])
    })

    it('drops an assistant answer that is only whitespace', () => {
      const reloaded = modelMessagesToUIMessages([
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: ' \t ' },
      ])

      expect(reloaded.map((message) => message.role)).toEqual(['user'])
    })

    it('keeps a whitespace-only assistant answer that stopped with an error', () => {
      const reloaded = modelMessagesToUIMessages([
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: '\n',
          metadata: { tanstack: { stopReason: 'error' } },
        },
      ])

      expect(reloaded).toHaveLength(2)
      expect(reloaded[1]).toMatchObject({
        role: 'assistant',
        metadata: { tanstack: { stopReason: 'error' } },
      })
    })

    it('preserves per-tool identity and metadata across a multi-tool round-trip', () => {
      const original: Array<ModelMessage> = [
        {
          id: 'a1',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'c1',
              type: 'function',
              function: { name: 'one', arguments: '{}' },
            },
            {
              id: 'c2',
              type: 'function',
              function: { name: 'two', arguments: '{}' },
            },
          ],
        },
        {
          id: 'r1',
          name: 'one',
          role: 'tool',
          toolCallId: 'c1',
          content: '1',
          metadata: { n: 1 },
          createdAt: new Date('2026-08-20T00:00:00Z'),
        },
        {
          id: 'r2',
          name: 'two',
          role: 'tool',
          toolCallId: 'c2',
          content: '2',
          metadata: { n: 2 },
          createdAt: new Date('2026-08-20T00:00:01Z'),
        },
      ]
      const ui = modelMessagesToUIMessages(original)
      const results = ui
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'tool-result')
      expect(results).toMatchObject([
        { id: 'r1', name: 'one', metadata: { n: 1 } },
        { id: 'r2', name: 'two', metadata: { n: 2 } },
      ])
      const roundTripped = ui.flatMap(uiMessageToModelMessages)
      const toolResults = roundTripped.filter(
        (message) => message.role === 'tool',
      )
      expect(toolResults).toMatchObject([
        {
          id: 'r1',
          name: 'one',
          toolCallId: 'c1',
          content: '1',
          metadata: { n: 1 },
          createdAt: new Date('2026-08-20T00:00:00Z'),
        },
        {
          id: 'r2',
          name: 'two',
          toolCallId: 'c2',
          content: '2',
          metadata: { n: 2 },
          createdAt: new Date('2026-08-20T00:00:01Z'),
        },
      ])
    })
    it('should convert simple user + assistant conversation', () => {
      const modelMessages: Array<ModelMessage> = [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
      ]

      const result = modelMessagesToUIMessages(modelMessages)

      expect(result.length).toBe(2)
      expect(result[0]?.role).toBe('user')
      expect(result[0]?.parts).toEqual([{ type: 'text', content: 'Hello' }])
      expect(result[1]?.role).toBe('assistant')
      expect(result[1]?.parts).toEqual([{ type: 'text', content: 'Hi there!' }])
    })

    it('should merge tool result into preceding assistant message', () => {
      const modelMessages: Array<ModelMessage> = [
        {
          role: 'assistant',
          content: 'Let me check.',
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
            },
          ],
        },
        {
          role: 'tool',
          content: '{"temp": 72}',
          toolCallId: 'tc-1',
        },
      ]

      const result = modelMessagesToUIMessages(modelMessages)

      // Tool result should be merged into the assistant message
      expect(result.length).toBe(1)
      expect(result[0]?.role).toBe('assistant')
      expect(result[0]?.parts).toEqual([
        { type: 'text', content: 'Let me check.' },
        {
          type: 'tool-call',
          id: 'tc-1',
          name: 'getWeather',
          arguments: '{"city":"NYC"}',
          input: { city: 'NYC' },
          state: 'complete',
          output: { temp: 72 },
        },
        {
          type: 'tool-result',
          toolCallId: 'tc-1',
          content: '{"temp": 72}',
          state: 'complete',
        },
      ])
    })

    it('should restore a cancelled tool result and its call as errors', () => {
      const result = modelMessagesToUIMessages([
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'deleteData', arguments: '{}' },
            },
          ],
        },
        {
          role: 'tool',
          content: '{"error":"Tool execution cancelled"}',
          toolCallId: 'tc-1',
          metadata: { tanstack: { toolResultOutcome: 'cancelled' } },
        },
      ])

      const parts = result[0]?.parts ?? []
      expect(parts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'tool-call', state: 'error' }),
          expect.objectContaining({
            type: 'tool-result',
            state: 'error',
            outcome: 'cancelled',
          }),
        ]),
      )
    })

    it('should handle multi-round tool flow with proper merging', () => {
      const modelMessages: Array<ModelMessage> = [
        {
          role: 'assistant',
          content: 'Checking inventory.',
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getGuitars', arguments: '' },
            },
          ],
        },
        {
          role: 'tool',
          content: '[{"id":7}]',
          toolCallId: 'tc-1',
        },
        {
          role: 'assistant',
          content: 'Found one! Recommending.',
          toolCalls: [
            {
              id: 'tc-2',
              type: 'function',
              function: { name: 'recommend', arguments: '{"id":7}' },
            },
          ],
        },
        {
          role: 'tool',
          content: '{"recommended":true}',
          toolCallId: 'tc-2',
        },
      ]

      const result = modelMessagesToUIMessages(modelMessages)

      // Each assistant message should have its tool result merged in
      expect(result.length).toBe(2)

      expect(result[0]?.parts).toEqual([
        { type: 'text', content: 'Checking inventory.' },
        {
          type: 'tool-call',
          id: 'tc-1',
          name: 'getGuitars',
          arguments: '',
          state: 'complete',
          output: [{ id: 7 }],
        },
        {
          type: 'tool-result',
          toolCallId: 'tc-1',
          content: '[{"id":7}]',
          state: 'complete',
        },
      ])

      expect(result[1]?.parts).toEqual([
        { type: 'text', content: 'Found one! Recommending.' },
        {
          type: 'tool-call',
          id: 'tc-2',
          name: 'recommend',
          arguments: '{"id":7}',
          input: { id: 7 },
          state: 'complete',
          output: { recommended: true },
        },
        {
          type: 'tool-result',
          toolCallId: 'tc-2',
          content: '{"recommended":true}',
          state: 'complete',
        },
      ])
    })

    it('should create standalone message for orphan tool result', () => {
      const modelMessages: Array<ModelMessage> = [
        {
          role: 'tool',
          content: '{"result": "orphan"}',
          toolCallId: 'tc-1',
        },
      ]

      const result = modelMessagesToUIMessages(modelMessages)

      expect(result.length).toBe(1)
      expect(result[0]?.role).toBe('assistant')
      expect(result[0]?.parts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tc-1',
        content: '{"result": "orphan"}',
        state: 'complete',
      })
    })

    it('should not merge tool result across user messages', () => {
      const modelMessages: Array<ModelMessage> = [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' },
        { role: 'user', content: 'Another question' },
        {
          role: 'tool',
          content: '{"result": "orphan"}',
          toolCallId: 'tc-1',
        },
      ]

      const result = modelMessagesToUIMessages(modelMessages)

      // Tool result should NOT merge into the assistant message (user message in between)
      expect(result.length).toBe(4)
      expect(result[3]?.role).toBe('assistant')
      expect(result[3]?.parts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tc-1',
        content: '{"result": "orphan"}',
        state: 'complete',
      })
    })

    it('should handle complex interleaved conversation', () => {
      const modelMessages: Array<ModelMessage> = [
        { role: 'user', content: 'Check the weather' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
            },
          ],
        },
        { role: 'tool', content: '{"temp":72}', toolCallId: 'tc-1' },
        { role: 'assistant', content: 'The temperature is 72F.' },
      ]

      const result = modelMessagesToUIMessages(modelMessages)

      expect(result.length).toBe(3)
      expect(result[0]?.role).toBe('user')

      // Assistant with tool call + merged tool result
      expect(result[1]?.role).toBe('assistant')
      const assistantParts = result[1]?.parts || []
      expect(assistantParts).toContainEqual({
        type: 'tool-call',
        id: 'tc-1',
        name: 'getWeather',
        arguments: '{"city":"NYC"}',
        input: { city: 'NYC' },
        state: 'complete',
        output: { temp: 72 },
      })
      expect(assistantParts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tc-1',
        content: '{"temp":72}',
        state: 'complete',
      })

      // Final assistant text
      expect(result[2]?.role).toBe('assistant')
      expect(result[2]?.parts).toEqual([
        { type: 'text', content: 'The temperature is 72F.' },
      ])
    })
  })

  describe('convertMessagesToModelMessages', () => {
    it('should pass through ModelMessages unchanged', () => {
      const messages: Array<ModelMessage> = [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
      ]

      const result = convertMessagesToModelMessages(messages)

      expect(result).toEqual(messages)
    })

    it('should convert UIMessages to ModelMessages', () => {
      const messages: Array<UIMessage> = [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Hello' }],
        },
      ]

      const result = convertMessagesToModelMessages(messages)

      expect(result).toEqual([{ id: 'msg-1', role: 'user', content: 'Hello' }])
    })

    it('preserves an explicit model message createdAt over metadata', () => {
      const createdAt = new Date('2026-08-21T00:00:00.000Z')
      const model = convertMessagesToModelMessages([
        {
          id: 'u1',
          role: 'user',
          content: 'hi',
          createdAt,
          metadata: {
            tanstack: { createdAt: '2026-08-20T00:00:00.000Z' },
          },
        },
      ])

      expect(model[0]?.createdAt).toBe(createdAt)
    })

    it('ignores an invalid metadata.tanstack.createdAt', () => {
      const model = convertMessagesToModelMessages([
        {
          id: 'u1',
          role: 'user',
          content: 'hi',
          metadata: { tanstack: { createdAt: 'not-a-date' } },
        },
      ])

      expect(model[0]).not.toHaveProperty('createdAt')
    })

    it('restores a valid metadata.tanstack.createdAt when the field is absent', () => {
      const result = convertMessagesToModelMessages([
        {
          id: 'u1',
          role: 'user',
          content: 'hi',
          metadata: { tanstack: { createdAt: '2026-08-20T00:00:00.000Z' } },
        },
      ])
      expect(result[0]?.createdAt).toEqual(new Date('2026-08-20T00:00:00.000Z'))
    })

    it('preserves tool identity when tool-result ownership metadata is an array', () => {
      const createdAt = new Date('2026-08-20T00:00:00.000Z')
      const result = convertMessagesToModelMessages([
        {
          id: 'result-1',
          role: 'tool',
          toolCallId: 'call-1',
          content: 'ok',
          createdAt,
          metadata: { tanstack: { toolResult: [] } },
        },
      ])

      expect(result[0]).toMatchObject({ id: 'result-1', createdAt })
    })

    it.each([
      [{ type: 'text', content: 1 }],
      { type: 'text', content: 'owned' },
    ])(
      'preserves inbound tool fields when ownership content is malformed',
      (ownedContent) => {
        const createdAt = new Date('2026-08-20T00:00:00.000Z')
        const message: ModelMessage = {
          id: 'safe-result',
          role: 'tool',
          toolCallId: 'call-1',
          content: 'safe content',
          createdAt,
        }
        Object.assign(message, {
          metadata: { tanstack: { toolResult: { content: ownedContent } } },
        })

        const result = convertMessagesToModelMessages([message])

        expect(result[0]).toMatchObject({
          id: 'safe-result',
          content: 'safe content',
          createdAt,
        })
      },
    )

    it('preserves null tool-call metadata across UI to model conversion', () => {
      const result = uiMessageToModelMessages({
        id: 'assistant-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'call-1',
            name: 'lookup',
            arguments: '{}',
            state: 'input-complete',
            metadata: null,
          },
        ],
      })

      expect(result[0]).toHaveProperty('toolCalls.0.metadata', null)
    })

    it('coerces a JSON-revived createdAt string into a Date', () => {
      const iso = '2026-08-21T00:00:00.000Z'
      const message: ModelMessage = {
        id: 'u1',
        role: 'user',
        content: 'hi',
        createdAt: new Date(iso),
      }
      Object.assign(message, {
        createdAt: JSON.parse(JSON.stringify(message.createdAt)),
      })
      expect(typeof message.createdAt).toBe('string')

      const model = convertMessagesToModelMessages([message])
      expect(model[0]?.createdAt).toEqual(new Date(iso))
    })

    it('drops an invalid createdAt string on the model message', () => {
      const message: ModelMessage = {
        id: 'u1',
        role: 'user',
        content: 'hi',
      }
      Object.assign(message, { createdAt: 'not-a-date' })

      const model = convertMessagesToModelMessages([message])
      expect(model[0]).not.toHaveProperty('createdAt')
    })

    it('should preserve message metadata from UIMessages', () => {
      const messages: Array<UIMessage> = [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Hello' }],
          metadata: { author: { id: 'user-42' } },
        },
      ]

      const result = convertMessagesToModelMessages(messages)

      expect(result).toEqual([
        {
          id: 'msg-1',
          role: 'user',
          content: 'Hello',
          metadata: { author: { id: 'user-42' } },
        },
      ])
    })

    it('should handle mixed UIMessage and ModelMessage array', () => {
      const messages: Array<UIMessage | ModelMessage> = [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Hello' }],
        },
        { role: 'assistant', content: 'Hi there!' },
      ]

      const result = convertMessagesToModelMessages(messages)

      expect(result).toEqual([
        { id: 'msg-1', role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
      ])
    })

    it('should handle empty array', () => {
      const result = convertMessagesToModelMessages([])
      expect(result).toEqual([])
    })
  })

  describe('normalizeToUIMessage', () => {
    it('should pass through UIMessage with existing id and createdAt', () => {
      const date = new Date('2025-01-01')
      const message: UIMessage = {
        id: 'existing-id',
        role: 'user',
        parts: [{ type: 'text', content: 'Hello' }],
        createdAt: date,
      }

      const result = normalizeToUIMessage(message, () => 'generated-id')

      expect(result.id).toBe('existing-id')
      expect(result.createdAt).toBe(date)
      expect(result.parts).toEqual([{ type: 'text', content: 'Hello' }])
    })

    it('should generate id for UIMessage without id', () => {
      const message = {
        id: '',
        role: 'user' as const,
        parts: [{ type: 'text' as const, content: 'Hello' }],
      }

      const result = normalizeToUIMessage(message, () => 'generated-id')

      expect(result.id).toBe('generated-id')
      expect(result.createdAt).toBeTruthy()
    })

    it('should convert ModelMessage to UIMessage', () => {
      const message: ModelMessage = {
        role: 'user',
        content: 'Hello',
      }

      const result = normalizeToUIMessage(message, () => 'generated-id')

      expect(result.id).toBe('generated-id')
      expect(result.role).toBe('user')
      expect(result.parts).toEqual([{ type: 'text', content: 'Hello' }])
      expect(result.createdAt).toBeTruthy()
    })

    it('should preserve createdAt when converting a ModelMessage', () => {
      const createdAt = new Date('2025-01-01')
      const message: ModelMessage = {
        role: 'user',
        content: 'Hello',
        createdAt,
      }

      const result = normalizeToUIMessage(message, () => 'generated-id')

      expect(result.createdAt).toBe(createdAt)
    })
  })

  describe('Round-trip symmetry: UI -> Model -> UI', () => {
    it('keeps a JSON-text string tool output as a string', () => {
      const original: UIMessage = {
        id: 'a1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'tc1',
            name: 'read_code',
            arguments: '{}',
            state: 'input-complete',
            output: '42',
          },
        ],
      }

      const [reloaded] = modelMessagesToUIMessages(
        uiMessageToModelMessages(original),
      )

      expect(
        reloaded?.parts.find((part) => part.type === 'tool-call'),
      ).toMatchObject({ output: '42' })
    })

    it('should round-trip simple text user message', () => {
      const createdAt = new Date('2025-01-01')
      const original: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [{ type: 'text', content: 'Hello world' }],
        createdAt,
      }

      const modelMessages = uiMessageToModelMessages(original)
      const uiMessages = modelMessagesToUIMessages(modelMessages)

      expect(uiMessages.length).toBe(1)
      expect(uiMessages[0]?.role).toBe(original.role)
      expect(uiMessages[0]?.parts).toEqual(original.parts)
      expect(uiMessages[0]?.createdAt).toBe(createdAt)
    })

    it('should preserve createdAt for assistant segments and tool results', () => {
      const createdAt = new Date('2025-01-01')
      const original: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Checking inventory.' },
          {
            type: 'tool-call',
            id: 'tc-1',
            name: 'getInventory',
            arguments: '{}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-1',
            content: '{"ok":true}',
            state: 'complete',
          },
        ],
        createdAt,
      }

      const modelMessages = uiMessageToModelMessages(original)

      expect(modelMessages).toEqual([
        {
          id: 'msg-1',
          role: 'assistant',
          content: 'Checking inventory.',
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getInventory', arguments: '{}' },
            },
          ],
          createdAt,
        },
        {
          role: 'tool',
          content: '{"ok":true}',
          toolCallId: 'tc-1',
        },
      ])

      const uiMessages = modelMessagesToUIMessages(modelMessages)
      expect(uiMessages).toHaveLength(1)
      expect(uiMessages[0]?.createdAt).toBe(createdAt)
    })

    it('should round-trip assistant with tool-call + tool-result', () => {
      const original: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Let me check.' },
          {
            type: 'tool-call',
            id: 'tc-1',
            name: 'getWeather',
            arguments: '{"city":"NYC"}',
            input: { city: 'NYC' },
            state: 'complete',
            output: { temp: 72 },
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-1',
            content: '{"temp": 72}',
            state: 'complete',
          },
        ],
      }

      const modelMessages = uiMessageToModelMessages(original)
      const uiMessages = modelMessagesToUIMessages(modelMessages)

      // Should produce a single assistant UIMessage with all parts merged back
      expect(uiMessages.length).toBe(1)
      expect(uiMessages[0]?.role).toBe('assistant')
      expect(uiMessages[0]?.parts).toEqual(original.parts)
    })

    it('should round-trip multimodal user message with image', () => {
      const original: UIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', content: 'What is this?' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/img.jpg' },
          },
        ],
      }

      const modelMessages = uiMessageToModelMessages(original)
      const uiMessages = modelMessagesToUIMessages(modelMessages)

      expect(uiMessages.length).toBe(1)
      expect(uiMessages[0]?.role).toBe('user')
      expect(uiMessages[0]?.parts).toEqual(original.parts)
    })

    it('should round-trip multi-round tool flow', () => {
      const original: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Checking inventory.' },
          {
            type: 'tool-call',
            id: 'tc-1',
            name: 'getGuitars',
            arguments: '',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-1',
            content: '[{"id":7}]',
            state: 'complete',
          },
          { type: 'text', content: 'Found one!' },
          {
            type: 'tool-call',
            id: 'tc-2',
            name: 'recommend',
            arguments: '{"id":7}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-2',
            content: '{"recommended":true}',
            state: 'complete',
          },
        ],
      }

      const modelMessages = uiMessageToModelMessages(original)
      const uiMessages = modelMessagesToUIMessages(modelMessages)

      // The segments share the original UI message id and should merge back.
      expect(uiMessages).toHaveLength(1)
      expect(uiMessages[0]?.id).toBe(original.id)
      expect(uiMessages[0]?.parts).toEqual([
        { type: 'text', content: 'Checking inventory.' },
        {
          type: 'tool-call',
          id: 'tc-1',
          name: 'getGuitars',
          arguments: '',
          state: 'complete',
          output: [{ id: 7 }],
        },
        {
          type: 'tool-result',
          toolCallId: 'tc-1',
          content: '[{"id":7}]',
          state: 'complete',
        },
        { type: 'text', content: 'Found one!' },
        {
          type: 'tool-call',
          id: 'tc-2',
          name: 'recommend',
          arguments: '{"id":7}',
          input: { id: 7 },
          state: 'complete',
          output: { recommended: true },
        },
        {
          type: 'tool-result',
          toolCallId: 'tc-2',
          content: '{"recommended":true}',
          state: 'complete',
        },
      ])
    })

    it('round-trips name, metadata, tool error, and ui-resource parts', () => {
      const uiResource = {
        type: 'ui-resource' as const,
        resource: {
          uri: 'ui://widget/todos',
          mimeType: 'text/html',
          text: '<div>todos</div>',
        },
        toolCallId: 'tc-1',
        toolName: 'getTodos',
      }
      const original: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        name: 'Ada',
        metadata: { author: { id: 'user-42' } },
        parts: [
          { type: 'text', content: 'Checking.' },
          {
            type: 'tool-call',
            id: 'tc-1',
            name: 'getTodos',
            arguments: '{}',
            state: 'input-complete',
          },
          {
            type: 'tool-result',
            toolCallId: 'tc-1',
            content: '{"error":"boom"}',
            state: 'error',
            error: 'boom',
          },
          uiResource,
        ],
      }

      const modelMessages = uiMessageToModelMessages(original)
      expect(
        modelMessages.find((msg) => msg.role === 'assistant'),
      ).toMatchObject({
        name: 'Ada',
        metadata: {
          author: { id: 'user-42' },
          tanstack: { uiResources: [uiResource] },
        },
      })
      expect(modelMessages.find((msg) => msg.role === 'tool')).toMatchObject({
        error: 'boom',
      })
      expect(
        modelMessages.find((msg) => msg.role === 'tool'),
      ).not.toHaveProperty('metadata')

      const uiMessages = modelMessagesToUIMessages(modelMessages)
      expect(uiMessages).toHaveLength(1)
      expect(uiMessages[0]?.name).toBe('Ada')
      expect(uiMessages[0]?.metadata).toMatchObject({
        author: { id: 'user-42' },
      })
      expect(uiMessages[0]?.parts).toContainEqual(uiResource)
      expect(uiMessages[0]?.parts).toContainEqual({
        type: 'tool-result',
        toolCallId: 'tc-1',
        content: '{"error":"boom"}',
        state: 'error',
        error: 'boom',
      })
    })
  })

  describe('Round-trip symmetry: Model -> UI -> Model', () => {
    it('should round-trip simple text messages', () => {
      const original: Array<ModelMessage> = [
        { id: 'user-1', role: 'user', content: 'Hello' },
        { id: 'assistant-1', role: 'assistant', content: 'Hi there!' },
      ]

      const uiMessages = modelMessagesToUIMessages(original)
      const modelMessages = convertMessagesToModelMessages(uiMessages)

      expect(modelMessages).toEqual(original)
    })

    it('should round-trip assistant with toolCalls + tool result', () => {
      const original: Array<ModelMessage> = [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Let me check.',
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
            },
          ],
        },
        {
          role: 'tool',
          content: '{"temp": 72}',
          toolCallId: 'tc-1',
        },
      ]

      const uiMessages = modelMessagesToUIMessages(original)
      const modelMessages = convertMessagesToModelMessages(uiMessages)

      expect(modelMessages).toEqual(original)
    })

    it('should round-trip multimodal content array', () => {
      const original: Array<ModelMessage> = [
        {
          id: 'user-1',
          role: 'user',
          content: [
            { type: 'text', content: 'What is this?' },
            {
              type: 'image',
              source: { type: 'url', value: 'https://example.com/img.jpg' },
            },
          ],
        },
      ]

      const uiMessages = modelMessagesToUIMessages(original)
      const modelMessages = convertMessagesToModelMessages(uiMessages)

      expect(modelMessages).toEqual(original)
    })

    it('should round-trip multi-round tool conversation', () => {
      const original: Array<ModelMessage> = [
        { id: 'user-1', role: 'user', content: 'Check guitars' },
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Checking.',
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getGuitars', arguments: '' },
            },
          ],
        },
        {
          role: 'tool',
          content: '[{"id":7}]',
          toolCallId: 'tc-1',
        },
        {
          id: 'assistant-2',
          role: 'assistant',
          content: 'Found one!',
          toolCalls: [
            {
              id: 'tc-2',
              type: 'function',
              function: { name: 'recommend', arguments: '{"id":7}' },
            },
          ],
        },
        {
          role: 'tool',
          content: '{"recommended":true}',
          toolCallId: 'tc-2',
        },
        {
          id: 'assistant-3',
          role: 'assistant',
          content: 'Here is my recommendation.',
        },
      ]

      const uiMessages = modelMessagesToUIMessages(original)
      const modelMessages = convertMessagesToModelMessages(uiMessages)

      expect(modelMessages).toEqual(original)
    })

    it('should round-trip assistant with null content and toolCalls', () => {
      const original: Array<ModelMessage> = [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'getWeather', arguments: '{}' },
            },
          ],
        },
        {
          role: 'tool',
          content: '{"temp":72}',
          toolCallId: 'tc-1',
        },
      ]

      const uiMessages = modelMessagesToUIMessages(original)
      const modelMessages = convertMessagesToModelMessages(uiMessages)

      expect(modelMessages).toEqual(original)
    })

    it('round-trips ModelMessage name and ui-resource metadata', () => {
      const uiResource = {
        type: 'ui-resource' as const,
        resource: {
          uri: 'ui://widget/todos',
          mimeType: 'text/html',
          text: '<div>todos</div>',
        },
        toolCallId: 'tc-1',
        toolName: 'getTodos',
      }
      const original: Array<ModelMessage> = [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'here',
          name: 'Ada',
          metadata: { tanstack: { uiResources: [uiResource] } },
        },
      ]

      const uiMessages = modelMessagesToUIMessages(original)
      const modelMessages = convertMessagesToModelMessages(uiMessages)

      expect(modelMessages).toEqual(original)
    })
  })

  describe('uiMessageToModelMessages - approval response handling', () => {
    it('should emit pendingExecution marker for approved client tool', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Let me delete that for you.' },
          {
            type: 'tool-call',
            id: 'call_123',
            name: 'delete_local_data',
            arguments: '{"key":"myKey"}',
            state: 'approval-responded',
            approval: {
              id: 'approval_call_123',
              needsApproval: true,
              approved: true,
            },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should produce: assistant message with text + toolCall, then a tool result
      expect(result.length).toBeGreaterThanOrEqual(2)

      // The assistant message should include the tool call
      const assistantMsg = result.find(
        (m) => m.role === 'assistant' && m.toolCalls,
      )
      expect(assistantMsg).toBeDefined()
      expect(assistantMsg!.toolCalls).toHaveLength(1)
      expect(assistantMsg!.toolCalls![0]!.id).toBe('call_123')

      // The tool result message should have pendingExecution marker
      const toolMsg = result.find(
        (m) => m.role === 'tool' && m.toolCallId === 'call_123',
      )
      expect(toolMsg).toBeDefined()
      const content = JSON.parse(toolMsg!.content as string)
      expect(content.approved).toBe(true)
      expect(content.pendingExecution).toBe(true)
      expect(toolMsg!.metadata).toEqual({
        tanstack: { toolResultKind: 'approval' },
      })
    })

    it('should emit concrete output instead of pendingExecution when tool-call has both output and approval', () => {
      // After approval + execution, the part retains both `output` and `approval`.
      // Output should take priority — otherwise the tool replays as pendingExecution.
      const toolOutput = { result: 'file deleted successfully' }
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'call_789',
            name: 'delete_local_data',
            arguments: '{"key":"myKey"}',
            state: 'approval-responded',
            approval: {
              id: 'approval_call_789',
              needsApproval: true,
              approved: true,
            },
            output: toolOutput,
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      // Should produce a tool result with the concrete output,
      // NOT a pendingExecution marker
      const toolMsg = result.find(
        (m) => m.role === 'tool' && m.toolCallId === 'call_789',
      )
      expect(toolMsg).toBeDefined()
      const content = JSON.parse(toolMsg!.content as string)
      expect(content).toEqual(toolOutput)
      expect(content.pendingExecution).toBeUndefined()
    })

    it('should emit declined message for denied client tool without pendingExecution', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'call_456',
            name: 'delete_local_data',
            arguments: '{"key":"myKey"}',
            state: 'approval-responded',
            approval: {
              id: 'approval_call_456',
              needsApproval: true,
              approved: false,
            },
          },
        ],
      }

      const result = uiMessageToModelMessages(uiMessage)

      const toolMsg = result.find(
        (m) => m.role === 'tool' && m.toolCallId === 'call_456',
      )
      expect(toolMsg).toBeDefined()
      const content = JSON.parse(toolMsg!.content as string)
      expect(content.approved).toBe(false)
      expect(content.pendingExecution).toBeUndefined()
      expect(content.message).toBe('User denied this action')
      expect(toolMsg?.metadata).toEqual({
        tanstack: { toolResultOutcome: 'denied' },
      })
    })
  })

  describe('uiMessageToModelMessages — structured-output round-trip', () => {
    it('emits a complete structured-output part as assistant text content using `raw`', () => {
      // The multi-turn coherence promise: when an assistant turn carries a
      // completed structured-output part, the next LLM call must see that
      // turn's `raw` JSON as the assistant content so the model can
      // self-reference. `raw` is the source of truth.
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'structured-output',
            status: 'complete',
            raw: '{"title":"Cheese Toast","servings":2}',
            data: { title: 'Cheese Toast', servings: 2 },
            partial: { title: 'Cheese Toast', servings: 2 },
          },
        ],
      }
      const result = uiMessageToModelMessages(uiMessage)
      expect(result).toHaveLength(1)
      expect(result[0]!.role).toBe('assistant')
      expect(result[0]!.content).toBe('{"title":"Cheese Toast","servings":2}')
      expect(result[0]!.structuredOutput).toEqual(uiMessage.parts[0])
      expect(modelMessagesToUIMessages(result)[0]!.parts).toEqual(
        uiMessage.parts,
      )
    })

    it('falls back to JSON.stringify(data) when complete but raw is empty', () => {
      // Terminal-only completes (no streamed deltas) leave the part with an
      // empty `raw` if `completeStructuredOutputPart`'s defensive stringify
      // also failed — but if `data` itself is serializable, the converter
      // synthesizes a clean string via `safeJsonStringify(data)`.
      const data = { title: 'Salad', items: ['lettuce', 'tomato'] }
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'structured-output',
            status: 'complete',
            raw: '',
            data,
          },
        ],
      }
      const result = uiMessageToModelMessages(uiMessage)
      expect(result).toHaveLength(1)
      expect(result[0]!.content).toBe(JSON.stringify(data))
      expect(result[0]!.structuredOutput).toEqual(uiMessage.parts[0])
    })

    it('skips streaming structured-output parts (no in-flight JSON in history)', () => {
      // A streaming part is mid-flight by definition; serializing it would
      // ship malformed JSON to the next LLM turn. The converter drops the
      // assistant message entirely if it has no other emit-worthy parts.
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'structured-output',
            status: 'streaming',
            raw: '{"title":"par',
            partial: { title: 'par' },
          },
        ],
      }
      const result = uiMessageToModelMessages(uiMessage)
      // No assistant text emitted → empty result (the no-content branch
      // in flushSegment skips emit).
      const assistantWithContent = result.find(
        (m) =>
          m.role === 'assistant' &&
          typeof m.content === 'string' &&
          m.content !== '',
      )
      expect(assistantWithContent).toBeUndefined()
    })

    it('skips errored structured-output parts', () => {
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'structured-output',
            status: 'error',
            raw: '{"truncated',
            errorMessage: 'truncated',
          },
        ],
      }
      const result = uiMessageToModelMessages(uiMessage)
      const assistantWithContent = result.find(
        (m) =>
          m.role === 'assistant' &&
          typeof m.content === 'string' &&
          m.content !== '',
      )
      expect(assistantWithContent).toBeUndefined()
    })

    it('skips complete structured-output parts whose raw is empty and data is unserializable', () => {
      // BigInt branch: `completeStructuredOutputPart` left raw='' and the
      // converter's `safeJsonStringify(data)` will also return ''. The
      // assistant turn is silently dropped — preferable to shipping invalid
      // content to the LLM and crashing the round-trip.
      const uiMessage: UIMessage = {
        id: 'msg-1',
        role: 'assistant',
        parts: [
          {
            type: 'structured-output',
            status: 'complete',
            raw: '',
            data: { val: 1n },
          },
        ],
      }
      const result = uiMessageToModelMessages(uiMessage)
      const assistantWithContent = result.find(
        (m) =>
          m.role === 'assistant' &&
          typeof m.content === 'string' &&
          m.content !== '',
      )
      expect(assistantWithContent).toBeUndefined()
    })
  })

  describe('block order', () => {
    function callPart(id: string): ToolCallPart {
      return {
        type: 'tool-call',
        id,
        name: 'lookup',
        arguments: '{}',
        state: 'input-complete',
      }
    }

    it('writes blockOrder when the parts leave the default order', () => {
      const [message] = uiMessageToModelMessages({
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'thinking', content: 'plan', signature: 'sig-a' },
          callPart('call_1'),
          { type: 'thinking', content: 'next', signature: 'sig-b' },
          callPart('call_2'),
        ],
      })

      expect(message).toEqual({
        id: 'a1',
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'lookup', arguments: '{}' },
          },
          {
            id: 'call_2',
            type: 'function',
            function: { name: 'lookup', arguments: '{}' },
          },
        ],
        thinking: [
          { content: 'plan', signature: 'sig-a' },
          { content: 'next', signature: 'sig-b' },
        ],
        blockOrder: [
          { type: 'thinking', index: 0 },
          { type: 'tool-call', id: 'call_1' },
          { type: 'thinking', index: 1 },
          { type: 'tool-call', id: 'call_2' },
        ],
      })
    })

    it('writes no blockOrder for parts in the default order', () => {
      const [message] = uiMessageToModelMessages({
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'thinking', content: 'plan', signature: 'sig-a' },
          { type: 'text', content: 'Hello' },
          callPart('call_1'),
        ],
      })

      expect(message).not.toHaveProperty('blockOrder')
    })

    it('builds UIMessage parts in map order', () => {
      const ui = modelMessageToUIMessage(
        {
          role: 'assistant',
          content: 'AB',
          thinking: [{ content: 'plan' }, { content: 'check' }],
          blockOrder: [
            { type: 'thinking', index: 0 },
            { type: 'text', length: 1 },
            { type: 'thinking', index: 1 },
            { type: 'text', length: 1 },
          ],
        },
        'a1',
      )

      expect(ui.parts).toEqual([
        { type: 'thinking', content: 'plan' },
        { type: 'text', content: 'A' },
        { type: 'thinking', content: 'check' },
        { type: 'text', content: 'B' },
      ])
    })

    it('keeps the default order when the map does not match the message', () => {
      const ui = modelMessageToUIMessage(
        {
          role: 'assistant',
          content: 'AB',
          thinking: [{ content: 'plan' }, { content: 'check' }],
          // The text lengths add up to 1, not 2.
          blockOrder: [
            { type: 'thinking', index: 0 },
            { type: 'text', length: 1 },
            { type: 'thinking', index: 1 },
          ],
        },
        'a1',
      )

      expect(ui.parts).toEqual([
        { type: 'thinking', content: 'plan' },
        { type: 'thinking', content: 'check' },
        { type: 'text', content: 'AB' },
      ])
    })

    it('keeps the order from UIMessage to ModelMessage and back', () => {
      const original: UIMessage = {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'thinking', content: 'plan', signature: 'sig-a' },
          { type: 'text', content: 'Let me look.' },
          callPart('call_1'),
          { type: 'thinking', content: 'next', signature: 'sig-b' },
          { type: 'text', content: 'And again.' },
          callPart('call_2'),
        ],
      }

      const back = modelMessagesToUIMessages(uiMessageToModelMessages(original))

      expect(back).toHaveLength(1)
      expect(
        back[0]?.parts.map((part) =>
          part.type === 'tool-call'
            ? `tool-call:${part.id}`
            : part.type === 'text' || part.type === 'thinking'
              ? `${part.type}:${part.content}`
              : part.type,
        ),
      ).toEqual([
        'thinking:plan',
        'text:Let me look.',
        'tool-call:call_1',
        'thinking:next',
        'text:And again.',
        'tool-call:call_2',
      ])
    })
  })

  it('preserves createdAt fields inside tool content and metadata', () => {
    const metadata = {
      createdAt: 'tool-metadata',
      tanstack: { createdAt: '2026-08-20T00:00:00.000Z' },
    }
    const ui = modelMessagesToUIMessages([
      {
        id: 'a1',
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'tc1',
            type: 'function',
            function: { name: 'x', arguments: '{}' },
          },
        ],
      },
      {
        id: 'r1',
        role: 'tool',
        toolCallId: 'tc1',
        metadata,
        content: [
          {
            type: 'text',
            content: 'ok',
            metadata: { createdAt: 'content-metadata' },
          },
        ],
      },
    ])
    const result = ui[0]!.parts.find((part) => part.type === 'tool-result')!
    expect(result.metadata).toEqual(metadata)
    expect(result).toHaveProperty('content.0.metadata', {
      createdAt: 'content-metadata',
    })
  })
})

describe('assistant replay metadata preservation', () => {
  it('drops only run timings and keeps supported metadata without changing UI history', () => {
    const message: UIMessage = {
      id: 'metadata-row',
      role: 'assistant',
      parts: [{ type: 'text', content: 'Hi' }],
      metadata: {
        caller: 'keep',
        tanstack: {
          run: { id: 'run', startedAt: 1, finishedAt: 2 },
          source: {
            provider: 'anthropic',
            api: 'anthropic-messages',
            model: 'claude-sonnet-5',
          },
          responseId: 'response',
          model: 'actual-model',
          stopReason: 'end_turn',
        },
      },
    }
    const before = structuredClone(message)
    const [result] = uiMessageToModelMessages(message)
    expect(result?.metadata).toEqual({
      caller: 'keep',
      tanstack: {
        run: { id: 'run' },
        source: {
          provider: 'anthropic',
          api: 'anthropic-messages',
          model: 'claude-sonnet-5',
        },
        responseId: 'response',
        model: 'actual-model',
        stopReason: 'end_turn',
      },
    })
    expect(message).toEqual(before)
  })
})
