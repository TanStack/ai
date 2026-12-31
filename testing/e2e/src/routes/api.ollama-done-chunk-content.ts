import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOllamaChat } from '@tanstack/ai-ollama'

/**
 * Streams one Ollama chat whose last text arrives on the final `done: true`
 * chunk. Ollama does this with text its parsers held back while it looked like
 * the start of a tool call or a think tag. aimock never puts content on the
 * done chunk, so this route serves the NDJSON stream itself from a throwaway
 * local server.
 *
 * With `{ scenario: 'only-done' }` the done chunk carries the only text of the
 * reply; with `{ scenario: 'split' }` the reply starts on an earlier chunk;
 * with `{ scenario: 'thinking' }` the done chunk also carries the thinking.
 * Returns the joined text, the order of the chunk types and the finish reason.
 */
export const Route = createFileRoute('/api/ollama-done-chunk-content')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { scenario } = (await request.json().catch(() => ({}))) as {
          scenario?: 'only-done' | 'split' | 'thinking'
        }
        const before = scenario === 'split' ? 'Sure, ' : ''
        const onDone =
          scenario === 'split' ? '{not a call}' : 'Sure, {not a call}'

        const stub = createServer((req, res) => {
          req.resume()
          res.writeHead(200, { 'content-type': 'application/x-ndjson' })
          const base = {
            model: 'mistral',
            created_at: new Date().toISOString(),
          }
          res.write(
            JSON.stringify({
              ...base,
              message: { role: 'assistant', content: before },
              done: false,
            }) + '\n',
          )
          res.end(
            JSON.stringify({
              ...base,
              message: {
                role: 'assistant',
                content: onDone,
                ...(scenario === 'thinking' && { thinking: 'Braces it is.' }),
              },
              done: true,
              done_reason: 'stop',
              prompt_eval_count: 9,
              eval_count: 6,
            }) + '\n',
          )
        })
        await new Promise<void>((resolve) =>
          stub.listen(0, '127.0.0.1', () => resolve()),
        )
        const { port } = stub.address() as { port: number }

        let runError: Record<string, unknown> | undefined
        let finishReason: string | null | undefined
        let text = ''
        const types: Array<string> = []
        try {
          const adapter = createOllamaChat('mistral', {
            baseURL: `http://127.0.0.1:${port}`,
          })
          for await (const chunk of chat({
            threadId: 'ollama-done-chunk-content',
            adapter,
            messages: [{ role: 'user', content: 'answer in braces' }],
          })) {
            types.push(chunk.type)
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
            if (chunk.type === 'RUN_ERROR') runError = { code: chunk.code }
            if (chunk.type === 'RUN_FINISHED') {
              finishReason = chunk.metadata?.tanstack?.finishReason
            }
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          stub.close()
        }

        return Response.json({ ok: true, runError, finishReason, text, types })
      },
    },
  },
})
