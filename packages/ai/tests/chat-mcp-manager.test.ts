import { describe, expect, it, vi } from 'vitest'
import {
  MCPDuplicateToolNameError,
  MCPManager,
  mergeMcpContextIntoMessages,
} from '../src/activities/chat/mcp/manager'
import { mcpPromptToMessages } from '../src/activities/chat/mcp/prompt-messages'
import { mcpResourceToContentPart } from '../src/activities/chat/mcp/resource-parts'
import {
  executeServerTool,
  type ToolResult,
} from '../src/activities/chat/tools/tool-calls'
import { EventType } from '../src/types'
import type { AnyServerTool, MCPRequestMeta } from '../src'
import type {
  CustomEvent,
  ToolCall,
  ToolExecutionContext,
  UIResourceEvent,
} from '../src/types'

/**
 * The MCP-Apps metadata block that `@tanstack/ai-mcp` discovery stamps onto a
 * ui-linked tool. `MCPManager.discover()` additionally binds `readResource`.
 * Modeled explicitly here so tests can assign `readResource` without a cast —
 * `ServerTool.metadata` is `Record<string, any>` upstream.
 */
interface McpAppMetadata {
  mcp: {
    serverToolName?: string
    serverId?: string
    uiResourceUri?: string
    readResource?: (uri: string) => Promise<ReadResourceResult>
  }
}

interface ReadResourceResult {
  contents: Array<{
    uri: string
    mimeType?: string
    text?: string
    blob?: string
  }>
}

/** A ui-linked server tool whose `metadata.mcp` is statically typed. */
interface UiServerTool extends AnyServerTool {
  metadata: McpAppMetadata
}

function tool(name: string): AnyServerTool {
  return {
    __toolSide: 'server',
    name,
    description: '',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => 'ok',
  }
}

function source(tools: Array<AnyServerTool>, opts: { fail?: boolean } = {}) {
  const s = {
    closed: false,
    tools: async (_o?: { lazy?: boolean }) => {
      if (opts.fail) throw new Error('discovery failed')
      return tools
    },
    close: async () => {
      s.closed = true
    },
  }
  return s
}

