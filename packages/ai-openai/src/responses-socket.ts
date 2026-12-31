import { on, once } from 'node:events'
import { WebSocket } from 'ws'
import { getOpenAIApiKeyFromEnv } from './utils/client'

export interface TurnTiming {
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

/**
 * One Node Responses connection per caller. Use its fetch with openaiText
 * and maxRetries: 0. Call nextTask() before each new conversation.
 * Continue computer calls and function calls from the previous response.
 */
export async function openaiResponsesSocket({
  signal,
  apiKey,
  socket,
}: {
  signal: AbortSignal
  apiKey?: string
  /** A caller-authenticated ws connection. The transport takes ownership. */
  socket?: WebSocket
}) {
  const connectStart = performance.now()
  if (signal.aborted) {
    socket?.on('error', () => {}).terminate()
    signal.throwIfAborted()
  }
  const ws =
    socket ??
    new WebSocket('wss://api.openai.com/v1/responses', {
      headers: {
        Authorization: 'Bearer ' + (apiKey ?? getOpenAIApiKeyFromEnv()),
      },
      handshakeTimeout: 60000,
    })
  const lifetime = new AbortController()
  let failure: Error | undefined
  const close = () => {
    signal.removeEventListener('abort', close)
    if (ws.readyState !== WebSocket.CLOSED) ws.terminate()
    if (lifetime.signal.aborted) return
    // A caller abort stays an AbortError. A dropped socket is its own error.
    if (signal.aborted) lifetime.abort()
    else lifetime.abort(failure ?? new Error('Responses socket closed'))
  }
  ws.on('error', (error) => {
    // `ws` reports some drops as AbortError. Keep a real socket error, and
    // do not let that generic abort look like the caller cancelled.
    if (
      !failure &&
      error instanceof Error &&
      error.name !== 'AbortError' &&
      error.message !== 'The operation was aborted'
    )
      failure = error
    close()
  })
  ws.once('close', close)
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    if (ws.readyState === WebSocket.CONNECTING)
      await once(ws, 'open', { signal: lifetime.signal })
    if (ws.readyState !== WebSocket.OPEN)
      throw new Error('Responses socket closed')
  } catch (error) {
    close()
    throw error
  }
  let previous: string | undefined
  const expected = new Map<string, string>()
  let connectMs = performance.now() - connectStart
  let requests: Array<TurnTiming> = []
  let busy = false
  const send: typeof fetch = async (input, init) => {
    const task = requests
    const request = new Request(input, init)
    if (
      request.method !== 'POST' ||
      request.url !== 'https://api.openai.com/v1/responses'
    )
      throw new Error(
        'This transport only supports POST /v1/responses on api.openai.com.',
      )
    request.signal.throwIfAborted()
    const full = await request.text()
    if (busy || task !== requests)
      throw new Error('Overlapping Responses tasks')
    const body = JSON.parse(full)
    if (
      body.stream === false ||
      body.background ||
      body.previous_response_id ||
      body.conversation ||
      !Array.isArray(body.input)
    )
      throw new Error(
        'Expected a streaming Responses request with a message array and no external history.',
      )
    delete body.stream
    delete body.background
    if (previous) {
      const outputs = body.input.filter(
        (item: { type: string; call_id: string }) =>
          expected.has(item.call_id) &&
          expected.get(item.call_id) === item.type,
      )
      if (
        !expected.size ||
        outputs.length !== expected.size ||
        new Set(outputs.map((item: { call_id: string }) => item.call_id))
          .size !== expected.size
      ) {
        throw new Error(
          'Missing or duplicate tool output for the expected call type',
        )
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
    const messages = on(ws, 'message', { signal: lifetime.signal })
    request.signal.addEventListener('abort', close, { once: true })
    const timing: TurnTiming = {
      bytes: Buffer.byteLength(data),
      fullBytes: Buffer.byteLength(full),
      items: body.input.length,
    }
    requests.push(timing)
    const start = performance.now()
    busy = true
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          ws.send(data)
          for await (const [raw] of messages) {
            request.signal.throwIfAborted()
            lifetime.signal.throwIfAborted()
            const elapsed = performance.now() - start
            timing.firstEventMs ??= elapsed
            const event = JSON.parse(raw.toString())
            if (
              event.type === 'response.output_item.done' &&
              event.item?.type === 'computer_call'
            ) {
              timing.computerCallMs ??= elapsed
            }
            // The text adapter classifies a capped or filtered stop. Throwing
            // here would drop the text and the usage in this event.
            if (event.type === 'response.incomplete') {
              controller.enqueue(
                Buffer.from(`data: ${raw}\n\ndata: [DONE]\n\n`),
              )
              controller.close()
              return
            }
            if (
              event.type === 'error' ||
              event.type === 'response.failed' ||
              event.type === 'response.cancelled'
            ) {
              const nested = event.error
              const nestedMessage =
                typeof nested === 'string' ? nested : nested?.message
              throw new Error(
                event.response?.error?.message ??
                  nestedMessage ??
                  event.message ??
                  event.type,
              )
            }
            if (event.type === 'response.completed') {
              timing.completedMs = elapsed
              const usage = event.response.usage
              if (usage) {
                timing.inputTokens = usage.input_tokens
                timing.outputTokens = usage.output_tokens
                timing.reasoningTokens =
                  usage.output_tokens_details?.reasoning_tokens
              }
              previous = event.response.id
              expected.clear()
              let hasComputerCall = false
              for (const item of event.response.output) {
                if (item.type === 'computer_call') hasComputerCall = true
                if (
                  item.type === 'computer_call' ||
                  item.type === 'function_call'
                ) {
                  expected.set(item.call_id, item.type + '_output')
                }
              }
              if (hasComputerCall) {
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
          // Node's abort listener throws AbortError and keeps the reason on cause.
          const callerAbort = signal.aborted || request.signal.aborted
          close()
          if (
            !callerAbort &&
            error instanceof Error &&
            (error.name === 'AbortError' ||
              error.message === 'The operation was aborted')
          ) {
            throw error.cause instanceof Error
              ? error.cause
              : new Error('Responses socket closed')
          }
          throw error
        } finally {
          request.signal.removeEventListener('abort', close)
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
    close,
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
