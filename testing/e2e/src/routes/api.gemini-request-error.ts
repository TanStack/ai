import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createGeminiChat } from '@tanstack/ai-gemini'
import { createGeminiTextInteractions } from '@tanstack/ai-gemini/experimental'
import type { AnyTextAdapter } from '@tanstack/ai'
import type { Server } from 'node:http'

const DUMMY_KEY = 'e2e-test-dummy-key'

const ERROR_BODY = {
  error: {
    code: 429,
    message: 'Resource has been exhausted (e.g. check quota).',
    status: 'RESOURCE_EXHAUSTED',
  },
}

/**
 * Runs the chat and Interactions adapters against a local server that answers 429,
 * so each RUN_ERROR comes from the real Gemini client.
 */
export const Route = createFileRoute('/api/gemini-request-error')({
  server: {
    handlers: {
      POST: async () => {
        const { server, baseURL } = await startRateLimitedServer()
        try {
          return Response.json({
            chat: await runChat(
              createGeminiChat('gemini-2.5-flash', DUMMY_KEY, { baseURL }),
            ),
            interactions: await runChat(
              createGeminiTextInteractions('gemini-2.5-flash', DUMMY_KEY, {
                baseURL,
              }),
            ),
          })
        } finally {
          server.closeAllConnections()
          server.close()
        }
      },
    },
  },
})

/** A local server that answers every request with a 429 and ERROR_BODY. */
async function startRateLimitedServer(): Promise<{
  server: Server
  baseURL: string
}> {
  const server = createServer((req, res) => {
    req.resume()
    // Without this header the Interactions client retries a 429 four times.
    res.writeHead(429, {
      'content-type': 'application/json',
      'x-should-retry': 'false',
    })
    res.end(JSON.stringify(ERROR_BODY))
  })
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  const { port } = server.address() as { port: number }
  return { server, baseURL: `http://127.0.0.1:${port}` }
}

/** Runs chat() with `adapter` and returns its RUN_ERROR message and status. */
async function runChat(
  adapter: AnyTextAdapter,
): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {}
  try {
    for await (const event of chat({
      threadId: 'gemini-request-error',
      adapter,
      messages: [{ role: 'user', content: 'Reply' }],
    })) {
      if (event.type === 'RUN_ERROR') {
        result.message = event.message
        result.status = event.metadata?.tanstack?.status
      }
    }
  } catch {
    // The RUN_ERROR event already reported the failure.
  }
  return result
}
