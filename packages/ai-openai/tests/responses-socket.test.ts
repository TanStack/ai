import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { expect, it } from 'vitest'
import { openaiResponsesSocket } from '../src/responses-socket'

async function withSocket(
  onMessage: (peer: WebSocket) => void,
  run: (
    socket: Awaited<ReturnType<typeof openaiResponsesSocket>>,
  ) => Promise<void>,
) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No port')
  server.on('connection', (peer) => {
    peer.on('message', () => onMessage(peer))
  })
  const controller = new AbortController()
  try {
    const socket = await openaiResponsesSocket({
      signal: controller.signal,
      socket: new WebSocket('ws://127.0.0.1:' + address.port),
    })
    await run(socket)
  } finally {
    controller.abort()
    server.close()
  }
}

const post = (input: Array<unknown>) => ({
  method: 'POST',
  body: JSON.stringify({ input }),
})

it('reports a nested Responses error message', async () => {
  await withSocket(
    (peer) => {
      peer.send(
        JSON.stringify({ type: 'error', error: { message: 'nope' } }),
      )
    },
    async (socket) => {
      const result = await socket.fetch(
        'https://api.openai.com/v1/responses',
        post([{ role: 'user', content: 'Go' }]),
      )
      await expect(result.text()).rejects.toThrow('nope')
    },
  )
})

it('forwards an incomplete response instead of throwing', async () => {
  await withSocket(
    (peer) => {
      peer.send(
        JSON.stringify({
          type: 'response.incomplete',
          response: {
            id: 'r1',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [{ type: 'message' }],
            usage: { input_tokens: 1, output_tokens: 2 },
          },
        }),
      )
    },
    async (socket) => {
      const result = await socket.fetch(
        'https://api.openai.com/v1/responses',
        post([{ role: 'user', content: 'Go' }]),
      )
      const text = await result.text()
      expect(text).toContain('max_output_tokens')
      expect(text).toContain('[DONE]')
    },
  )
})

it('reports a socket failure instead of an abort', async () => {
  await withSocket(
    (peer) => {
      peer.terminate()
    },
    async (socket) => {
      const result = await socket.fetch(
        'https://api.openai.com/v1/responses',
        post([{ role: 'user', content: 'Go' }]),
      )
      await expect(result.text()).rejects.toThrow('Responses socket closed')
    },
  )
})

it('continues navigation and computer calls on one connection without replaying history', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No port')
  const requests: Array<unknown> = []
  server.on('connection', (peer) => {
    peer.on('message', (body) => {
      requests.push(JSON.parse(body.toString()))
      const type = requests.length === 1 ? 'function_call' : 'computer_call'
      peer.send(
        JSON.stringify({
          type: 'response.completed',
          response: {
            id: 'r' + requests.length,
            output: [{ type, call_id: 'c' + requests.length }],
          },
        }),
      )
    })
  })
  const controller = new AbortController()
  try {
    const socket = await openaiResponsesSocket({
      signal: controller.signal,
      socket: new WebSocket('ws://127.0.0.1:' + address.port),
    })
    const send = async (...input: Array<unknown>) => {
      const result = await socket.fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        body: JSON.stringify({ input }),
      })
      await result.text()
    }
    const message = { role: 'user', content: 'Navigate' }
    const page = { type: 'function_call_output', call_id: 'c1', output: 'Page' }
    const screen = {
      type: 'computer_call_output',
      call_id: 'c2',
      output: 'Image',
    }
    await send(message)
    await expect(send({ ...screen, call_id: 'c1' })).rejects.toThrow('output')
    await expect(send(page, page)).rejects.toThrow('output')
    await send(message, page)
    await send(message, page, screen)
    expect(socket.requests[0]?.computerCallMs).toBeUndefined()
    expect(socket.requests[1]?.computerCallMs).toBeDefined()
    expect(requests.slice(1)).toMatchObject([
      { previous_response_id: 'r1', input: [page] },
      { previous_response_id: 'r2', input: [screen] },
    ])
    expect(socket.nextTask()).toBe(true)
    await send(message)
    expect(requests[3]).not.toHaveProperty('previous_response_id')
  } finally {
    controller.abort()
    server.close()
  }
})
