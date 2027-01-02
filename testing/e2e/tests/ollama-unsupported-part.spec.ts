import { createServer } from 'node:http'
import { chat, toServerSentEventsResponse } from '@tanstack/ai'
import { ChatClient, fetchServerSentEvents } from '@tanstack/ai-client'
import { createOllamaChat } from '@tanstack/ai-ollama'
import { expect, test } from '@playwright/test'

/**
 * `ollamaText` cannot send a document. The user must see an error, and the
 * model must not answer without the document. A local server plays Ollama. No
 * LLM call is made.
 */
test('ollama: a document from the client is an error, not a dropped part', async () => {
  let requests = 0
  const server = createServer((_req, res) => {
    requests += 1
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.end(
      JSON.stringify({
        model: 'llama3.2',
        message: { role: 'assistant', content: 'ok' },
        done: true,
        done_reason: 'stop',
      }) + '\n',
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('Missing test server port')
    const adapter = createOllamaChat(
      'llama3.2',
      `http://127.0.0.1:${address.port}`,
    )
    const client = new ChatClient({
      threadId: 'ollama-unsupported-part',
      connection: fetchServerSentEvents('http://app/api/chat', {
        fetchClient: async (_url, init) => {
          const { messages, threadId } = JSON.parse(String(init?.body))
          return toServerSentEventsResponse(
            chat({ adapter, messages, threadId, debug: false }),
          )
        },
      }),
    })

    await client.sendMessage({
      content: [
        { type: 'text', content: 'Summarize this' },
        {
          type: 'document',
          source: {
            type: 'data',
            value: 'JVBERi0=',
            mimeType: 'application/pdf',
          },
        },
      ],
    })

    expect(client.getError()?.message).toBe(
      "Ollama text adapter does not support content part of type 'document'. Supported types: text, image.",
    )
    expect(requests).toBe(0)
    client.dispose()
  } finally {
    server.close()
  }
})