describe('MCPManager', () => {
  it('no-op when built from undefined', async () => {
    const m = MCPManager.from(undefined)
    expect(await m.discover()).toEqual([])
    await m.dispose() // no throw
  })

  it('discover() merges tools and forwards lazyTools', async () => {
    const a = source([tool('a')])
    const b = source([tool('b')])
    const spyA = vi.spyOn(a, 'tools')
    const m = MCPManager.from({ clients: [a, b], lazyTools: true })
    expect((await m.discover()).map((t) => t.name)).toEqual(['a', 'b'])
    expect(spyA).toHaveBeenCalledWith({ lazy: true })
  })

  it('discover(signal) forwards the signal to every source', async () => {
    const a = source([tool('a')])
    const spyA = vi.spyOn(a, 'tools')
    const controller = new AbortController()
    await MCPManager.from({ clients: [a] }).discover(controller.signal)
    expect(spyA).toHaveBeenCalledWith({
      lazy: false,
      signal: controller.signal,
    })
  })

  it('discover() without a signal sends no signal key', async () => {
    const a = source([tool('a')])
    const spyA = vi.spyOn(a, 'tools')
    await MCPManager.from({ clients: [a] }).discover()
    expect(spyA).toHaveBeenCalledWith({ lazy: false })
  })

  it('discover() forwards requestMeta to every source', async () => {
    const a = source([tool('a')])
    const spyA = vi.spyOn(a, 'tools')
    const requestMeta = () => ({ 'acme.com/t': 1 })
    await MCPManager.from({ clients: [a], requestMeta }).discover()
    expect(spyA).toHaveBeenCalledWith({ lazy: false, requestMeta })
  })

  it('discover() without requestMeta sends no requestMeta key', async () => {
    const a = source([tool('a')])
    const spyA = vi.spyOn(a, 'tools')
    await MCPManager.from({ clients: [a] }).discover()
    expect(spyA.mock.calls[0]?.[0]).not.toHaveProperty('requestMeta')
  })

  it('discover() throws MCPDuplicateToolNameError on collision', async () => {
    const m = MCPManager.from({
      clients: [source([tool('x')]), source([tool('x')])],
    })
    await expect(m.discover()).rejects.toBeInstanceOf(MCPDuplicateToolNameError)
  })

  it('default connection closes sources on dispose()', async () => {
    const a = source([tool('a')])
    const m = MCPManager.from({ clients: [a] })
    await m.discover()
    await m.dispose()
    expect(a.closed).toBe(true)
  })

  it("connection 'keep-alive' does NOT close on dispose()", async () => {
    const a = source([tool('a')])
    const m = MCPManager.from({ clients: [a], connection: 'keep-alive' })
    await m.discover()
    await m.dispose()
    expect(a.closed).toBe(false)
  })

  it('dispose() does not throw when close() throws synchronously', async () => {
    const a = {
      tools: async () => [tool('a')],
      close: () => {
        throw new Error('sync close boom')
      },
    }
    const m = MCPManager.from({ clients: [a] })
    await m.discover()
    await expect(m.dispose()).resolves.toBeUndefined()
  })

  it('rethrows by default on discovery failure and self-cleans (close policy)', async () => {
    const a = source([tool('a')])
    const b = source([], { fail: true })
    const m = MCPManager.from({ clients: [a, b] }) // default close
    await expect(m.discover()).rejects.toThrow('discovery failed')
    expect(a.closed).toBe(true) // cleanup-on-failure
  })

  it('onDiscoveryError returning skips the failed source', async () => {
    const onDiscoveryError = vi.fn()
    const m = MCPManager.from({
      clients: [source([tool('a')]), source([], { fail: true })],
      onDiscoveryError,
    })
    expect((await m.discover()).map((t) => t.name)).toEqual(['a'])
    expect(onDiscoveryError).toHaveBeenCalledOnce()
  })

  it('onDiscoveryError throwing propagates', async () => {
    const m = MCPManager.from({
      clients: [source([], { fail: true })],
      onDiscoveryError: () => {
        throw new Error('abort')
      },
    })
    await expect(m.discover()).rejects.toThrow('abort')
  })
})

// ---------------------------------------------------------------------------
// MCP Apps: ui:// resource binding at discovery + eager-read emit (fail-soft)
// ---------------------------------------------------------------------------

/**
 * A tool that links a ui:// resource. The MCP discovery (in @tanstack/ai-mcp)
 * already stamps `metadata.mcp.uiResourceUri` + `serverId`. MCPManager.discover()
 * additionally binds the source's `readResource` so it travels to the emit site.
 */
function uiTool(name: string): UiServerTool {
  return {
    __toolSide: 'server',
    name,
    description: '',
    inputSchema: { type: 'object', properties: {} },
    metadata: {
      mcp: {
        serverToolName: 'show',
        serverId: 'weather',
        uiResourceUri: 'ui://s/w',
      },
    },
    execute: async () => 'Processing',
  }
}

/**
 * Read the `mcp` metadata block off a discovered tool. `AnyTool.metadata` is
 * `Record<string, any>` upstream, so the property access is already typed
 * `any` — annotating the return with the real shape documents what we read
 * without a cast.
 */
function readDiscoveredMcpMeta(
  tool: { metadata?: Record<string, any> } | undefined,
): McpAppMetadata['mcp'] | undefined {
  return tool?.metadata?.mcp
}

function uiSource(readResource: () => Promise<ReadResourceResult>) {
  return {
    closed: false,
    tools: async (_o?: { lazy?: boolean }) => [uiTool('weather_show')],
    close: async () => {},
    readResource,
  }
}

/** A CUSTOM event emitted by the tool, narrowed to the ui-resource value shape
 *  the MCP-Apps path produces (the only event these tests assert on). */
type EmittedEvent = { name: string; value: UIResourceEvent['value'] }

/**
 * Drive the real server-tool execution/emit path with a tool, capturing any
 * CUSTOM events emitted via the same `emitCustomEvent` closure chat() wires in.
 */
