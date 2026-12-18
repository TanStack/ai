import { describe, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createGeminiChat } from '../src/adapters/text'
import type { ModelMessage } from '@tanstack/ai'

const logger = resolveDebugOption(false)
const model = 'gemini-3.1-pro-preview'

const sse = `data: ${JSON.stringify({
  candidates: [
    {
      content: { role: 'model', parts: [{ text: 'Done' }] },
      finishReason: 'STOP',
    },
  ],
})}\n\n`

interface WirePart {
  text?: string
  functionCall?: { id?: string; name?: string; args?: Record<string, unknown> }
  functionResponse?: {
    id?: string
    name?: string
    response?: Record<string, unknown>
    parts?: Array<Record<string, unknown>>
  }
}

interface WireContent {
  role: string
  parts: Array<WirePart>
}

interface WireBody {
  contents: Array<WireContent>
}

/**
 * Runs one streaming call through the real client/SDK and returns the JSON body
 * sent over HTTP. Vertex runs in express mode so it needs only an API key.
 */
async function sentBody(
  messages: Array<ModelMessage>,
  config: { vertexai?: boolean },
): Promise<WireBody> {
  let body: WireBody | undefined
  const fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (_url, init) => {
      body = JSON.parse(String(init?.body)) as WireBody
      return new Response(sse, {
        headers: { 'content-type': 'text/event-stream' },
      })
    })
  try {
    const adapter = createGeminiChat(model, 'test-key', config)
    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      logger,
      model,
      messages,
    })) {
      // drain
    }
  } finally {
    fetchSpy.mockRestore()
  }
  if (!body) throw new Error('Expected HTTP request body to be captured')
  return body
}

describe('Gemini Vertex functionResponse turn separation', () => {
  it('separates functionResponse from a following user message on Vertex', async () => {
    const body = await sentBody(
      [
        { role: 'user', content: 'Look it up' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'webfetch', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call-1', content: 'page body' },
        { role: 'user', content: 'Try again' },
      ],
      { vertexai: true },
    )

    expect(body.contents.map((c) => c.role)).toEqual([
      'user',
      'model',
      'user',
      'user',
    ])
    expect(body.contents[2]?.parts).toEqual([
      {
        functionResponse: {
          id: 'call-1',
          name: 'webfetch',
          response: { content: 'page body' },
        },
      },
    ])
    expect(body.contents[3]?.parts).toEqual([{ text: 'Try again' }])
  })

  it('keeps parallel functionResponses grouped while separating a following user message on Vertex', async () => {
    const body = await sentBody(
      [
        { role: 'user', content: 'Check both' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'lookup', arguments: '{"q":"a"}' },
            },
            {
              id: 'call-2',
              type: 'function',
              function: { name: 'lookup', arguments: '{"q":"b"}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call-1', content: 'result a' },
        { role: 'tool', toolCallId: 'call-2', content: 'result b' },
        { role: 'user', content: 'Now summarize' },
      ],
      { vertexai: true },
    )

    expect(body.contents.map((c) => c.role)).toEqual([
      'user',
      'model',
      'user',
      'user',
    ])
    expect(body.contents[2]?.parts).toEqual([
      {
        functionResponse: {
          id: 'call-1',
          name: 'lookup',
          response: { content: 'result a' },
        },
      },
      {
        functionResponse: {
          id: 'call-2',
          name: 'lookup',
          response: { content: 'result b' },
        },
      },
    ])
    expect(body.contents[3]?.parts).toEqual([{ text: 'Now summarize' }])
  })

  it('retains multimodal functionResponse parts and separates a following user message on Vertex', async () => {
    const body = await sentBody(
      [
        { role: 'user', content: 'Take a screenshot' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'screenshot', arguments: '{}' },
            },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'call-1',
          content: [
            { type: 'text', content: 'captured' },
            {
              type: 'image',
              source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
            },
          ],
        },
        { role: 'user', content: 'Describe the top left' },
      ],
      { vertexai: true },
    )

    expect(body.contents.map((c) => c.role)).toEqual([
      'user',
      'model',
      'user',
      'user',
    ])
    expect(body.contents[2]?.parts).toEqual([
      {
        functionResponse: {
          id: 'call-1',
          name: 'screenshot',
          response: { content: 'captured' },
          parts: [{ inlineData: { data: 'AAAA', mimeType: 'image/png' } }],
        },
      },
    ])
    expect(body.contents[3]?.parts).toEqual([{ text: 'Describe the top left' }])
  })

  it('keeps functionResponse separate when an empty assistant turn sits between tool and user on Vertex', async () => {
    const body = await sentBody(
      [
        { role: 'user', content: 'Look it up' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'webfetch', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call-1', content: 'page body' },
        { role: 'assistant', content: '' },
        { role: 'user', content: 'Continue' },
      ],
      { vertexai: true },
    )

    expect(body.contents.map((c) => c.role)).toEqual([
      'user',
      'model',
      'user',
      'user',
    ])
    expect(body.contents[2]?.parts).toHaveLength(1)
    expect(body.contents[2]?.parts[0]?.functionResponse?.id).toBe('call-1')
    expect(body.contents[3]?.parts).toEqual([{ text: 'Continue' }])
  })

  it('still merges consecutive plain user messages on Vertex', async () => {
    const body = await sentBody(
      [
        { role: 'user', content: 'First' },
        { role: 'user', content: 'Second' },
      ],
      { vertexai: true },
    )

    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'First' }, { text: 'Second' }] },
    ])
  })

  it('preserves AI Studio merging when vertexai is not enabled', async () => {
    const body = await sentBody(
      [
        { role: 'user', content: 'Look it up' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'webfetch', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call-1', content: 'page body' },
        { role: 'user', content: 'Try again' },
      ],
      {},
    )

    expect(body.contents.map((c) => c.role)).toEqual(['user', 'model', 'user'])
    expect(body.contents[2]?.parts).toEqual([
      {
        functionResponse: {
          id: 'call-1',
          name: 'webfetch',
          response: { content: 'page body' },
        },
      },
      { text: 'Try again' },
    ])
  })
})
