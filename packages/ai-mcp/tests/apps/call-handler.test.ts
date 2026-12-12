import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MCPClient } from '../../src/client'
import type { MCPClients } from '../../src/pool'
import type { TransportConfig } from '../../src/transport'

const callToolMock = vi.fn(async () => ({
  content: [{ type: 'text', text: 'ok' }],
}))
const closeMock = vi.fn(async () => {})

// tools() returns ServerTool-like objects: at least `name` and optionally
// `metadata.mcp.serverToolName` (the UNPREFIXED server-native tool name).
type MockTool = {
  name: string
  needsApproval?: boolean
  metadata?: { mcp?: { serverToolName?: string } }
}
// Per-test variable so individual tests can override the exposed tool list.
let mockToolsList: Array<MockTool> = [{ name: 'place_order' }]

vi.mock('../../src/client', () => ({
  createMCPClient: vi.fn(async () => ({
    tools: async () => mockToolsList,
    callTool: callToolMock,
    close: closeMock,
  })),
}))

import { createMcpAppCallHandler } from '../../src/apps/call-handler'
import { createMCPClient } from '../../src/client'
import { inMemoryMcpSessionStore } from '../../src/apps/session-store'

type TransportDescriptor = TransportConfig
type ServerInfo = {
  transport: TransportDescriptor | undefined
  prefix: string | undefined
  toolFilter?: (tool: { name: string }) => boolean
  needsApproval?: (tool: { name: string }) => boolean
  toolName?: (tool: { name: string }) => string
  requestOptions?: { timeout?: number; resetTimeoutOnProgress?: boolean }
}

// A method the call handler must never reach in these tests. Calling it is a
// test bug, so it fails loudly instead of silently returning undefined.
function unreached(method: string) {
  return vi.fn(() => {
    throw new Error(`unexpected call to ${method}() in call-handler test`)
  })
}

// Fake pool. The handler only reads `getServers` from a pool (detected
// structurally via `'getServers' in entry`); the remaining members are present
// so the object genuinely satisfies MCPClients — no cast needed — but throw if
// ever exercised.
function fakePool(servers: Record<string, ServerInfo>): MCPClients {
  return {
    clients: {},
    tools: unreached('tools'),
    readResource: unreached('readResource'),
    resources: unreached('resources'),
    getPrompt: unreached('getPrompt'),
    getServers: () => servers,
    close: unreached('close'),
    [Symbol.asyncDispose]: unreached('asyncDispose'),
  }
}

// Fake single client. The handler only reads `getInfo`; the rest are real
// members that throw if reached.
function fakeClient(info: ServerInfo): MCPClient {
  return {
    capabilities: {},
    tools: unreached('tools'),
    resources: unreached('resources'),
    readResource: unreached('readResource'),
    resourceTemplates: unreached('resourceTemplates'),
    prompts: unreached('prompts'),
    getPrompt: unreached('getPrompt'),
    callTool: unreached('callTool'),
    request: unreached('request'),
    getDiscoverResult: unreached('getDiscoverResult'),
    getInfo: () => info,
    close: unreached('close'),
    [Symbol.asyncDispose]: unreached('asyncDispose'),
  }
}

const WEATHER_HTTP: ServerInfo = {
  transport: { type: 'http', url: 'https://x/mcp' },
  prefix: 'weather',
}

// The most common fixture: a handler over a single-server `weather` pool.
// `extra` threads through store/allowTool for the tests that need them.
function weatherPoolHandler(
  extra: Partial<Parameters<typeof createMcpAppCallHandler>[0]> = {},
) {
  return createMcpAppCallHandler({
    clients: fakePool({ weather: WEATHER_HTTP }),
    ...extra,
  })
}