async function runToolResult(
  tool: AnyServerTool,
  toolCallId: string,
  onEvent: (event: EmittedEvent) => void,
): Promise<Array<ToolResult>> {
  const toolCall: ToolCall = {
    id: toolCallId,
    type: 'function',
    function: { name: tool.name, arguments: '{}' },
  }
  const pendingEvents: Array<CustomEvent> = []
  const context: ToolExecutionContext<unknown> = {
    toolCallId,
    threadId: 'thread-1',
    context: undefined,
    // Mirrors the chat() closure: stamps toolCallId, pushes a CUSTOM chunk.
    emitCustomEvent: (eventName, value) => {
      pendingEvents.push({
        type: EventType.CUSTOM,
        name: eventName,
        value: { ...value, toolCallId },
      })
    },
  }

  const results: Array<ToolResult> = []
  const gen = executeServerTool(
    toolCall,
    tool,
    tool.name,
    {},
    context,
    pendingEvents,
    results,
  )
  // Drain the generator: collect emitted CUSTOM events.
  for await (const ev of gen) {
    if (ev.type !== EventType.CUSTOM) continue
    onEvent({ name: ev.name, value: ev.value })
  }
  // Return the tool results so callers can assert the normal tool-result still
  // flows even when the ui:// read fails (the fail-soft guarantee).
  return results
}

describe('MCPManager.discover — ui:// readResource binding', () => {
  it('binds the source readResource onto a ui-linked tool metadata', async () => {
    const readResource = vi.fn(async () => ({
      contents: [{ uri: 'ui://s/w', mimeType: 'text/html', text: '<b>x</b>' }],
    }))
    const m = MCPManager.from({ clients: [uiSource(readResource)] })
    const discovered = (await m.discover())[0]
    expect(discovered).toBeDefined()
    const mcp = readDiscoveredMcpMeta(discovered)
    expect(typeof mcp?.readResource).toBe('function')
  })

  it('does NOT bind readResource onto plain (non-ui) tools', async () => {
    const m = MCPManager.from({
      clients: [
        {
          tools: async () => [tool('plain')],
          close: async () => {},
          readResource: async () => ({ contents: [] }),
        },
      ],
    })
    const discovered = (await m.discover())[0]
    expect(discovered).toBeDefined()
    const mcp = readDiscoveredMcpMeta(discovered)
    expect(mcp?.readResource).toBeUndefined()
  })
})

/**
 * Discover one ui-linked tool from server `store` and return its bound
 * `readResource`, plus the source read spy that the bound read calls.
 */
async function discoverStoreRead(requestMeta?: MCPRequestMeta) {
  const sourceRead = vi.fn(
    async (
      _uri: string,
      _options?: { serverId?: string; meta?: Record<string, unknown> },
    ) => ({ contents: [] }),
  )
  const t = uiTool('store_show')
  t.metadata.mcp = { uiResourceUri: 'ui://w', serverId: 'store' }
  const m = MCPManager.from({
    clients: [
      {
        tools: async () => [t],
        close: async () => {},
        readResource: sourceRead,
      },
    ],
    requestMeta,
  })
  const read = readDiscoveredMcpMeta((await m.discover())[0])?.readResource
  if (!read) throw new Error('readResource was not bound')
  return { read, sourceRead }
}

describe('MCPManager.discover — readResource with requestMeta', () => {
  it('bound readResource calls the hook and passes serverId and meta', async () => {
    const hook = vi.fn(() => ({ 'acme.com/t': 1 }))
    const { read, sourceRead } = await discoverStoreRead(hook)
    await read('ui://w')
    expect(hook).toHaveBeenCalledWith({
      method: 'resources/read',
      serverId: 'store',
      uri: 'ui://w',
    })
    expect(sourceRead).toHaveBeenCalledWith('ui://w', {
      serverId: 'store',
      meta: { 'acme.com/t': 1 },
    })
  })

  it('bound readResource without a hook passes serverId only', async () => {
    const { read, sourceRead } = await discoverStoreRead()
    await read('ui://w')
    expect(sourceRead).toHaveBeenCalledWith('ui://w', { serverId: 'store' })
    expect(sourceRead.mock.calls[0]?.[1]).not.toHaveProperty('meta')
  })

  it('hook rejection rejects the bound read', async () => {
    const { read, sourceRead } = await discoverStoreRead(async () => {
      throw new Error('meta failed')
    })
    await expect(read('ui://w')).rejects.toThrow('meta failed')
    expect(sourceRead).not.toHaveBeenCalled()
  })
})

