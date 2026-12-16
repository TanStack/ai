import { on, once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import type { scriptedTurns } from './tasks.ts'

interface TurnTiming {
  bytes: number
  fullBytes: number
  items: number
  firstEventMs?: number
  computerCallMs?: number
  completedMs?: number
  actions?: Array<string>
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
}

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
  const connectStart = performance.now()
  const ws = local
    ? new WebSocket(local.url)
    : new WebSocket('wss://api.openai.com/v1/responses', {
        headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
        handshakeTimeout: 60000,
      })
  const close = () => {
    signal.removeEventListener('abort', close)
    if (ws.readyState !== WebSocket.CLOSED) ws.terminate()
    local?.server.close()
  }
  ws.on('error', close)
  if (!local) ws.once('close', () => signal.removeEventListener('abort', close))
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    await once(ws, 'open', { signal })
  } catch (error) {
    close()
    throw error
  }
  let previous: string | undefined
  let expected = new Set<string>()
  let connectMs = performance.now() - connectStart
  let requests: Array<TurnTiming> = []
  let busy = false
  const send: typeof fetch = async (input, init) => {
    const task = requests
    const request = new Request(input, init)
    const full = await request.text()
    if (busy || task !== requests)
      throw new Error('Overlapping Responses tasks')
    const body = JSON.parse(full)
    delete body.stream
    delete body.background
    if (previous) {
      const outputs = body.input.filter(
        (item: { type: string; call_id: string }) =>
          item.type === 'computer_call_output' && expected.has(item.call_id),
      )
      if (
        !expected.size ||
        outputs.length !== expected.size ||
        new Set(outputs.map((item: { call_id: string }) => item.call_id))
          .size !== expected.size
      ) {
        throw new Error('Missing or duplicate computer output')
      }
      body.previous_response_id = previous
      // A resolver can insert local computer calls and results after the
      // provider's output. The next model turn needs those items too.
      body.input = body.input.slice(body.input.indexOf(outputs[0]))
    }
    const data = JSON.stringify({
      ...body,
      type: 'response.create',
      store: false,
    })
    request.signal.throwIfAborted()
    if (ws.readyState !== WebSocket.OPEN)
      throw new Error('Responses socket closed')
    const messages = on(ws, 'message', {
      signal: request.signal,
      close: ['close'],
    })
    const timing: TurnTiming = {
      bytes: Buffer.byteLength(data),
      fullBytes: Buffer.byteLength(full),
      items: body.input.length,
    }
    requests.push(timing)
    const start = performance.now()
    busy = true
    ws.send(data)
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const [raw] of messages) {
            const elapsed = performance.now() - start
            timing.firstEventMs ??= elapsed
            const event = JSON.parse(raw.toString())
            if (
              event.type === 'response.output_item.done' &&
              event.item?.type === 'computer_call'
            ) {
              timing.computerCallMs ??= elapsed
            }
            if (
              event.type === 'error' ||
              event.type === 'response.failed' ||
              event.type === 'response.cancelled' ||
              event.type === 'response.incomplete'
            ) {
              throw new Error(
                event.response?.error?.message ?? event.message ?? event.type,
              )
            }
            if (event.type === 'response.completed') {
              timing.completedMs = elapsed
              const usage = event.response.usage
              if (!scripted && usage) {
                timing.inputTokens = usage.input_tokens
                timing.outputTokens = usage.output_tokens
                timing.reasoningTokens =
                  usage.output_tokens_details?.reasoning_tokens
              }
              previous = event.response.id
              expected = new Set(
                event.response.output
                  .filter(
                    (item: { type: string }) => item.type === 'computer_call',
                  )
                  .map((item: { call_id: string }) => item.call_id),
              )
              if (expected.size) {
                timing.computerCallMs ??= elapsed
                timing.actions = event.response.output.flatMap(
                  (item: {
                    type: string
                    actions?: Array<{ type: string }>
                    action?: { type: string }
                  }) =>
                    item.type === 'computer_call'
                      ? (
                          item.actions ?? (item.action ? [item.action] : [])
                        ).map((a) => a.type)
                      : [],
                )
              }
              controller.enqueue(
                Buffer.from(`data: ${raw}\n\ndata: [DONE]\n\n`),
              )
              controller.close()
              return
            }
            controller.enqueue(Buffer.from(`data: ${raw}\n\n`))
          }
          throw new Error('Responses socket closed during a turn')
        } catch (error) {
          // A late event from this request must never reach another task.
          close()
          throw error
        } finally {
          busy = false
        }
      },
      cancel: close,
    })
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
  return {
    fetch: send,
    get requests() {
      return requests
    },
    get connectMs() {
      return connectMs
    },
    nextTask() {
      if (busy) throw new Error('Responses request in progress')
      if (ws.readyState !== WebSocket.OPEN) return false
      previous = undefined
      expected.clear()
      requests = []
      connectMs = 0
      return true
    },
  }
}
