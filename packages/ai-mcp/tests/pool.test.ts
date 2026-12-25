import { describe, expect, it } from 'vitest'
import {
  InMemoryTransport,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/client'
import { Server } from '@modelcontextprotocol/server'
import { DuplicateToolNameError } from '../src/errors'
import { createMCPClients } from '../src/pool'
import { inMemoryMCPEventStore } from '../src/events/memory-store'
import { createTestEventsServer } from './helpers/events-server'
import {
  makeServerWithMismatchedResource,
  makeServerWithResource,
  makeServerWithWeatherTool,
} from './helpers/in-memory-server'
import type { Transport } from '@modelcontextprotocol/client'

describe('createMCPClients', () => {
  it('connects to many servers and flattens auto-prefixed tools', async () => {
    const a = await makeServerWithWeatherTool()
    const b = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: { transport: a.clientTransport },
      beta: { transport: b.clientTransport },
    })
    const names = (await pool.tools()).map((t) => t.name)
    expect(names).toContain('alpha_get_weather')
    expect(names).toContain('beta_get_weather') // no collision despite same server tool name
  })

  it('passes experimental_events through to each client', async () => {
    const events = createTestEventsServer({ verify: 'skip' })
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    await events.server.connect(serverTransport)
    await using pool = await createMCPClients({
      a: {
        transport: clientTransport,
        experimental_events: { store: inMemoryMCPEventStore() },
      },
    })
    const listed = await pool.clients.a!.experimental_events!.list()
    expect(listed.map((item) => item.name)).toEqual(['incident.created'])
  })

  it('exposes typed per-server access via .clients', async () => {
    const a = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: { transport: a.clientTransport },
    })

    expect(await pool.clients.alpha!.tools()).toBeDefined()
  })

  it('forwards ToolsOptions (lazy) to every server', async () => {
    const a = await makeServerWithWeatherTool()
    const b = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: { transport: a.clientTransport },
      beta: { transport: b.clientTransport },
    })
    const tools = await pool.tools({ lazy: true })
    expect(tools.length).toBeGreaterThan(0)
    expect(tools.every((t) => t.lazy === true)).toBe(true)
  })

  it('names the failing server by config key when tools() discovery fails', async () => {
    const a = await makeServerWithWeatherTool()
    const b = await makeServerWithWeatherTool()
    const pool = await createMCPClients({
      alpha: { transport: a.clientTransport },
      beta: { transport: b.clientTransport },
    })
    // Force a per-server discovery failure after connect.

    await pool.clients.beta!.close()
    await expect(pool.tools()).rejects.toThrow(
      /Failed to list tools from MCP server\(s\): beta/,
    )
    await pool.close()
  })

  it('throws when every resources() call rejects', async () => {
    const a = await makeServerWithWeatherTool()
    const b = await makeServerWithWeatherTool()
    const pool = await createMCPClients({
      alpha: { transport: a.clientTransport },
      beta: { transport: b.clientTransport },
    })
    await pool.clients.alpha!.close()
    await pool.clients.beta!.close()
    await expect(pool.resources()).rejects.toThrow(
      /Failed to list MCP resources from any pooled client/,
    )
    await pool.close()
  })

  it('lists resources from a resource server when a tools-only server is also in the pool', async () => {
    const toolsOnly = await makeServerWithWeatherTool()
    const res = await makeServerWithResource()
    await using pool = await createMCPClients({
      tools: { transport: toolsOnly.clientTransport },
      res: { transport: res.clientTransport },
    })
    const listed = await pool.resources()
    expect(listed.map((item) => item.uri)).toEqual(['file:///hello.txt'])
  })

  it('readResource routes to the owning client and returns its result', async () => {
    // alpha has no resources; res owns file:///hello.txt. The pool tries each
    // client and returns the first success, so it must reach `res`.
    const alpha = await makeServerWithWeatherTool()
    const res = await makeServerWithResource()
    await using pool = await createMCPClients({
      alpha: { transport: alpha.clientTransport },
      res: { transport: res.clientTransport },
    })
    const read = await pool.readResource('file:///hello.txt')
    expect(read.contents[0]).toMatchObject({
      uri: 'file:///hello.txt',
      text: 'hello from resource',
    })
  })

  it('readResource skips a client that resolves but returns a non-matching uri', async () => {
    // `mismatch` resolves the read without error but stamps a DIFFERENT uri on
    // its contents; the pool must skip it and reach the owning `res` server.
    const mismatch = await makeServerWithMismatchedResource()
    const res = await makeServerWithResource()
    await using pool = await createMCPClients({
      // mismatch first so it's tried before the owning server
      mismatch: { transport: mismatch.clientTransport },
      res: { transport: res.clientTransport },
    })
    const read = await pool.readResource('file:///hello.txt')
    expect(read.contents[0]).toMatchObject({
      uri: 'file:///hello.txt',
      text: 'hello from resource',
    })
  })

  it('readResource throws when no client can resolve the uri', async () => {
    const alpha = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: { transport: alpha.clientTransport },
    })
    await expect(pool.readResource('file:///missing.txt')).rejects.toThrow()
  })

  it('readResource: when a client throws, surfaces the last error as cause', async () => {
    // alpha has no resources → its readResource throws. With no owning server,
    // the thrown error must be attached as `cause` (not left undefined).
    const alpha = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: { transport: alpha.clientTransport },
    })
    const err: unknown = await pool
      .readResource('file:///missing.txt')
      .catch((e: unknown) => e)
    if (!(err instanceof Error)) throw new Error('expected an Error')
    expect(err.cause).toBeInstanceOf(Error)
  })

  it('readResource: when all clients resolve but none owns the uri, throws without a cause', async () => {
    // `mismatch` resolves the read WITHOUT throwing but stamps a different uri,
    // so no client owns `file:///hello.txt`. No error was thrown, so there is
    // no `cause` to attach — the message must explain the uri is unowned.
    const mismatch = await makeServerWithMismatchedResource()
    await using pool = await createMCPClients({
      mismatch: { transport: mismatch.clientTransport },
    })
    const err: unknown = await pool
      .readResource('file:///hello.txt')
      .catch((e: unknown) => e)
    if (!(err instanceof Error)) throw new Error('expected an Error')
    expect(err.message).toMatch(/no configured MCP server owns/)
    expect(err.cause).toBeUndefined()
  })

  it('readResource routes the read to the server whose prefix matches serverId', async () => {
    const alpha = await makeNamedResourceServer('alpha')
    const beta = await makeNamedResourceServer('beta')
    await using pool = await createMCPClients({
      alpha: { transport: alpha.clientTransport },
      beta: { transport: beta.clientTransport },
    })
    const read = await pool.readResource('ui://w', { serverId: 'beta' })
    expect(read.contents[0]).toMatchObject({ uri: 'ui://w', text: 'beta' })
    expect(alpha.reads).toEqual([])
  })

  it('readResource passes meta to the owner only', async () => {
    const alpha = await makeNamedResourceServer('alpha')
    const beta = await makeNamedResourceServer('beta')
    await using pool = await createMCPClients({
      alpha: { transport: alpha.clientTransport },
      beta: { transport: beta.clientTransport },
    })
    await pool.readResource('ui://w', { serverId: 'beta', meta: readMeta })
    expect(beta.reads).toHaveLength(1)
    expect(beta.reads[0]).toMatchObject(readMeta)
    expect(alpha.reads).toEqual([])
  })

  it('readResource tries each server, with meta, when serverId matches no client', async () => {
    const alpha = await makeNamedResourceServer('alpha')
    const beta = await makeNamedResourceServer('beta')
    await using pool = await createMCPClients({
      alpha: { transport: alpha.clientTransport },
      beta: { transport: beta.clientTransport },
    })
    const read = await pool.readResource('ui://w', {
      serverId: 'nope',
      meta: readMeta,
    })
    expect(read.contents[0]).toMatchObject({ uri: 'ui://w', text: 'alpha' })
    expect(alpha.reads[0]).toMatchObject(readMeta)
  })

  it('readResource rejects with the owner error and does not try other servers', async () => {
    const alpha = await makeNamedResourceServer('alpha')
    const beta = await makeNamedResourceServer('beta', { fail: true })
    await using pool = await createMCPClients({
      alpha: { transport: alpha.clientTransport },
      beta: { transport: beta.clientTransport },
    })
    await expect(
      pool.readResource('ui://w', { serverId: 'beta' }),
    ).rejects.toThrow(/beta failed/)
    expect(alpha.reads).toEqual([])
  })

  it('getServers() returns each server descriptor keyed by config key', async () => {
    const a = await makeServerWithWeatherTool()
    const b = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: { transport: a.clientTransport },
      beta: { transport: b.clientTransport, prefix: 'wx' },
    })
    // transport is undefined here because these clients are built from
    // in-memory Transport instances (single-use, not reconnectable); only
    // serializable configs are retained. The keying (config key) and prefix
    // resolution (default = config key vs explicit) are what this asserts.
    expect(pool.getServers()).toEqual({
      alpha: { transport: undefined, prefix: 'alpha' },
      beta: { transport: undefined, prefix: 'wx' },
    })
  })

  it('closes already-connected clients and throws if one server fails', async () => {
    const a = await makeServerWithWeatherTool()
    // Wrap alpha's transport close so we can assert cleanup actually ran.
    const originalClose = a.clientTransport.close.bind(a.clientTransport)
    let alphaClosed = false
    a.clientTransport.close = async () => {
      alphaClosed = true
      await originalClose()
    }
    const broken: Transport = {
      start: async () => {
        throw new Error('nope')
      },
      send: async () => {},
      close: async () => {},
    }
    await expect(
      createMCPClients({
        alpha: { transport: a.clientTransport },
        beta: { transport: broken },
      }),
    ).rejects.toThrow(/beta/)
    expect(alphaClosed).toBe(true)
  })

  it('lists tools from a spec 2026 server and a spec 2025 server', async () => {
    const modern = await makeModernWeatherTransport()
    const legacy = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      modern: { transport: modern },
      legacy: { transport: legacy.clientTransport },
    })
    const names = (await pool.tools()).map((tool) => tool.name).sort()
    expect(names).toEqual(['legacy_get_weather', 'modern_get_weather'])
  })

  it('names each server tools with its own toolName', async () => {
    const a = await makeServerWithWeatherTool()
    const b = await makeServerWithWeatherTool()
    const alphaName = (tool: { name: string }) => `mcp__alpha__${tool.name}`
    await using pool = await createMCPClients({
      alpha: { transport: a.clientTransport, toolName: alphaName },
      beta: {
        transport: b.clientTransport,
        toolName: (tool) => `mcp__beta__${tool.name}`,
      },
    })
    const names = (await pool.tools()).map((tool) => tool.name).sort()
    expect(names).toEqual(['mcp__alpha__get_weather', 'mcp__beta__get_weather'])
    expect(pool.getServers().alpha).toStrictEqual({
      transport: undefined,
      prefix: 'alpha',
      toolName: alphaName,
    })
  })

  it('throws DuplicateToolNameError when toolName gives two servers one name', async () => {
    const a = await makeServerWithWeatherTool()
    const b = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: { transport: a.clientTransport, toolName: (tool) => tool.name },
      beta: { transport: b.clientTransport, toolName: (tool) => tool.name },
    })
    await expect(pool.tools()).rejects.toThrow(DuplicateToolNameError)
  })

  it('reports each server requestOptions on getServers()', async () => {
    const a = await makeServerWithWeatherTool()
    await using pool = await createMCPClients({
      alpha: {
        transport: a.clientTransport,
        requestOptions: { timeout: 5000 },
      },
    })
    expect(pool.getServers()).toStrictEqual({
      alpha: {
        transport: undefined,
        prefix: 'alpha',
        requestOptions: { timeout: 5000 },
      },
    })
  })
})

