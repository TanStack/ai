import { createServer } from 'node:http'
import { text } from 'node:stream/consumers'
import { createMCPClient } from '@tanstack/ai-mcp'
import { createMCPServer, inMemoryListChangeBus } from '@tanstack/ai-mcp/server'
import { test, expect } from './fixtures'

test('MCP refreshes all three lists over one idle HTTP subscription and releases it on close', async () => {
  test.setTimeout(45_000)
  let updated = false
  let active = 0
  let keepalives = 0
  const bus = inMemoryListChangeBus()
  const server = createMCPServer({
    name: 'notes',
    version: '1',
    listChanges: {
      lists: ['tools', 'resources', 'prompts'],
      bus: {
        publish: bus.publish,
        subscribe(listener) {
          const unsubscribe = bus.subscribe(listener)
          active++
          return () => {
            active--
            unsubscribe()
          }
        },
      },
    },
    setup(mcp) {
      if (!updated) return
      mcp.registerTool('search', {}, () => ({ content: [] }))
      mcp.registerResource('note', 'notes://1', {}, () => ({ contents: [] }))
      mcp.registerPrompt('summary', {}, () => ({ messages: [] }))
    },
  })

  // Forward real socket disconnects to the Fetch handler.
  const http = createServer(async (req, res) => {
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const response = await server.fetch(
      new Request('http://localhost/mcp', {
        method: req.method,
        headers: new Headers(
          Object.entries(req.headersDistinct).flatMap(([name, values]) =>
            (values ?? []).map((value): [string, string] => [name, value]),
          ),
        ),
        body: await text(req),
        signal: controller.signal,
      }),
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) {
      for await (const chunk of response.body) {
        if (new TextDecoder().decode(chunk).startsWith(': keepalive'))
          keepalives++
        res.write(chunk)
      }
    }
    res.end()
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') throw new Error('Missing port')
  try {
    const changes: Array<string> = []
    const client = await createMCPClient({
      transport: { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` },
      onToolListChanged: () => changes.push('tools'),
      onResourceListChanged: () => changes.push('resources'),
      onPromptListChanged: () => changes.push('prompts'),
    })
    try {
      expect(active).toBe(1)
      expect(await client.tools()).toEqual([])
      expect(await client.resources()).toEqual([])
      expect(await client.prompts()).toEqual([])
      await expect.poll(() => keepalives, { timeout: 22_000 }).toBe(1)
      expect(changes).toEqual([])
      updated = true
      for (const list of ['tools', 'resources', 'prompts'] as const) {
        await server.publishListChanged(list)
      }
      await expect
        .poll(() => changes)
        .toEqual(['tools', 'resources', 'prompts'])
      expect((await client.tools()).map((t) => t.name)).toEqual(['search'])
      expect((await client.resources()).map((r) => r.uri)).toEqual([
        'notes://1',
      ])
      expect((await client.prompts()).map((p) => p.name)).toEqual(['summary'])
    } finally {
      await client.close()
    }
    await expect.poll(() => active).toBe(0)
  } finally {
    http.close()
    http.closeAllConnections()
  }
})
