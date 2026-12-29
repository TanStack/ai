import { createServer } from 'node:http'
import { createFileRoute } from '@tanstack/react-router'
import { generateTranscription } from '@tanstack/ai'
import { createGroqTranscription } from '@tanstack/ai-groq'
import type { Server } from 'node:http'

const DUMMY_KEY = 'gsk-e2e-test-dummy-key'

interface CapturedHeaders {
  configFetch: string | null
  wrapFetch: string | null
}

/**
 * Runs generateTranscription() with GroqTranscriptionAdapter against a local
 * mock server to verify config.fetch, wrapFetch composition, and non-2xx HTTP
 * status propagation on both promise rejections and streaming RUN_ERROR chunks.
 */
export const Route = createFileRoute('/api/groq-transcription-fetch')({
  server: {
    handlers: {
      POST: async () => {
        const { server, baseURL, lastHeaders } = await startMockGroqServer()
        try {
          const customFetch: typeof fetch = (input, init) => {
            const headers = new Headers(init?.headers)
            headers.set('x-config-fetch', 'from-config')
            return fetch(input, { ...init, headers })
          }

          const configAdapter = createGroqTranscription(
            'whisper-large-v3-turbo',
            DUMMY_KEY,
            {
              baseURL: `${baseURL}/ok`,
              fetch: customFetch,
            },
          )

          const directResult = await generateTranscription({
            threadId: 'groq-transcription-config-fetch',
            adapter: configAdapter,
            audio: 'https://example.com/clip.mp3',
            responseFormat: 'json',
          })
          const configFetchOnly = {
            text: directResult.text,
            headers: lastHeaders(),
          }

          const wrappedResult = await generateTranscription({
            threadId: 'groq-transcription-config-wrap-fetch',
            adapter: configAdapter,
            audio: 'https://example.com/clip.mp3',
            responseFormat: 'json',
            wrapFetch: (next) => (input, init) => {
              const headers = new Headers(init?.headers)
              headers.set('x-wrap-fetch', 'from-call')
              return next(input, { ...init, headers })
            },
          })
          const configFetchWrapped = {
            text: wrappedResult.text,
            headers: lastHeaders(),
          }

          const jsonErrorStatus = await captureError(
            `${baseURL}/rate-limited`,
            'groq-transcription-error-429',
          )
          const plainTextErrorStatus = await captureError(
            `${baseURL}/bad-gateway`,
            'groq-transcription-error-502',
          )

          let streamError: Record<string, unknown> = {}
          for await (const chunk of generateTranscription({
            threadId: 'groq-transcription-stream-429',
            adapter: createGroqTranscription(
              'whisper-large-v3-turbo',
              DUMMY_KEY,
              { baseURL: `${baseURL}/rate-limited` },
            ),
            audio: 'https://example.com/clip.mp3',
            responseFormat: 'json',
            stream: true,
          })) {
            if (chunk.type === 'RUN_ERROR') {
              streamError = {
                message: chunk.message,
                code: chunk.code,
              }
            }
          }

          return Response.json({
            configFetchOnly,
            configFetchWrapped,
            jsonErrorStatus,
            plainTextErrorStatus,
            streamError,
          })
        } finally {
          server.closeAllConnections()
          server.close()
        }
      },
    },
  },
})

async function captureError(
  baseURL: string,
  threadId: string,
): Promise<{ message?: string; status?: number }> {
  try {
    await generateTranscription({
      threadId,
      adapter: createGroqTranscription('whisper-large-v3-turbo', DUMMY_KEY, {
        baseURL,
      }),
      audio: 'https://example.com/clip.mp3',
      responseFormat: 'json',
    })
    return {}
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : String(error),
      status:
        error instanceof Error && 'status' in error
          ? (error as { status?: number }).status
          : undefined,
    }
  }
}

async function startMockGroqServer(): Promise<{
  server: Server
  baseURL: string
  lastHeaders: () => CapturedHeaders
}> {
  let latest: CapturedHeaders = { configFetch: null, wrapFetch: null }

  const server = createServer((req, res) => {
    req.resume()
    const readHeader = (name: string) => {
      const value = req.headers[name]
      return typeof value === 'string' ? value : null
    }
    latest = {
      configFetch: readHeader('x-config-fetch'),
      wrapFetch: readHeader('x-wrap-fetch'),
    }

    if (req.url === '/ok/audio/transcriptions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: 'transcribed ok' }))
      return
    }
    if (req.url === '/rate-limited/audio/transcriptions') {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }))
      return
    }
    res.writeHead(502, { 'content-type': 'text/plain' })
    res.end('Bad Gateway')
  })

  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  const { port } = server.address() as { port: number }
  return {
    server,
    baseURL: `http://127.0.0.1:${port}`,
    lastHeaders: () => ({ ...latest }),
  }
}