const readMeta = { 'acme.com/tenant': 't1' }

// A raw server that serves every uri and puts its own name in the text.
// It keeps the `_meta` of each resources/read that it gets.
async function makeNamedResourceServer(
  name: string,
  options?: { fail?: boolean },
) {
  const reads: Array<unknown> = []
  const server = new Server(
    { name, version: '1.0.0' },
    { capabilities: { resources: {} } },
  )
  server.setRequestHandler('resources/read', (request) => {
    reads.push(request.params._meta)
    if (options?.fail) throw new Error(`${name} failed`)
    return { contents: [{ uri: request.params.uri, text: name }] }
  })
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  return { clientTransport, reads }
}

// The server has no public setter for the negotiated era, so the test sets it.
async function makeModernWeatherTransport() {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  const server = new Server(
    { name: 'modern-weather', version: '1.0.0' },
    {
      capabilities: { tools: {} },
      supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS, '2026-07-28'],
    },
  )
  Object.assign(server, { _negotiatedProtocolVersion: '2026-07-28' })
  server.setRequestHandler('tools/list', () => ({
    tools: [
      {
        name: 'get_weather',
        description: 'Get weather for a city',
        inputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
        },
      },
    ],
  }))
  server.setRequestHandler('tools/call', () => ({
    content: [{ type: 'text' as const, text: 'Sunny' }],
  }))
  await server.connect(serverTransport)
  return clientTransport
}
