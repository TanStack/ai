import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createGeminiChat } from '@tanstack/ai-gemini'

const model = 'gemini-2.5-flash'

/**
 * Starts one Gemini chat and stops reading after the first text chunk. The
 * local SSE server sends that chunk and then keeps the response open, the way
 * Gemini does while it generates. `?signal=1` also passes an abort controller
 * that nobody aborts. Returns whether the server saw the request close.
 */
export const Route = createFileRoute('/api/gemini-early-stop')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const withSignal =
          new URL(request.url).searchParams.get('signal') === '1'
        let markClosed: () => void
        const closed = new Promise<void>((resolve) => (markClosed = resolve))
        const stub = createServer((req, res) => {
          req.resume()
          res.on('close', () => markClosed())
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          const chunk = {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Once upon a time' }],
                },
                index: 0,
              },
            ],
            modelVersion: model,
          }
          res.write(`data: ${JSON.stringify(chunk)}\r\n\r\n`)
        })
        await new Promise<void>((resolve) =>
          stub.listen(0, '127.0.0.1', () => resolve()),
        )
        const { port } = stub.address() as { port: number }

        let requestClosed = false
        try {
          const adapter = createGeminiChat(model, 'test-placeholder', {
            httpOptions: { baseUrl: `http://127.0.0.1:${port}` },
          })
          for await (const chunk of chat({
            threadId: 'gemini-early-stop',
            adapter,
            messages: [{ role: 'user', content: 'tell me a long story' }],
            ...(withSignal && { abortController: new AbortController() }),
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
