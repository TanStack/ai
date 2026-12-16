import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { chat, getChunkRunId } from '@tanstack/ai'
import { createOllamaChat } from '@tanstack/ai-ollama'

/**
 * Runs chat() against an Ollama stream whose body ends after some content,
 * before a chunk with `done: true`. aimock always finishes Ollama streams, so
 * this route serves the NDJSON stream itself from a throwaway local server.
 */
export const Route = createFileRoute('/api/ollama-incomplete-stream')({
  server: {
    handlers: {
      POST: async () => {
        const stub = createServer((req, res) => {
          req.resume()
          res.writeHead(200, { 'content-type': 'application/x-ndjson' })
          res.end(
            JSON.stringify({
              model: 'mistral',
              created_at: new Date().toISOString(),
              message: { role: 'assistant', content: 'partial' },
              done: false,
            }) + '\n',
          )
        })
        await new Promise<void>((resolve) =>
          stub.listen(0, '127.0.0.1', () => resolve()),
        )
        const { port } = stub.address() as { port: number }

        const result = {
          events: new Array<string>(),
          text: '',
          finishCount: 0,
          errorCount: 0,
          errorCode: '',
          startedRunId: '',
          errorRunId: '',
        }
        try {
          const adapter = createOllamaChat('mistral', {
            baseURL: `http://127.0.0.1:${port}`,
          })
          for await (const event of chat({
            threadId: 'ollama-incomplete-stream',
            adapter,
            messages: [{ role: 'user', content: 'Reply' }],
            middleware: [
              {
                name: 'observe',
                onFinish: () => {
                  result.finishCount++
                },
                onError: () => {
                  result.errorCount++
                },
              },
            ],
          })) {
            result.events.push(event.type)
            if (event.type === 'TEXT_MESSAGE_CONTENT') {
              result.text += event.delta
            }
            if (event.type === 'RUN_STARTED') {
              result.startedRunId = event.runId
            }
            if (event.type === 'RUN_ERROR') {
              result.errorCode = event.code ?? ''
              result.errorRunId = getChunkRunId(event) ?? ''
            }
          }
        } catch {
          // The RUN_ERROR above already reported the failure.
        } finally {
          stub.close()
        }
        return Response.json(result)
      },
    },
  },
})
