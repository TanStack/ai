import { once } from 'node:events'
import { createServer } from 'node:http'
import { generateTranscription } from '@tanstack/ai'
import { createGroqTranscription } from '@tanstack/ai-groq'
import { expect, test } from './fixtures'

test.describe('Groq transcription fetch and HTTP status', () => {
  test('uses config.fetch, composes wrapFetch, and attaches HTTP status on errors', async () => {
    const server = createServer((req, res) => {
      req.resume()
      const route = req.url?.split('/')[1]
      if (route === 'ok') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            text: `${req.headers['x-config'] ?? ''}/${req.headers['x-wrap'] ?? ''}`,
          }),
        )
      } else if (route === 'rate') {
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'slow down' } }))
      } else {
        res.writeHead(502, { 'content-type': 'text/plain' })
        res.end('Bad gateway')
      }
    })
    server.listen(0, '127.0.0.1')

    try {
      await once(server, 'listening')
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP address')
      }
      const args = {
        threadId: 'groq-transcription-e2e',
        audio: 'https://example.com/audio.mp3',
        debug: false,
      }
      const adapterFor = (route: string) =>
        createGroqTranscription('whisper-large-v3-turbo', 'fake-key', {
          baseURL: `http://127.0.0.1:${addr.port}/${route}`,
          fetch: (input, init) =>
            fetch(input, {
              ...init,
              headers: {
                ...(init?.headers as Record<string, string> | undefined),
                'x-config': 'configured',
              },
            }),
        })

      const okAdapter = adapterFor('ok')
      expect((await generateTranscription({ ...args, adapter: okAdapter })).text).toBe(
        'configured/',
      )

      const wrapped = await generateTranscription({
        ...args,
        adapter: okAdapter,
        wrapFetch: (next) => (input, init) =>
          next(input, {
            ...init,
            headers: {
              ...(init?.headers as Record<string, string> | undefined),
              'x-wrap': 'wrapped',
            },
          }),
      })
      expect(wrapped.text).toBe('configured/wrapped')

      await expect(
        generateTranscription({ ...args, adapter: adapterFor('rate') }),
      ).rejects.toMatchObject({ message: 'slow down', status: 429 })

      await expect(
        generateTranscription({ ...args, adapter: adapterFor('bad') }),
      ).rejects.toMatchObject({ message: 'Groq API error 502', status: 502 })

      let streamError: unknown
      for await (const chunk of generateTranscription({
        ...args,
        adapter: adapterFor('rate'),
        stream: true,
      })) {
        if (chunk.type === 'RUN_ERROR') {
          streamError = chunk
        }
      }
      expect(streamError).toMatchObject({ message: 'slow down', code: '429' })
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})
