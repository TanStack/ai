import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOllamaChat } from '@tanstack/ai-ollama'

/**
 * Starts one Ollama chat with no abort controller and stops reading after the
 * first text chunk. The local NDJSON server sends that chunk and then keeps
 * the response open, the way Ollama does while it generates. Returns whether
 * the server saw the request close.
 */
export const Route = createFileRoute('/api/ollama-early-stop')({
  server: {
    handlers: {
      POST: async () => {
        let markClosed: () => void
        const closed = new Promise<void>((resolve) => (markClosed = resolve))
        const stub = createServer((req, res) => {
          req.resume()
          res.on('close', () => markClosed())
          res.writeHead(200, { 'content-type': 'application/x-ndjson' })
          res.write(
            JSON.stringify({
              model: 'mistral',
              created_at: new Date().toISOString(),
              message: { role: 'assistant', content: 'Once upon a time' },
              done: false,
            }) + '\n',
          )
        })
        await new Promise<void>((resolve) =>
          stub.listen(0, '127.0.0.1', () => resolve()),
        )
        const { port } = stub.address() as { port: number }

        let requestClosed = false
        try {
          const adapter = createOllamaChat('mistral', {
            baseURL: `http://127.0.0.1:${port}`,
          })
          for await (const chunk of chat({
            threadId: 'ollama-early-stop',
            adapter,
            messages: [{ role: 'user', content: 'tell me a long story' }],
          })) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') break
          }
          requestClosed = await Promise.race([
            closed.then(() => true),
            new Promise<boolean>((resolve) =>
              setTimeout(() => resolve(false), 2000),
            ),
          ])
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          stub.closeAllConnections()
          stub.close()
        }

        return Response.json({ ok: true, requestClosed })
      },
    },
  },
})
