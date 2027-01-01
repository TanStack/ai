import { createServer } from 'node:http'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createMcpAppCallHandler,
  inMemoryMcpSessionStore,
} from '../../src/apps'

// Nothing is mocked here. The handler connects to a real local server.

/** Starts a server that answers every request with `status`. */
async function serve(status: number) {
  const server = createServer((_req, res) => {
    res.writeHead(status).end('secret-body')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => {
    server.close()
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('port')
  return { url: `http://127.0.0.1:${address.port}/mcp`, server }
}

/** Calls the handler for a server whose stored descriptor has `transport`. */
async function callWith(transport: { type: string; url: string }) {
  const store = inMemoryMcpSessionStore()
  // A persistent store returns parsed JSON, so its `type` is not checked.
  const descriptor = JSON.parse(
    JSON.stringify({
      transport: { ...transport, headers: { Authorization: 'secret-token' } },
    }),
  )
  await store.set('t1', { weather: descriptor })
  const onError = vi.fn()
  const handler = createMcpAppCallHandler({ clients: [], store, onError })
  const req = { threadId: 't1', serverId: 'weather', toolName: 'refresh' }
  return { result: await handler(req), onError, req }
}

const failed = { ok: false, error: 'Failed to connect to MCP server' }

describe('createMcpAppCallHandler when the connect fails', () => {
  it('returns ok:false when the server refuses the token', async () => {
    const { url } = await serve(401)
    const { result, onError, req } = await callWith({ type: 'http', url })
    expect(result).toEqual(failed)
    expect(onError.mock.calls).toEqual([
      [expect.any(Error), { phase: 'call', req }],
    ])
  })

  it('returns ok:false when the server is down', async () => {
    const { url, server } = await serve(200)
    await new Promise((resolve) => server.close(resolve))
    const { result, onError, req } = await callWith({ type: 'http', url })
    expect(result).toEqual(failed)
    expect(onError.mock.calls).toEqual([
      [expect.any(Error), { phase: 'call', req }],
    ])
  })

  it('does not send the transport config to the widget', async () => {
    // The error for an unknown `type` holds the config, with the headers.
    const { result, onError } = await callWith({ type: 'ws', url: 'ws://x' })
    expect(result).toEqual(failed)
    expect(String(onError.mock.calls[0]?.[0])).toContain(
      'Unknown MCP transport',
    )
  })
})
