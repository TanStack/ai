import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import OpenAI from 'openai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { createOpenAIClient } from '../src/client'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import type { AddressInfo } from 'node:net'
import type { Server, ServerResponse } from 'node:http'
import type { AdapterYieldChunk, Logger } from '@tanstack/ai'
import type { OpenAIClientLike } from '../src/client'

const model = 'test-model'
const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }

class Completions extends OpenAIBaseChatCompletionsTextAdapter<string> {}

/** One SSE event with a delta. It carries usage, as vLLM can send it. */
const event = (delta: object, finishReason: string | null = null) =>
  `data: ${JSON.stringify({
    id: 'chatcmpl-refusal',
    object: 'chat.completion.chunk',
    created: 1,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    usage,
  })}\n\n`

const refusal = event({ refusal: "I can't " }) + event({ refusal: 'help.' })
const text = event({ content: 'partial' })

type EndStream = (response: ServerResponse, caller: AbortController) => void
const cutBody: EndStream = (response) => response.destroy()
const sendError: EndStream = (response) =>
  response.end('data: {"error":{"message":"Bad gateway","code":"502"}}\n\n')
const sendBrokenJson: EndStream = (response) =>
  response.end('data: {"choices":\n\n')
const endEarly: EndStream = (response) => response.end()
const finish: EndStream = (response) =>
  response.end(`${event({}, 'stop')}data: [DONE]\n\n`)
const abortByCaller: EndStream = (_response, caller) => caller.abort()

let server: Server | undefined

afterEach(() => {
  server?.closeAllConnections()
  server?.close()
  server = undefined
})

/** Sends `body` as SSE and leaves the response open. */
async function serve(body: string) {
  let sent: (response: ServerResponse) => void
  const response = new Promise<ServerResponse>((resolve) => (sent = resolve))
  const started = createServer((_request, serverResponse) => {
    serverResponse.writeHead(200, { 'content-type': 'text/event-stream' })
    serverResponse.write(body, () => sent(serverResponse))
  })
  server = started
  await new Promise<void>((resolve) =>
    started.listen(0, '127.0.0.1', () => resolve()),
  )
  const { port } = started.address() as AddressInfo
  return { baseURL: `http://127.0.0.1:${port}/v1`, response }
}

type MakeClient = (options: {
  apiKey: string
  baseURL: string
  maxRetries: number
}) => OpenAIClientLike

const clients: Array<{ client: string; makeClient: MakeClient }> = [
  {
    client: 'our client',
    makeClient: (options) => createOpenAIClient(options),
  },
  { client: 'the openai SDK', makeClient: (options) => new OpenAI(options) },
]

const paths = [
  { path: 'chatStream', refusalMessage: "I can't help." },
  {
    path: 'structuredOutputStream',
    refusalMessage: "Model refused: I can't help.",
  },
] as const

const cases = clients.flatMap((client) =>
  paths.map((path) => ({ ...client, ...path })),
)

describe.each(cases)(
  'Chat Completions $path refusal over HTTP with $client',
  ({ path, refusalMessage, client, makeClient }) => {
    /** Runs one call and calls `end` once the adapter has read `body`. */
    async function run(body: string, end: EndStream) {
      const { baseURL, response } = await serve(body)
      const adapter = new Completions(
        model,
        'openai',
        makeClient({ apiKey: 'test-key', baseURL, maxRetries: 0 }),
      )
      const logger: Logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      }
      const caller = new AbortController()
      const chatOptions = {
        threadId: 'thread-1',
        model,
        messages: [{ role: 'user' as const, content: 'Hi' }],
        request: { signal: caller.signal },
        logger: resolveDebugOption({ logger }),
      }
      const stream =
        path === 'chatStream'
          ? adapter.chatStream(chatOptions)
          : adapter.structuredOutputStream({
              chatOptions,
              outputSchema: { type: 'object', properties: {} },
            })
      const events: Array<AdapterYieldChunk> = []
      for await (const chunk of stream) {
        events.push(chunk)
        if (chunk.type === 'RUN_STARTED') {
          const opened = await response
          setTimeout(() => end(opened, caller), 0)
        }
      }
      const terminals = events.filter(
        ({ type }) => type === 'RUN_ERROR' || type === 'RUN_FINISHED',
      )
      expect(terminals).toHaveLength(1)
      return { terminal: terminals[0], logger }
    }

    it.each([
      ['the connection drops', cutBody],
      ['the provider sends an error event', sendError],
      ['the provider sends broken JSON', sendBrokenJson],
      ['the body ends early', endEarly],
      ['the stream finishes', finish],
    ])('reports the refusal when %s', async (_case, end) => {
      const { terminal } = await run(refusal, end)
      expect(terminal).toMatchObject({
        type: 'RUN_ERROR',
        message: refusalMessage,
        code: 'refusal',
        error: { message: refusalMessage, code: 'refusal' },
        usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      })
    })

    it('keeps the stream error when the model did not refuse', async () => {
      const { terminal } = await run(text, sendError)
      expect(terminal).toMatchObject({
        type: 'RUN_ERROR',
        message: 'Bad gateway',
        code: '502',
      })
    })

    it('logs the stream error that the refusal replaces', async () => {
      const { logger } = await run(refusal, sendError)
      expect(logger.error).toHaveBeenCalledTimes(1)
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('failed after a refusal'),
        expect.objectContaining({
          error: expect.objectContaining({ message: 'Bad gateway' }),
        }),
      )
    })

    // The openai SDK ends the stream on an abort without an error, so the
    // adapter cannot tell an abort from the end of the stream.
    if (client === 'our client') {
      it('reports a caller abort after a refusal as aborted', async () => {
        const { terminal, logger } = await run(refusal, abortByCaller)
        expect(terminal).toMatchObject({ type: 'RUN_ERROR', code: 'aborted' })
        expect(logger.error).not.toHaveBeenCalled()
      })
    }
  },
)
