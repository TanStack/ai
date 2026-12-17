import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { chat, getChunkRunId } from '@tanstack/ai'
import { createOllamaChat } from '@tanstack/ai-ollama'
import type { Server } from 'node:http'
import type { StreamChunk } from '@tanstack/ai'

interface RunResult {
  events: Array<string>
  text: string
  finishCount: number
  errorCount: number
  errorCode: string
  startedRunId: string
  errorRunId: string
}

/**
 * Runs chat() against an Ollama stream whose body ends after some content,
 * before a chunk with `done: true`. aimock always finishes Ollama streams, so
 * this route serves the NDJSON stream itself from a throwaway local server.
 */
export const Route = createFileRoute('/api/ollama-incomplete-stream')({
  server: {
    handlers: {
      POST: async () => {
        const { server, baseURL } = await startStreamWithoutDone()
        try {
          return Response.json(await runChat(baseURL))
        } finally {
          server.close()
        }
      },
    },
  },
})

/** A local server whose chat stream sends one content chunk and no `done` chunk. */
async function startStreamWithoutDone(): Promise<{
  server: Server
  baseURL: string
}> {
  const server = createServer((req, res) => {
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
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  const { port } = server.address() as { port: number }
  return { server, baseURL: `http://127.0.0.1:${port}` }
}

/** Runs chat() on the Ollama server at `baseURL` and records what it emits. */
async function runChat(baseURL: string): Promise<RunResult> {
  const result: RunResult = {
    events: [],
    text: '',
    finishCount: 0,
    errorCount: 0,
    errorCode: '',
    startedRunId: '',
    errorRunId: '',
  }
  try {
    for await (const event of chat({
      threadId: 'ollama-incomplete-stream',
      adapter: createOllamaChat('mistral', { baseURL }),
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
      recordEvent(result, event)
    }
  } catch {
    // The RUN_ERROR event already reported the failure.
  }
  return result
}

/** Adds one stream event to `result`: its type, text, and run ids. */
function recordEvent(result: RunResult, event: StreamChunk): void {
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
