import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { openaiResponsesSocket } from '@tanstack/ai-openai/responses-socket'
import type { scriptedTurns } from './tasks.ts'

// The loopback peer uses the same scripted decisions as the fetch baseline.
// Reject replayed history so a passing run also checks the wire protocol.
async function localPeer(
  turn: ReturnType<typeof scriptedTurns>,
  signal: AbortSignal,
) {
  const path = '/' + crypto.randomUUID()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing port')
  server.once('connection', (peer) => {
    let previous: string | undefined
    const history: Parameters<typeof turn>[0] = []
    peer.on('error', () => peer.terminate())
    peer.on('message', async (raw) => {
      try {
        const body = JSON.parse(raw.toString())
        if (history.at(-1)?.type === 'message') {
          previous = undefined
          history.length = 0
        }
        if (
          body.type !== 'response.create' ||
          'stream' in body ||
          'background' in body ||
          body.previous_response_id !== previous ||
          (previous &&
            (body.input.length % 2 !== 1 ||
              body.input[0].type !== 'computer_call_output'))
        ) {
          throw new Error('Invalid incremental Responses request')
        }
        history.push(...body.input)
        for (const event of await turn(history, signal)) {
          previous = event.response.id
          if (event.type === 'response.completed')
            history.push(...event.response.output)
          peer.send(JSON.stringify(event))
        }
      } catch (error) {
        peer.send(JSON.stringify({ type: 'error', message: String(error) }))
      }
    })
  })
  return { url: `ws://127.0.0.1:${address.port}${path}`, server }
}

// One serial Responses chain per task. Only the transport can outlive a task.
export async function responsesSocket(
  signal: AbortSignal,
  scripted?: ReturnType<typeof scriptedTurns>,
) {
  signal.throwIfAborted()
  const local = scripted && (await localPeer(scripted, signal))
  if (!local) return openaiResponsesSocket({ signal })
  const socket = new WebSocket(local.url)
  socket.once('close', () => local.server.close())
  return openaiResponsesSocket({ signal, socket })
}
