import { describe, expect, it, vi } from 'vitest'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createOllamaChat } from '../src/adapters/text'
import type { ContentPart, ModelMessage } from '@tanstack/ai'

/** Runs one chat and returns the messages that Ollama gets, if any. */
async function send(messages: Array<ModelMessage>) {
  const fetch = vi.fn(
    async (_url: unknown, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          model: 'llama3.2',
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        }) + '\n',
      ),
  )
  const adapter = createOllamaChat('llama3.2', 'http://ollama.test')
  let error: unknown
  try {
    for await (const _ of adapter.chatStream({
      model: 'llama3.2',
      threadId: 'thread-1',
      messages,
      logger: resolveDebugOption(false),
      wrapFetch: () => fetch,
    })) {
      // Read the stream to its end.
    }
  } catch (caught) {
    error = caught
  }
  const body = fetch.mock.calls[0]?.[1]?.body
  return {
    error,
    requests: fetch.mock.calls.length,
    sent: body && JSON.parse(String(body)).messages,
  }
}

const part = (type: 'document' | 'audio' | 'video'): ContentPart => ({
  type,
  source: { type: 'data', value: 'AAAA', mimeType: 'x/y' },
})

describe('ollamaText: content parts it cannot send', () => {
  it.each(['document', 'audio', 'video'] as const)(
    'rejects %s in a user message before the request',
    async (type) => {
      const { error, requests } = await send([
        {
          role: 'user',
          content: [{ type: 'text', content: 'Summarize this' }, part(type)],
        },
      ])

      expect(error).toMatchObject({
        message: `Ollama text adapter does not support content part of type '${type}'. Supported types: text, image.`,
      })
      expect(requests).toBe(0)
    },
  )

  it('sends only the text of an assistant message', async () => {
    const { error, sent } = await send([
      { role: 'user', content: 'Say hi' },
      {
        role: 'assistant',
        content: [{ type: 'text', content: 'hi' }, part('audio')],
      },
      { role: 'user', content: 'again' },
    ])

    expect(error).toBeUndefined()
    expect(sent).toEqual([
      { role: 'user', content: 'Say hi' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'again' },
    ])
  })

  it('still sends a tool result with a document', async () => {
    const content = [{ type: 'text' as const, content: 'hi' }, part('document')]
    const { error, sent } = await send([
      { role: 'user', content: 'Read it' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'read', arguments: '{}' },
          },
        ],
      },
      { role: 'tool', toolCallId: 'call-1', content },
    ])

    expect(error).toBeUndefined()
    expect(sent[2]).toMatchObject({
      role: 'tool',
      content: JSON.stringify(content),
    })
  })
})
