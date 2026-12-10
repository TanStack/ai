import { createServer } from 'node:http'
import { createHarnessClient } from '@tanstack/ai-harness/client'
import { createSessionView } from '@tanstack/ai-harness/view'
import { test, expect } from './fixtures'

test('disposing a harness view closes its pending HTTP reads', async () => {
  const requested: Array<string> = []
  const closed: Array<string> = []
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    requested.push(path)
    response.once('close', () => closed.push(path))
    // Hold each response open until the client closes it.
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing HTTP test server port')
  }
  const view = createSessionView(
    createHarnessClient({
      url: `http://127.0.0.1:${address.port}`,
      threadId: 'dispose-reads',
    }),
  )

  try {
    await expect
      .poll(() => [...requested].sort())
      .toEqual(['/describe', '/snapshot'])
    view.dispose()
    await expect
      .poll(() => [...closed].sort())
      .toEqual(['/describe', '/snapshot'])
    await view.ready
    expect([...requested].sort()).toEqual(['/describe', '/snapshot'])
  } finally {
    view.dispose()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    await view.ready
  }
})