describe('executeServerTool — ui:// resource emit (MCP Apps)', () => {
  it('emits a ui-resource CUSTOM event when a tool links a ui:// resource', async () => {
    const emitted: Array<EmittedEvent> = []
    const readResource = vi.fn(async () => ({
      contents: [{ uri: 'ui://s/w', mimeType: 'text/html', text: '<b>x</b>' }],
    }))
    // Replicate MCPManager.discover's binding: stamp readResource into metadata.
    const t = uiTool('weather_show')
    t.metadata.mcp.readResource = readResource

    await runToolResult(t, 'call_1', (event) => emitted.push(event))

    expect(emitted).toContainEqual({
      name: 'ui-resource',
      value: {
        resource: { uri: 'ui://s/w', mimeType: 'text/html', text: '<b>x</b>' },
        serverId: 'weather',
        toolName: 'show',
        meta: undefined,
        toolCallId: 'call_1',
      },
    })
    expect(readResource).toHaveBeenCalledWith('ui://s/w')
  })

  it('emits nothing when no returned content matches the requested ui uri', async () => {
    const emitted: Array<unknown> = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Source returns unrelated contents — none whose uri === the linked uiUri.
    // Must NOT fall back to contents[0]; a mismatched widget is worse than none.
    const readResource = vi.fn(async () => ({
      contents: [
        { uri: 'ui://other/thing', mimeType: 'text/html', text: '<i>nope</i>' },
      ],
    }))
    const t = uiTool('weather_show')
    t.metadata.mcp.readResource = readResource

    await runToolResult(t, 'call_1', () => emitted.push(1))

    expect(emitted).toHaveLength(0)
    expect(readResource).toHaveBeenCalledWith('ui://s/w')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('is fail-soft: read failure emits nothing, does not throw, and the tool result still flows', async () => {
    const emitted: Array<unknown> = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = uiTool('weather_show')
    t.metadata.mcp.readResource = async () => {
      throw new Error('boom')
    }

    const results = await runToolResult(t, 'call_1', () => emitted.push(1))

    expect(emitted).toHaveLength(0)
    expect(warn).toHaveBeenCalled()
    // The whole point of fail-soft: a broken widget must not swallow the model's
    // tool result. The tool's text output ('Processing') must still be present.
    expect(results.length).toBeGreaterThan(0)
    expect(JSON.stringify(results)).toContain('Processing')
    warn.mockRestore()
  })

  it('does not emit a ui-resource event for a plain tool (no ui link)', async () => {
    const emitted: Array<unknown> = []
    await runToolResult(tool('plain'), 'call_1', () => emitted.push(1))
    expect(emitted).toHaveLength(0)
  })
})

describe('MCPManager maxTools / rankTools', () => {
  it('marks overflow tools as lazy when maxTools is set', async () => {
    const tools = [tool('a'), tool('b'), tool('c')]
    const m = MCPManager.from({
      clients: [source(tools)],
      maxTools: 2,
    })
    const discovered = await m.discover()
    expect(discovered.map((t) => t.name)).toEqual(['a', 'b', 'c'])
    expect(discovered[0]?.lazy).toBeUndefined()
    expect(discovered[1]?.lazy).toBeUndefined()
    expect(discovered[2]?.lazy).toBe(true)
  })

  it('ranks readOnlyHint tools first', async () => {
    const write = tool('write')
    write.metadata = {
      mcp: { annotations: { destructiveHint: true } },
    }
    const read = tool('read')
    read.metadata = {
      mcp: { annotations: { readOnlyHint: true } },
    }
    const m = MCPManager.from({
      clients: [source([write, read])],
      rankTools: 'annotation',
      maxTools: 1,
    })
    const discovered = await m.discover()
    expect(discovered[0]?.name).toBe('read')
    expect(discovered[0]?.lazy).toBeUndefined()
    expect(discovered[1]?.name).toBe('write')
    expect(discovered[1]?.lazy).toBe(true)
  })
})

describe('MCPManager resolveContext', () => {
  it('resolves prompts and attachResources uris', async () => {
    const s = {
      closed: false,
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {
        s.closed = true
      },
      getPrompt: async (name: string) => ({
        messages: [
          { role: 'user', content: { type: 'text', text: `prompt:${name}` } },
        ],
      }),
      readResource: async (uri: string) => ({
        contents: [
          {
            uri,
            mimeType: 'image/png',
            blob: 'aGk=',
          },
        ],
      }),
      resources: async () => [{ uri: 'file:///a.png' }],
    }
    const m = MCPManager.from({
      clients: [s],
      prompts: { name: 'summarize' },
      attachResources: { uris: ['file:///a.png'] },
      connection: 'keep-alive',
    })
    const ctx = await m.resolveContext()
    expect(ctx.promptMessages).toEqual([
      { role: 'user', content: 'prompt:summarize' },
    ])
    expect(ctx.contentParts).toEqual([
      {
        type: 'image',
        source: { type: 'data', value: 'aGk=', mimeType: 'image/png' },
      },
    ])
  })

  it('auto-lists resources up to max', async () => {
    const s = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      resources: async () => [
        { uri: 'file:///1' },
        { uri: 'file:///2' },
        { uri: 'file:///3' },
      ],
      readResource: async (uri: string) => ({
        contents: [{ uri, text: uri }],
      }),
    }
    const m = MCPManager.from({
      clients: [s],
      attachResources: { auto: true, max: 2 },
      connection: 'keep-alive',
    })
    const ctx = await m.resolveContext()
    expect(ctx.contentParts).toHaveLength(2)
    expect(ctx.contentParts[0]).toMatchObject({
      type: 'text',
      content: 'file:///1',
    })
  })

  it('throws when no source can list resources', async () => {
    const s = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
    }
    const m = MCPManager.from({
      clients: [s],
      attachResources: { auto: true },
      connection: 'keep-alive',
    })
    await expect(m.resolveContext()).rejects.toThrow(
      /no mcp.clients source can list resources/,
    )
  })

  it('keeps only content blocks for the requested uri', async () => {
    const s = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      readResource: async (uri: string) => ({
        contents: [
          { uri, text: 'wanted' },
          { uri: 'file:///other', text: 'extra' },
        ],
      }),
    }
    const m = MCPManager.from({
      clients: [s],
      attachResources: { uris: ['file:///wanted'] },
      connection: 'keep-alive',
    })
    const ctx = await m.resolveContext()
    expect(ctx.contentParts).toEqual([{ type: 'text', content: 'wanted' }])
  })

  it('continues auto-attach when the first source list throws', async () => {
    const failing = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      resources: async () => {
        throw new Error('tools-only')
      },
    }
    const owner = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      resources: async () => [{ uri: 'file:///ok' }],
      readResource: async (uri: string) => ({
        contents: [{ uri, text: 'from-second' }],
      }),
    }
    const m = MCPManager.from({
      clients: [failing, owner],
      attachResources: { auto: true },
      connection: 'keep-alive',
    })
    const ctx = await m.resolveContext()
    expect(ctx.contentParts).toEqual([{ type: 'text', content: 'from-second' }])
  })

  it('says the URI was not found when clients implement readResource but none own it', async () => {
    const s = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      readResource: async () => ({ contents: [] }),
    }
    const m = MCPManager.from({
      clients: [s],
      attachResources: { uris: ['file:///missing'] },
      connection: 'keep-alive',
    })
    await expect(m.resolveContext()).rejects.toThrow(
      /no configured MCP server owns this uri/,
    )
  })

  it('throws when every attached resource block is omitted', async () => {
    const s = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      readResource: async (uri: string) => ({
        contents: [
          {
            uri,
            mimeType: 'application/octet-stream',
            blob: 'abc',
          },
        ],
      }),
    }
    const m = MCPManager.from({
      clients: [s],
      attachResources: { uris: ['file:///x.bin'] },
      resourcePartOptions: { onReject: 'omit' },
      connection: 'keep-alive',
    })
    await expect(m.resolveContext()).rejects.toThrow(
      /every content block was omitted/,
    )
  })

  it('surfaces source errors when every getPrompt fails', async () => {
    const s = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      getPrompt: async () => {
        throw new Error('network down')
      },
    }
    const m = MCPManager.from({
      clients: [s],
      prompts: { name: 'summarize' },
      connection: 'keep-alive',
    })
    await expect(m.resolveContext()).rejects.toMatchObject({
      message: expect.stringContaining('failed on every'),
      cause: expect.objectContaining({
        errors: [expect.objectContaining({ message: 'network down' })],
      }),
    })
  })
})

