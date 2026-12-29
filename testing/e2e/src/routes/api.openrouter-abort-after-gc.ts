import { createServer } from 'node:http'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenRouterText } from '@tanstack/ai-openrouter'

/**
 * Starts one OpenRouter chat against a local server that never answers, runs
 * the garbage collector, and aborts the chat. Returns whether the server saw
 * the request close.
 */
export const Route = createFileRoute('/api/openrouter-abort-after-gc')({
  server: {
    handlers: {
      POST: async () => {
        setFlagsFromString('--expose_gc')
        const gc: () => void = runInNewContext('gc')

        let markReceived: () => void
        const received = new Promise<void>(
          (resolve) => (markReceived = resolve),
        )
        let markClosed: () => void
        const closed = new Promise<void>((resolve) => (markClosed = resolve))
        const stub = createServer((_req, res) => {
          res.on('close', () => markClosed())
          markReceived()
        })
        await new Promise<void>((resolve) =>
          stub.listen(0, '127.0.0.1', () => resolve()),
        )
        const { port } = stub.address() as { port: number }

        const abortController = new AbortController()
        const run = (async () => {
          for await (const _ of chat({
            threadId: 'openrouter-abort-after-gc',
            adapter: createOpenRouterText('openai/gpt-5.2', 'sk-e2e-dummy', {
              serverURL: `http://127.0.0.1:${port}/api/v1`,
            }),
            messages: [{ role: 'user', content: 'Hello' }],
            abortController,
          })) {
            // drain
          }
        })()

        await received
        gc()
        abortController.abort()
        const requestClosed = await Promise.race([
          closed.then(() => true),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 2000),
          ),
        ])

        stub.closeAllConnections()
        stub.close()
        await run.catch(() => {})
        return Response.json({ requestClosed })
      },
    },
  },
})
