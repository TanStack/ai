import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ChatClient, fetchJson } from '@tanstack/ai-client'
import { expect, test } from './fixtures'

test('fetchJson posts { runId, threadId } to cancelUrl on ChatClient.stop()', async () => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    server.close()
    throw new Error('Expected TCP address')
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`
  const client = new ChatClient({
    threadId: 'thread-e2e',
    connection: fetchJson(`${baseUrl}/chat`, {
      cancelUrl: `${baseUrl}/halt`,
      headers: { Authorization: 'Bearer fixture' },
    }),
  })
  const nextRequest = () =>
    once(server, 'request', {
      signal: AbortSignal.timeout(1500),
    }) as Promise<[IncomingMessage, ServerResponse]>

  try {
    const started = nextRequest()
    void client.sendMessage('start')
    const [chatReq] = await started
    const { runId, threadId } = (await json(chatReq)) as {
      runId: string
      threadId: string
    }

    const cancelled = nextRequest()
    client.stop()
    const [cancelReq, cancelRes] = await cancelled

    expect(cancelReq.method).toBe('POST')
    expect(cancelReq.url).toBe('/halt')
    expect(cancelReq.headers.authorization).toBe('Bearer fixture')
    expect(await json(cancelReq)).toEqual({ runId, threadId })
    cancelRes.writeHead(204).end()
  } finally {
    client.unsubscribe()
    server.closeAllConnections()
    server.close()
  }
})