describe('mcpResourceToContentPart (internal)', () => {
  it('treats a non-string mimeType as missing (no toLowerCase crash)', () => {
    const part = mcpResourceToContentPart({
      uri: 'file:///img.png',
      blob: 'abc123',
      mimeType: 42 as unknown as string,
    })
    expect(part?.type).toBe('text')
    expect((part as { type: 'text'; content: string }).content).toBe(
      '[binary resource file:///img.png]',
    )
  })

  it('treats a PDF mime parameter as application/pdf', () => {
    const part = mcpResourceToContentPart({
      uri: 'file:///doc.pdf',
      mimeType: 'application/pdf;charset=binary',
      blob: 'cGRm',
    })
    expect(part).toMatchObject({
      type: 'document',
      source: { mimeType: 'application/pdf' },
    })
  })

  it('uses the placeholder when a block has no text and no blob', () => {
    const part = mcpResourceToContentPart({ uri: 'file:///unknown' })
    expect(part).toEqual({
      type: 'text',
      content: '[binary resource file:///unknown]',
    })
  })
})

describe('mcpPromptToMessages (internal)', () => {
  it('throws when a prompt message is not text', () => {
    expect(() =>
      mcpPromptToMessages({
        messages: [{ role: 'user', content: { type: 'image' } }],
      }),
    ).toThrow(/no text/)
  })
})

