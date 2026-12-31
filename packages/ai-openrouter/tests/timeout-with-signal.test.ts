import { createServer } from 'node:http'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { HTTPClient } from '@openrouter/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RequestAbortedError,
  RequestTimeoutError,
} from '@openrouter/sdk/models/errors/httpclienterrors.js'
import { createCaller } from '../src/client/http'
import { clientForCall } from '../src/internal/wrap-fetch'
import type { RequestListener, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { OpenRouterClientOptions } from '../src/client/http'

const operation = {
  method: 'POST' as const,
  path: 'rerank',
  body: '{}',
  accept: 'application/json',
  okStatus: 200,
  okTypes: ['application/json', 'text/event-stream'],
  errorStatuses: [],
}

let server: Server | undefined
let requests = 0

/** Starts a local server and returns its URL. */
async function serve(listener: RequestListener) {
  requests = 0
  const started = createServer((req, res) => {
    requests++
    listener(req, res)
  })
  server = started
  await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(started.address() as AddressInfo).port}`
}

/** A server that never answers. */
const hanging = () => serve(() => {})

/** A server that always asks for a retry after 30 seconds. */
const unavailable = () =>
  serve((_req, res) => {
    res.writeHead(503, { 'retry-after': '30' }).end('busy')
  })

/** Sends one request with the default retry config. */
function send(options: OpenRouterClientOptions, signal?: AbortSignal) {
  const call = createCaller({ apiKey: 'sk-or-test', ...options })
  return call(operation, signal && { signal })
}

/** The error of `run`, or `'hung'` when it does not settle within a second. */
function errorOf(run: Promise<unknown>) {
  return Promise.race([
    run.then(
      () => 'resolved',
      (error: unknown) => error,
    ),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
  ])
}

afterEach(() => {
  server?.closeAllConnections()
  server?.close()
})

describe('OpenRouter timeoutMs and abort signals', () => {
  it('aborts when the caller aborts before the timeout', async () => {
    const serverURL = await hanging()
    const caller = new AbortController()
    setTimeout(() => caller.abort(), 100)
    const error = await errorOf(
      send({ serverURL, timeoutMs: 60_000 }, caller.signal),
    )
    expect(error).toBeInstanceOf(RequestAbortedError)
  })

  describe('when garbage is collected during the request', () => {
    setFlagsFromString('--expose_gc')
    const gc: () => void = runInNewContext('gc')
    const clients = {
      wrappedSdk: (options: OpenRouterClientOptions) => {
        const config = { ...options, httpClient: new HTTPClient() }
        return clientForCall(
          createCaller(config),
          config,
          (baseFetch) => baseFetch,
          createCaller,
        )
      },
      sdk: (options: OpenRouterClientOptions) =>
        createCaller({ ...options, httpClient: new HTTPClient() }),
      fetch: (options: OpenRouterClientOptions) => createCaller(options),
      wrapFetch: (options: OpenRouterClientOptions) =>
        clientForCall(
          createCaller(options),
          options,
          (baseFetch) => baseFetch,
          createCaller,
        ),
    }

    it.each(['fetch', 'wrapFetch', 'sdk', 'wrappedSdk'] as const)(
      'still aborts and times out with %s',
      async (name) => {
        let closed = 0
        const serverURL = await serve((_req, res) => {
          res.once('close', () => {
            closed++
          })
        })
        const call = clients[name]({ apiKey: 'sk-or-test', serverURL })
        const caller = new AbortController()
        const aborted = errorOf(call(operation, { signal: caller.signal }))
        const timedOut = errorOf(
          call(operation, {
            signal: new AbortController().signal,
            timeoutMs: 300,
          }),
        )
        await expect.poll(() => requests).toBe(2)
        gc()
        caller.abort()
        expect(await aborted).toBeInstanceOf(RequestAbortedError)
        expect(await timedOut).toBeInstanceOf(RequestTimeoutError)
        await expect.poll(() => closed).toBe(2)
      },
    )
  })

  it('ends the retry backoff when the timeout passes', async () => {
    const serverURL = await unavailable()
    const caller = new AbortController()
    const error = await errorOf(
      send({ serverURL, timeoutMs: 200 }, caller.signal),
    )
    expect(error).toBeInstanceOf(RequestTimeoutError)
    expect(requests).toBe(1)
  })

  it('ends the retry backoff when the timeout passes and there is no caller signal', async () => {
    const serverURL = await unavailable()
    const error = await errorOf(send({ serverURL, timeoutMs: 200 }))
    expect(error).toBeInstanceOf(RequestTimeoutError)
    expect(requests).toBe(1)
  })

  it('ends the retry backoff when the caller aborts', async () => {
    const serverURL = await unavailable()
    const caller = new AbortController()
    setTimeout(() => caller.abort(), 200)
    const error = await errorOf(send({ serverURL }, caller.signal))
    expect(error).toBeInstanceOf(RequestAbortedError)
    expect(requests).toBe(1)
  })

  it('interrupts a streamed body when the timeout passes', async () => {
    const serverURL = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(': open\n\n')
    })
    const caller = new AbortController()
    const { response } = await send(
      { serverURL, timeoutMs: 200 },
      caller.signal,
    )
    const error = await errorOf(response.text())
    expect(error).toMatchObject({ name: 'TimeoutError' })
  })
})