describe('createMcpAppCallHandler', () => {
  beforeEach(() => {
    // Reset module-level mocks so tests don't depend on file order.
    callToolMock.mockClear()
    closeMock.mockClear()
    vi.mocked(createMCPClient).mockClear()
    mockToolsList = [{ name: 'place_order' }]
  })

  it('pool path: reconnects, enforces native-name allowlist, calls the tool, and closes', async () => {
    const handler = weatherPoolHandler()
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
      args: { qty: 1 },
    })
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
    })
    expect(callToolMock).toHaveBeenCalledWith('place_order', { qty: 1 })
    expect(closeMock).toHaveBeenCalled()
  })

  it('reconnects with the client toolFilter so widgets see the same tools as the model', async () => {
    const toolFilter = (tool: { name: string }) => tool.name !== 'place_order'
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, toolFilter } }),
    })
    await handler({ threadId: 't1', serverId: 'weather', toolName: 'x' })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      toolFilter,
    })
  })

  it('keeps the client toolFilter when a store returns a descriptor without it', async () => {
    // A persistent store serializes descriptors, and a function does not survive that.
    const toolFilter = (tool: { name: string }) => tool.name !== 'place_order'
    const store = inMemoryMcpSessionStore()
    await store.set('t1', { weather: JSON.parse(JSON.stringify(WEATHER_HTTP)) })
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, toolFilter } }),
      store,
    })
    await handler({ threadId: 't1', serverId: 'weather', toolName: 'x' })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      toolFilter,
    })
  })

  it('rejects a tool that the client needsApproval marks, without calling callTool', async () => {
    // A widget call has no approval step, so it must not run a tool that the
    // model can run only after approval.
    const needsApproval = (tool: { name: string }) =>
      tool.name === 'place_order'
    mockToolsList = [{ name: 'place_order', needsApproval: true }]
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, needsApproval } }),
    })
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
    })
    expect(res).toEqual({
      ok: false,
      error: 'Tool needs approval: place_order',
    })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      needsApproval,
    })
    expect(callToolMock).not.toHaveBeenCalled()
  })

  it('keeps the client needsApproval when a store returns a descriptor without it', async () => {
    const needsApproval = (tool: { name: string }) =>
      tool.name === 'place_order'
    const store = inMemoryMcpSessionStore()
    await store.set('t1', { weather: JSON.parse(JSON.stringify(WEATHER_HTTP)) })
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, needsApproval } }),
      store,
    })
    await handler({ threadId: 't1', serverId: 'weather', toolName: 'x' })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      needsApproval,
    })
  })

  it('reconnects with the client toolName', async () => {
    const toolName = (tool: { name: string }) => `mcp__weather__${tool.name}`
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, toolName } }),
    })
    await handler({ threadId: 't1', serverId: 'weather', toolName: 'x' })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      toolName,
    })
  })

  it('keeps the client toolName when a store returns a descriptor without it', async () => {
    const toolName = (tool: { name: string }) => `mcp__weather__${tool.name}`
    const store = inMemoryMcpSessionStore()
    await store.set('t1', { weather: JSON.parse(JSON.stringify(WEATHER_HTTP)) })
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, toolName } }),
      store,
    })
    await handler({ threadId: 't1', serverId: 'weather', toolName: 'x' })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      toolName,
    })
  })

  it('reconnects with the client requestOptions', async () => {
    const requestOptions = { timeout: 5000 }
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, requestOptions } }),
    })
    await handler({ threadId: 't1', serverId: 'weather', toolName: 'x' })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      requestOptions,
    })
  })

  it('keeps the client requestOptions when a store returns a descriptor without them', async () => {
    const requestOptions = { timeout: 5000 }
    const store = inMemoryMcpSessionStore()
    await store.set('t1', { weather: JSON.parse(JSON.stringify(WEATHER_HTTP)) })
    const handler = createMcpAppCallHandler({
      clients: fakePool({ weather: { ...WEATHER_HTTP, requestOptions } }),
      store,
    })
    await handler({ threadId: 't1', serverId: 'weather', toolName: 'x' })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
      requestOptions,
    })
  })

  it('single-client path: defaults to the sole unnamed client when serverId is undefined', async () => {
    const handler = createMcpAppCallHandler({
      clients: fakeClient({
        transport: { type: 'http', url: 'https://x/mcp' },
        prefix: undefined,
      }),
    })
    const res = await handler({
      threadId: 't1',
      toolName: 'place_order',
    })
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(callToolMock).toHaveBeenCalledWith('place_order', {})
    expect(closeMock).toHaveBeenCalled()
  })

  it('array-of-clients: merges a pool and a single client into one registry', async () => {
    const handler = createMcpAppCallHandler({
      clients: [
        fakePool({
          weather: {
            transport: { type: 'http', url: 'https://weather/mcp' },
            prefix: 'weather',
          },
        }),
        fakeClient({
          transport: { type: 'http', url: 'https://orders/mcp' },
          prefix: 'orders',
        }),
      ],
    })

    const viaPool = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
    })
    expect(viaPool).toEqual({ ok: true, result: expect.anything() })

    const viaClient = await handler({
      threadId: 't1',
      serverId: 'orders',
      toolName: 'place_order',
    })
    expect(viaClient).toEqual({ ok: true, result: expect.anything() })

    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://weather/mcp' },
      prefix: 'weather',
    })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://orders/mcp' },
      prefix: 'orders',
    })
  })

  it('rejects a tool the server does not expose (allowlist) without calling callTool', async () => {
    // Server only exposes 'place_order' (the beforeEach default), not
    // 'delete_everything'.
    const handler = weatherPoolHandler()
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'delete_everything',
    })
    expect(res).toEqual({
      ok: false,
      error: expect.stringContaining('not allowed'),
    })
    // The disallowed tool must NOT be forwarded to the server...
    expect(callToolMock).not.toHaveBeenCalled()
    // ...but the client must still be closed in finally.
    expect(closeMock).toHaveBeenCalled()
  })

  it('matches the UNPREFIXED native name and forwards it UNCHANGED to callTool', async () => {
    // prefix `github`, native tool `github_search`: the widget sends the native
    // name, which must match and be forwarded VERBATIM (no prefix-strip).
    mockToolsList = [
      {
        name: 'github_github_search',
        metadata: { mcp: { serverToolName: 'github_search' } },
      },
    ]

    const handler = createMcpAppCallHandler({
      clients: fakePool({
        github: {
          transport: { type: 'http', url: 'https://x/mcp' },
          prefix: 'github',
        },
      }),
    })
    const res = await handler({
      threadId: 't1',
      serverId: 'github',
      toolName: 'github_search',
    })
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(callToolMock).toHaveBeenCalledWith('github_search', {})
  })

  it('pool entry keyed by its prefix (≠ config key): widget serverId = prefix resolves and reconnects with that prefix', async () => {
    // The config key is `wx` but the server's prefix is `weather`. The widget
    // sends `serverId: weather` (the prefix), so the registry must key by the
    // prefix, NOT the config key.
    const handler = createMcpAppCallHandler({
      clients: fakePool({
        wx: {
          transport: { type: 'http', url: 'https://x/mcp' },
          prefix: 'weather',
        },
      }),
    })
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
    })
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
    })
    // The config key must NOT resolve, since the widget never sees it.
    expect(createMCPClient).not.toHaveBeenCalledWith(
      expect.objectContaining({ prefix: 'wx' }),
    )
  })

  it('throws at construction when two entries resolve to the same prefix', async () => {
    expect(() =>
      createMcpAppCallHandler({
        clients: [
          fakePool({
            a: {
              transport: { type: 'http', url: 'https://a/mcp' },
              prefix: 'dup',
            },
          }),
          fakeClient({
            transport: { type: 'http', url: 'https://b/mcp' },
            prefix: 'dup',
          }),
        ],
      }),
    ).toThrow(/duplicate serverId "dup"/)
  })

  it('throws at construction when more than one entry has no prefix', async () => {
    expect(() =>
      createMcpAppCallHandler({
        clients: [
          fakeClient({
            transport: { type: 'http', url: 'https://a/mcp' },
            prefix: undefined,
          }),
          fakeClient({
            transport: { type: 'http', url: 'https://b/mcp' },
            prefix: '',
          }),
        ],
      }),
    ).toThrow(/multiple clients without a prefix/)
  })

  it('falls back to the clients registry when the store returns null (store wins only when present)', async () => {
    // The store has no entry for this thread, so get() returns null. The
    // handler must fall back to the `clients` registry rather than rejecting.
    const store = inMemoryMcpSessionStore()
    const handler = weatherPoolHandler({ store })
    const res = await handler({
      threadId: 't-unknown',
      serverId: 'weather',
      toolName: 'place_order',
    })
    expect(res).toEqual({ ok: true, result: expect.anything() })
    // Reconnected from the registry's descriptor, not the (empty) store.
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
    })
  })

  it('rejects an unknown serverId without connecting', async () => {
    const handler = createMcpAppCallHandler({ clients: fakePool({}) })
    const res = await handler({
      threadId: 't1',
      serverId: 'ghost',
      toolName: 'x',
    })
    expect(res).toEqual({
      ok: false,
      error: expect.stringContaining('serverId'),
    })
    // createMCPClient must NOT have been called (no connection for unknown server)
    expect(createMCPClient).not.toHaveBeenCalled()
  })

  it('resolves the descriptor via the store (store wins over clients)', async () => {
    const store = inMemoryMcpSessionStore()
    await store.set('t1', {
      weather: { transport: { type: 'http', url: 'https://store/mcp' } },
    })

    // The pool's transport (https://x/mcp) differs from the store's, proving
    // the store wins.
    const handler = weatherPoolHandler({ store })
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
    })
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://store/mcp' },
      prefix: undefined,
    })
    expect(callToolMock).toHaveBeenCalledWith('place_order', {})
  })

  it('rejects when a custom allowTool returns false (without calling callTool)', async () => {
    const handler = weatherPoolHandler({ allowTool: () => false })
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
    })
    expect(res).toEqual({
      ok: false,
      error: expect.stringContaining('not allowed'),
    })
    expect(callToolMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed args payload instead of coercing it to {}', async () => {
    const handler = weatherPoolHandler()
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
      args: [1, 2, 3],
    })
    expect(res).toEqual({
      ok: false,
      error: expect.stringContaining('Invalid args'),
    })
    expect(callToolMock).not.toHaveBeenCalled()
    // The client is still opened (allowlist check) but closed in finally.
    expect(closeMock).toHaveBeenCalled()
  })

  it('treats absent args as an empty object', async () => {
    const handler = weatherPoolHandler()
    const res = await handler({
      threadId: 't1',
      serverId: 'weather',
      toolName: 'place_order',
    })
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(callToolMock).toHaveBeenCalledWith('place_order', {})
  })

  it('forwards meta to the proxied tools/call', async () => {
    const meta = { tenant: 'acme', traceparent: '00-abc-def-01' }
    const res = await weatherPoolHandler()(
      { threadId: 't1', serverId: 'weather', toolName: 'place_order' },
      { meta },
    )
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(callToolMock).toHaveBeenCalledWith(
      'place_order',
      {},
      { meta: { tenant: 'acme', traceparent: '00-abc-def-01' } },
    )
    // The connect does not get the meta. Only the tools/call does.
    expect(createMCPClient).toHaveBeenCalledWith({
      transport: { type: 'http', url: 'https://x/mcp' },
      prefix: 'weather',
    })
  })

  it('rejects a client whose descriptor has no reconnectable transport', async () => {
    const handler = createMcpAppCallHandler({
      // Built from a raw Transport: getInfo().transport is undefined.
      clients: fakeClient({ transport: undefined, prefix: undefined }),
    })
    const res = await handler({
      threadId: 't1',
      toolName: 'place_order',
    })
    expect(res).toEqual({
      ok: false,
      error: expect.stringContaining('no reconnectable transport descriptor'),
    })
    expect(createMCPClient).not.toHaveBeenCalled()
  })

  describe('onError observability hook', () => {
    it('invokes onError with phase "call" on a proxied-call failure and still returns ok:false', async () => {
      const boom = new Error('upstream MCP exploded')
      callToolMock.mockRejectedValueOnce(boom)
      const onError = vi.fn()
      const handler = weatherPoolHandler({ onError })

      const res = await handler({
        threadId: 't1',
        serverId: 'weather',
        toolName: 'place_order',
        args: { qty: 1 },
      })

      expect(res).toEqual({ ok: false, error: 'upstream MCP exploded' })
      expect(onError).toHaveBeenCalledWith(boom, {
        phase: 'call',
        req: expect.objectContaining({ toolName: 'place_order' }),
      })
    })

    it('does not let a synchronously-throwing onError break the handler result', async () => {
      callToolMock.mockRejectedValueOnce(new Error('upstream'))
      const onError = vi.fn(() => {
        // A sync-throwing observability hook must never escape the handler.
        throw new Error('logger blew up')
      })
      const handler = weatherPoolHandler({ onError })

      // Resolves to a normal fail-soft result rather than rejecting.
      await expect(
        handler({
          threadId: 't1',
          serverId: 'weather',
          toolName: 'place_order',
        }),
      ).resolves.toEqual({ ok: false, error: 'upstream' })
      expect(onError).toHaveBeenCalledOnce()
    })

    it('does not let an asynchronously-rejecting onError break the handler result', async () => {
      callToolMock.mockRejectedValueOnce(new Error('upstream'))
      const onError = vi.fn(async () => {
        throw new Error('async logger blew up')
      })
      const handler = weatherPoolHandler({ onError })

      await expect(
        handler({
          threadId: 't1',
          serverId: 'weather',
          toolName: 'place_order',
        }),
      ).resolves.toEqual({ ok: false, error: 'upstream' })
      expect(onError).toHaveBeenCalledOnce()
    })

    it('reports a failing client.close() via phase "close" without affecting the result', async () => {
      closeMock.mockRejectedValueOnce(new Error('socket stuck'))
      const onError = vi.fn()
      const handler = weatherPoolHandler({ onError })

      const res = await handler({
        threadId: 't1',
        serverId: 'weather',
        toolName: 'place_order',
        args: { qty: 1 },
      })

      // The successful call result is unaffected by the close failure.
      expect(res).toEqual({ ok: true, result: expect.anything() })
      expect(onError).toHaveBeenCalledWith(expect.any(Error), {
        phase: 'close',
        req: expect.objectContaining({ toolName: 'place_order' }),
      })
    })
  })
})

describe('createMcpAppCallHandler signal', () => {
  it('passes the signal to the connect and to callTool', async () => {
    callToolMock.mockClear()
    vi.mocked(createMCPClient).mockClear()
    mockToolsList = [{ name: 'place_order' }]
    const controller = new AbortController()
    const res = await weatherPoolHandler()(
      { threadId: 't1', serverId: 'weather', toolName: 'place_order' },
      { signal: controller.signal },
    )
    expect(res).toEqual({ ok: true, result: expect.anything() })
    expect(createMCPClient).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    )
    expect(callToolMock).toHaveBeenCalledWith(
      'place_order',
      {},
      { signal: controller.signal },
    )
  })
})
