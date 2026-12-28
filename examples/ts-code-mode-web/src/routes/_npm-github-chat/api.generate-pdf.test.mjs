import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { Route } from './api.generate-pdf.ts'

test(
  'pdf export ignores urls embedded in message html',
  { timeout: 60_000 },
  async () => {
    let hits = 0
    const server = createServer((_req, res) => {
      hits += 1
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('hit')
    })
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve(undefined))
    })
    const address = server.address()
    if (address === null || typeof address === 'string') {
      throw new Error('probe server has no port')
    }
    const probe = `http://127.0.0.1:${address.port}/probe`

    try {
      const handlers = Route.options.server?.handlers
      if (!handlers || typeof handlers === 'function' || !handlers.POST) {
        throw new Error('PDF route has no POST handler')
      }
      const response = await handlers.POST({
        request: new Request('http://127.0.0.1/api/generate-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Notes',
            messages: [
              {
                id: 'm1',
                role: 'user',
                parts: [
                  {
                    type: 'text',
                    content: [
                      'Hello export',
                      `<img src="${probe}">`,
                      `<iframe src="${probe}"></iframe>`,
                      `<script src="${probe}"></script>`,
                    ].join('\n'),
                  },
                ],
              },
            ],
          }),
        }),
      })
      if (!(response instanceof Response)) {
        throw new Error('PDF route did not return a response')
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'application/pdf')
      assert.equal(String.fromCharCode(...bytes.slice(0, 5)), '%PDF-')
      assert.equal(hits, 0)
    } finally {
      await new Promise((resolve) => server.close(() => resolve(undefined)))
    }
  },
)
