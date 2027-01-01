import { describe, expect, it } from 'vitest'
import type { ExecuteResponse } from '../src/types'
import workerModule from '../src/worker/index'

/**
 * Error envelope returned by the outer worker for invalid requests (e.g.
 * non-POST methods or missing `code`). Not part of `ExecuteResponse` — these
 * are short-circuit responses produced before `executeCode` is called.
 */
interface SimpleErrorResponse {
  error: string
}

/**
 * Single trust-boundary cast: the Fetch API types `Response.json()` as
 * `Promise<unknown>`, but tests know the worker's response shape from the
 * source. This helper is the ONLY place where we assert that shape; all
 * callers get a properly typed value back without sprinkling `as` casts at
 * each call site.
 */
async function readJson<T>(response: Response): Promise<T> {
  // Trust boundary: Response.json() returns unknown; tests own the shape.
  return (await response.json()) as T
}

const worker = workerModule as {
  fetch: (
    request: Request,
    env: {
      LOADER?: {
        load: (options: {
          compatibilityDate: string
          mainModule: string
          modules: Record<string, string>
          globalOutbound?: unknown
          env?: Record<string, unknown>
        }) => {
          getEntrypoint: (name?: string) => {
            fetch: (request: Request) => Promise<Response>
          }
        }
      }
    },
    ctx: ExecutionContext,
  ) => Promise<Response>
}

const mockExecutionContext = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext

describe('Worker fetch handler', () => {
  it('returns CORS headers for OPTIONS preflight', async () => {
    const request = new Request('https://worker.test/', { method: 'OPTIONS' })
    const response = await worker.fetch(request, {}, mockExecutionContext)

    expect(response.status).toBe(200)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain(
      'POST',
    )
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain(
      'Content-Type',
    )
  })

  it('returns 405 for non-POST methods', async () => {
    const request = new Request('https://worker.test/', { method: 'GET' })
    const response = await worker.fetch(request, {}, mockExecutionContext)

    expect(response.status).toBe(405)
    const json = await readJson<SimpleErrorResponse>(response)
    expect(json).toHaveProperty('error', 'Method not allowed')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  it('returns 400 when body has no code', async () => {
    const request = new Request('https://worker.test/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tools: [] }),
    })
    const response = await worker.fetch(request, {}, mockExecutionContext)

    expect(response.status).toBe(400)
    const json = await readJson<SimpleErrorResponse>(response)
    expect(json).toHaveProperty('error', 'Code is required')
  })

  it('returns 200 with WorkerLoaderNotAvailable when env has no LOADER', async () => {
    const request = new Request('https://worker.test/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'return 1',
        tools: [],
      }),
    })
    const response = await worker.fetch(request, {}, mockExecutionContext)

    expect(response.status).toBe(200)
    const json =
      await readJson<Extract<ExecuteResponse, { status: 'error' }>>(response)
    expect(json.status).toBe('error')
    expect(json.error.name).toBe('WorkerLoaderNotAvailable')
    expect(json.error.message).toContain('LOADER')
    expect(json.error.message).toContain('worker_loaders')
    expect(json.error.message).toContain('wrangler.toml')
  })

  it('exercises the LOADER.load → getEntrypoint → fetch chain on the happy path', async () => {
    // Capture mock state for post-fetch assertions. Asserting inside the
    // synchronous `load()` mock would be swallowed by the outer worker's
    // try/catch and surface as a generic 500, masking the real failure.
    let loadCalled = false
    type LoadOptions = {
      compatibilityDate: string
      mainModule: string
      modules: Record<string, string>
      globalOutbound?: unknown
      env?: Record<string, unknown>
    }
    let capturedOptions: LoadOptions | null = null
    const env = {
      LOADER: {
        load: (options: LoadOptions) => {
          loadCalled = true
          capturedOptions = options
          return {
            getEntrypoint: () => ({
              fetch: (_req: Request) =>
                Promise.resolve(
                  new Response(
                    JSON.stringify({
                      status: 'done',
                      success: true,
                      value: 42,
                      logs: ['hello from sandbox'],
                    }),
                    { headers: { 'Content-Type': 'application/json' } },
                  ),
                ),
            }),
          }
        },
      },
    }

    const request = new Request('https://worker.test/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'return 42', tools: [], timeout: 5000 }),
    })
    const response = await worker.fetch(request, env, mockExecutionContext)

    expect(loadCalled).toBe(true)
    expect(capturedOptions).not.toBeNull()
    expect(capturedOptions!.mainModule).toBe('main.js')
    expect(capturedOptions!.modules).toHaveProperty('main.js')
    expect(capturedOptions!.modules['main.js']).toContain('export default')
    expect(capturedOptions!.globalOutbound).toBeNull()
    expect(response.status).toBe(200)
    const json =
      await readJson<Extract<ExecuteResponse, { status: 'done' }>>(response)
    expect(json.status).toBe('done')
    expect(json.success).toBe(true)
    expect(json.value).toBe(42)
    expect(json.logs).toEqual(['hello from sandbox'])
  })

  it('requests the tool even when the program catches errors', async () => {
    const env = {
      LOADER: {
        load: ({
          modules,
          mainModule,
        }: {
          modules: Record<string, string>
          mainModule: string
        }) => ({
          getEntrypoint: () => ({
            async fetch() {
              const source = modules[mainModule]!
              const child = await import(
                /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`
              )
              return child.default.fetch()
            },
          }),
        }),
      },
    }

    const request = new Request('https://worker.test/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'try { return await fetchData({}) } catch { return "fallback" }',
        tools: [{ name: 'fetchData', description: 'd', inputSchema: {} }],
      }),
    })
    const response = await worker.fetch(request, env, mockExecutionContext)

    expect(response.status).toBe(200)
    const json =
      await readJson<Extract<ExecuteResponse, { status: 'need_tools' }>>(
        response,
      )
    expect(json.status).toBe('need_tools')
    expect(json.toolCalls).toHaveLength(1)
    expect(json.toolCalls[0]!.name).toBe('fetchData')
    expect(typeof json.continuationId).toBe('string')
  })

  it('returns TimeoutError when entrypoint.fetch exceeds timeout', async () => {
    // Capture the AbortSignal seen by the loaded Worker so we can assert that
    // the outer worker's AbortController actually fires `abort` on timeout.
    // (Request.signal is always non-null per spec, so `not.toBeNull()` would
    // be trivially true and prove nothing.)
    let receivedSignal: AbortSignal | null = null
    const env = {
      LOADER: {
        load: () => ({
          getEntrypoint: () => ({
            fetch: (req: Request) =>
              new Promise<Response>((_resolve, reject) => {
                receivedSignal = req.signal
                req.signal.addEventListener('abort', () => {
                  reject(new Error('aborted'))
                })
                // Never resolves on its own; relies on AbortSignal.
              }),
          }),
        }),
      },
    }

    const request = new Request('https://worker.test/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'while(true){}',
        tools: [],
        timeout: 50,
      }),
    })
    const response = await worker.fetch(request, env, mockExecutionContext)
    expect(receivedSignal).not.toBeNull()
    expect(receivedSignal!.aborted).toBe(true)

    expect(response.status).toBe(200)
    const json =
      await readJson<Extract<ExecuteResponse, { status: 'error' }>>(response)
    expect(json.status).toBe('error')
    expect(json.error.name).toBe('TimeoutError')
    expect(json.error.message).toContain('50ms')
  })

  it('returns 500 with RequestError when body is invalid JSON', async () => {
    const request = new Request('https://worker.test/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    })
    const response = await worker.fetch(request, {}, mockExecutionContext)

    expect(response.status).toBe(500)
    const json =
      await readJson<Extract<ExecuteResponse, { status: 'error' }>>(response)
    expect(json.status).toBe('error')
    expect(json.error.name).toBe('RequestError')
  })
})
