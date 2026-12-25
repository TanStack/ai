import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOllamaChat } from '@tanstack/ai-ollama'

/**
 * Sends one Ollama chat with a `url` image source and returns the `images`
 * the server received. aimock does not expose the raw Ollama request, so a
 * throwaway local server records the body and answers with one NDJSON line.
 */
export const Route = createFileRoute('/api/ollama-image-url')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { url } = (await request.json()) as { url: string }
        const received: Array<unknown> = []
        const stub = createServer((req, res) => {
          let body = ''
          req.on('data', (chunk) => (body += chunk))
          req.on('end', () => {
            const parsed = JSON.parse(body) as {
              messages: Array<{ images?: Array<unknown> }>
            }
            received.push(...(parsed.messages[0]?.images ?? []))
            res.writeHead(200, { 'content-type': 'application/x-ndjson' })
            res.end(
              JSON.stringify({
                model: 'llama3.2-vision',
                created_at: new Date().toISOString(),
                message: { role: 'assistant', content: 'a guitar' },
                done: true,
                done_reason: 'stop',
              }) + '\n',
            )
          })
        })
        await new Promise<void>((resolve) =>
          stub.listen(0, '127.0.0.1', () => resolve()),
        )
        const { port } = stub.address() as { port: number }

        try {
          const adapter = createOllamaChat('llama3.2-vision', {
            baseURL: `http://127.0.0.1:${port}`,
          })
          for await (const _ of chat({
            threadId: 'ollama-image-url',
            adapter,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', content: 'what is this?' },
                  { type: 'image', source: { type: 'url', value: url } },
                ],
              },
            ],
          }))
            void _
        } catch (error) {
          return Response.json({
            ok: false,
            received,
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          stub.close()
        }

        return Response.json({ ok: true, received })
      },
    },
  },
})