describe('mergeMcpContextIntoMessages', () => {
  it('prepends prompts and appends parts to the last user message', () => {
    const merged = mergeMcpContextIntoMessages(
      [{ role: 'user', content: 'hi' }],
      {
        promptMessages: [{ role: 'user', content: 'from-prompt' }],
        contentParts: [{ type: 'text', content: 'doc' }],
      },
    )
    expect(merged).toEqual([
      { role: 'user', content: 'from-prompt' },
      {
        role: 'user',
        content: [
          { type: 'text', content: 'hi' },
          { type: 'text', content: 'doc' },
        ],
      },
    ])
  })

  it('appends to UIMessage parts so conversion keeps MCP content', () => {
    const merged = mergeMcpContextIntoMessages(
      [
        {
          id: 'u1',
          role: 'user',
          parts: [{ type: 'text', content: 'hi' }],
        } as never,
      ],
      {
        promptMessages: [],
        contentParts: [{ type: 'text', content: 'doc' }],
      },
    )
    expect(merged[0]).toMatchObject({
      role: 'user',
      parts: [
        { type: 'text', content: 'hi' },
        { type: 'text', content: 'doc' },
      ],
    })
  })
})

describe('MCPManager readUri fallback', () => {
  it('tries the next source when the first returns no matching URI', async () => {
    const empty = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      readResource: async () => ({ contents: [] }),
    }
    const owner = {
      tools: async () => [] as Array<AnyServerTool>,
      close: async () => {},
      readResource: async (uri: string) => ({
        contents: [{ uri, text: 'from-owner' }],
      }),
    }
    const m = MCPManager.from({
      clients: [empty, owner],
      attachResources: { uris: ['file:///x'] },
      connection: 'keep-alive',
    })
    const ctx = await m.resolveContext()
    expect(ctx.contentParts).toEqual([{ type: 'text', content: 'from-owner' }])
  })
})
