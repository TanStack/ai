// packages/ai-mcp/tests/client.test.ts
import { describe, expect, it, vi } from 'vitest'
import {
  InMemoryTransport,
  StreamableHTTPClientTransport,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/client'
import { Server } from '@modelcontextprotocol/server'
import { toolDefinition } from '@tanstack/ai'
import { z } from 'zod'
import { createMCPClient, createMCPClientFromTransport } from '../src/client'
import { createMCPServer } from '../src/server/create-server'
import {
  DuplicateToolNameError,
  MCPConnectionError,
  MCPTaskRequiredToolError,
} from '../src/errors'
import {
  makeServerWithAnnotatedTool,
  makeServerWithBrokenToolList,
  makeServerWithChangingTools,
  makeServerWithLaxOutputSchemaTool,
  makeServerWithLoopingCursor,
  makeServerWithMixedTools,
  makeServerWithPaginatedLaxSchemaTool,
  makeServerWithPaginatedLists,
  makeServerWithPaginatedTools,
  makeServerWithPendingTaskTool,
  makeServerWithStructuredTool,
  makeServerWithTaskRequiredTool,
  makeServerWithUnsupportedTaskTool,
  makeServerWithWeatherTool,
} from './helpers/in-memory-server'
import type {
  JSONRPCMessage,
  JsonSchemaType,
  JsonSchemaValidator,
  Transport,
  jsonSchemaValidator,
} from '@modelcontextprotocol/client'

describe('createMCPClient', () => {
  it('connects and returns discovered tools', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const tools = await client.tools()
    expect(tools.map((t) => t.name)).toContain('get_weather')
    expect(client.capabilities).toBeDefined()
  })

  it('exposes the server instructions after connect', async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    const server = new Server(
      { name: 'with-instructions', version: '1.0.0' },
      { capabilities: {}, instructions: 'Call get_weather before planning.' },
    )
    await server.connect(serverTransport)
    await using client = await createMCPClientFromTransport(clientTransport)
    expect(client.instructions).toBe('Call get_weather before planning.')
  })

  it('exposes the server name and version after connect', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    expect(client.serverInfo).toEqual({ name: 'weather', version: '1.0.0' })
  })

  it('leaves instructions undefined when the server sends none', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    expect(client.instructions).toBeUndefined()
  })

  it('skips server/discover when it gets a saved discover result as prior', async () => {
    const server = createMCPServer({
      name: 'weather',
      version: '1.0.0',
      tools: [
        toolDefinition({
          name: 'get_weather',
          description: 'Weather for a city',
          inputSchema: z.object({ city: z.string() }),
        }).server(async ({ city }) => `Sunny in ${city}`),
      ],
    })
    const methods: Array<string> = []
    const transport = {
      type: 'http' as const,
      url: 'https://mcp.example.com/mcp',
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        const body: unknown = await request
          .clone()
          .json()
          .catch(() => undefined)
        if (typeof body === 'object' && body !== null && 'method' in body) {
          methods.push(String(body.method))
        }
        return server.fetch(request)
      },
    }

    const first = await createMCPClient({ transport })
    const discover = first.getDiscoverResult()
    await first.close()
    expect(methods).toContain('server/discover')
    expect(discover?.supportedVersions).toContain('2026-07-28')
    if (discover === undefined) throw new Error('No discover result')

    methods.length = 0
    await using next = await createMCPClient({
      transport,
      prior: { kind: 'modern', discover },
    })
    expect(next.getDiscoverResult()).toEqual(discover)
    const called = await next.callTool('get_weather', { city: 'Paris' })
    expect(called.content).toEqual([{ type: 'text', text: 'Sunny in Paris' }])
    expect(methods).not.toContain('server/discover')
    expect(methods).toContain('tools/call')

    // A prior with no shared protocol version fails connect before any request.
    methods.length = 0
    await expect(
      createMCPClient({
        transport,
        prior: {
          kind: 'modern',
          discover: { ...discover, supportedVersions: ['2025-11-25'] },
        },
      }),
    ).rejects.toThrow(MCPConnectionError)
    expect(methods).toEqual([])
  })

  it('has no discover result on a spec 2025 server', async () => {
    const { clientTransport } = await makeSilentServer()
    await using client = await createMCPClientFromTransport(clientTransport)
    expect(client.getDiscoverResult()).toBeUndefined()
  })

  it('sends an extension method with request and refuses it after close', async () => {
    const server = createMCPServer({
      name: 'greeter',
      version: '1.0.0',
      setup: (built) => {
        built.server.registerCapabilities({
          extensions: { 'com.example/greetings': {} },
        })
        built.server.setRequestHandler(
          'greetings/get',
          { params: z.object({ name: z.string() }) },
          ({ name }) => ({ text: `Hello, ${name}` }),
        )
      },
    })
    const client = await createMCPClient({
      transport: {
        type: 'http',
        url: 'https://mcp.example.com/mcp',
        fetch: async (input, init) => server.fetch(new Request(input, init)),
      },
    })

    const greet = () =>
      client.request(
        { method: 'greetings/get', params: { name: 'Ada' } },
        z.object({ text: z.string() }),
      )
    expect(await greet()).toEqual({ text: 'Hello, Ada' })

    await client.close()
    await expect(greet()).rejects.toThrow(MCPConnectionError)
  })

  it('binds passed toolDefinitions to the server, typed + validated', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const getWeather = toolDefinition({
      name: 'get_weather',
      description: 'Get weather for a city',
      inputSchema: z.object({ city: z.string() }),
    })
    const tools = await client.tools([getWeather])
    expect(tools).toHaveLength(1)
    expect(tools[0].name).toBe('get_weather')
    const result = await tools[0].execute!(
      { city: 'Brooklyn' },
      {
        threadId: 'thread-1',
        toolCallId: 't',
        emitCustomEvent: () => {},
      },
    )
    expect(JSON.stringify(result)).toContain('Sunny in Brooklyn')
  })

  it('throws MCPToolNotFoundError for a definition the server lacks', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const ghost = toolDefinition({
      name: 'does_not_exist',
      description: 'A tool that does not exist on the server',
      inputSchema: z.object({}),
    })
    await expect(client.tools([ghost])).rejects.toThrow(/does_not_exist/)
  })

  it('throws DuplicateToolNameError when bound defs collide within one tools() call', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const getWeather = toolDefinition({
      name: 'get_weather',
      description: 'Get weather for a city',
      inputSchema: z.object({ city: z.string() }),
    })
    // Two defs resolving to the same final tool name trip the client's own
    // duplicate guard (single tools() call).
    await expect(client.tools([getWeather, getWeather])).rejects.toThrow(
      DuplicateToolNameError,
    )
  })

  it('applies the client prefix to bound definitions', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(
      clientTransport,
      'wx',
    )
    const getWeather = toolDefinition({
      name: 'get_weather',
      description: 'Get weather for a city',
      inputSchema: z.object({ city: z.string() }),
    })
    const tools = await client.tools([getWeather])
    expect(tools[0].name).toBe('wx_get_weather')
  })

  it('stamps mcp.serverToolName + serverId on bound definitions', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(
      clientTransport,
      'wx',
    )
    const getWeather = toolDefinition({
      name: 'get_weather',
      description: 'Get weather for a city',
      inputSchema: z.object({ city: z.string() }),
    })
    const tools = await client.tools([getWeather])
    // The runtime name is prefixed, but the UNPREFIXED native name + serverId
    // must be recoverable from metadata (mirrors auto-discovery).
    expect(tools[0].metadata.mcp).toMatchObject({
      serverToolName: 'get_weather',
      serverId: 'wx',
    })
  })

  it('forwards server annotations + display title on auto-discovery', async () => {
    const { clientTransport } = await makeServerWithAnnotatedTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const tool = (await client.tools()).find((t) => t.name === 'get_weather')!
    // `tools()` returns `McpServerTool`s — the read is typed as
    // `McpToolMetadata` with no annotation and no optional chaining.
    const mcp = tool.metadata.mcp
    expect(mcp.annotations).toEqual({
      title: 'Legacy Weather Title',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    })
    // Top-level `title` wins over the legacy `annotations.title`.
    expect(mcp.title).toBe('Weather Lookup')
  })

  it('forwards server annotations + display title on bound definitions', async () => {
    const { clientTransport } = await makeServerWithAnnotatedTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const getWeather = toolDefinition({
      name: 'get_weather',
      description: 'Get weather for a city',
      inputSchema: z.object({ city: z.string() }),
    })
    // The explicit path binds the caller's definition, but the SERVER's
    // annotations still have to reach the host (mirrors auto-discovery).
    const tools = await client.tools([getWeather])
    const mcp = tools[0].metadata.mcp
    expect(mcp.annotations?.readOnlyHint).toBe(true)
    expect(mcp.title).toBe('Weather Lookup')
  })

  it('freezes a copy of the server annotations on bound definitions', async () => {
    const { clientTransport } = await makeServerWithAnnotatedTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const getWeather = toolDefinition({
      name: 'get_weather',
      description: 'Get weather for a city',
      inputSchema: z.object({ city: z.string() }),
    })
    const tools = await client.tools([getWeather])
    const mcp = tools[0].metadata.mcp
    expect(mcp.annotations).toEqual({
      title: 'Legacy Weather Title',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    })
    expect(Object.isFrozen(mcp.annotations)).toBe(true)
  })

  it('names bound definitions with toolName and keeps the server name', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClient({
      transport: clientTransport,
      prefix: 'wx',
      toolName: (tool) => `mcp__weather__${tool.name}`,
    })
    const getWeather = toolDefinition({
      name: 'get_weather',
      description: 'Get weather for a city',
      inputSchema: z.object({ city: z.string() }),
    })
    const tools = await client.tools([getWeather])
    expect(tools[0].name).toBe('mcp__weather__get_weather')
    expect(tools[0].metadata.mcp).toMatchObject({
      serverToolName: 'get_weather',
      serverId: 'wx',
    })
    // The call still reaches the server tool by its own name.
    const result = await tools[0].execute!(
      { city: 'Oslo' },
      { threadId: 'thread-1', toolCallId: 't', emitCustomEvent: () => {} },
    )
    expect(JSON.stringify(result)).toContain('Sunny in Oslo')
  })

  it('throws DuplicateToolNameError naming the name when toolName gives two tools the same name', async () => {
    const { clientTransport } = await makeServerWithMixedTools()
    await using client = await createMCPClient({
      transport: clientTransport,
      toolName: () => 'same_name',
    })
    const error: unknown = await client.tools().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DuplicateToolNameError)
    if (!(error instanceof DuplicateToolNameError)) {
      throw new Error('expected DuplicateToolNameError')
    }
    expect(error.toolName).toBe('same_name')
    expect(error.message).toContain('"same_name"')
  })

  it('reports toolName on getInfo so a rebuilt client keeps it', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    const toolName = (tool: { name: string }) => `mcp__weather__${tool.name}`
    await using client = await createMCPClient({
      transport: clientTransport,
      prefix: 'wx',
      toolName,
    })
    expect(client.getInfo()).toStrictEqual({
      transport: undefined,
      prefix: 'wx',
      toolName,
    })
  })

  it('discovers and executes task-required tools', async () => {
    const { clientTransport } = await makeServerWithTaskRequiredTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const tools = await client.tools()
    expect(tools.map((t) => t.name)).toEqual(['get_weather', 'research_task'])
    const research = tools.find((tool) => tool.name === 'research_task')!
    await expect(
      research.execute!(
        { query: 'MCP tasks' },
        { threadId: 'thread-1', toolCallId: 't', emitCustomEvent: () => {} },
      ),
    ).resolves.toBe('Research complete: MCP tasks')
  })

  it('binds and executes a task-required tool definition', async () => {
    const { clientTransport } = await makeServerWithTaskRequiredTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const researchTask = toolDefinition({
      name: 'research_task',
      description: 'A long-running tool that requires task-based execution',
      inputSchema: z.object({ query: z.string() }),
    })
    const [tool] = await client.tools([researchTask])
    await expect(
      tool!.execute!(
        { query: 'typed tasks' },
        { threadId: 'thread-1', toolCallId: 't', emitCustomEvent: () => {} },
      ),
    ).resolves.toBe('Research complete: typed tasks')
  })

  it('wraps connection failures in MCPConnectionError preserving the cause', async () => {
    const broken: Transport = {
      start: async () => {
        throw new Error('nope')
      },
      send: async () => {},
      close: async () => {},
    }
    const err: unknown = await createMCPClientFromTransport(broken).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(MCPConnectionError)
    if (!(err instanceof MCPConnectionError)) {
      throw new Error('expected MCPConnectionError')
    }
    expect(err.cause).toBeInstanceOf(Error)
  })

  it('callTool proxies directly to the server and returns CallToolResult', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const result = await client.callTool('get_weather', { city: 'Tokyo' })
    expect(result.isError).toBeFalsy()
    expect(
      Array.isArray(result.content) &&
        result.content.some(
          (c: { type: string; text?: string }) =>
            c.type === 'text' && c.text?.includes('Tokyo'),
        ),
    ).toBe(true)
  })

  it('callTool executes task-required tools and returns the raw result', async () => {
    const { clientTransport } = await makeServerWithTaskRequiredTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const result = await client.callTool('research_task', {
      query: 'direct tasks',
    })
    expect(result.content).toEqual([
      { type: 'text', text: 'Research complete: direct tasks' },
    ])
  })

  it('tools() follows tools/list pagination across pages', async () => {
    const { clientTransport } = await makeServerWithPaginatedTools()
    await using client = await createMCPClientFromTransport(clientTransport)
    const tools = await client.tools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'first_page_tool',
      'second_page_tool',
    ])
  })

  it('keeps output-schema validation for tools listed on an earlier page', async () => {
    const { clientTransport } = await makeServerWithPaginatedLaxSchemaTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    await client.tools()
    // Both pages declared an outputSchema. listTools() caches the full list.
    // Text-only content then fails structured-content validation.
    await expect(client.callTool('first_page_tool')).rejects.toThrow()
    await expect(client.callTool('second_page_tool')).rejects.toThrow()
  })

  it('fails tools() when tools/list repeats a pagination cursor', async () => {
    const { clientTransport } = await makeServerWithLoopingCursor()
    await using client = await createMCPClientFromTransport(clientTransport)
    await expect(client.tools()).rejects.toThrow(
      'MCP list pagination repeated a cursor',
    )
  })

  it('fails tools() when tools/list passes the page cap', async () => {
    const { clientTransport } = await makeServerWithUnendingToolList()
    await using client = await createMCPClientFromTransport(clientTransport)
    await expect(client.tools()).rejects.toThrow(
      'MCP list pagination exceeded 100 pages',
    )
  })

  it('resources() follows resources/list pagination across pages', async () => {
    const { clientTransport } = await makeServerWithPaginatedLists()
    await using client = await createMCPClientFromTransport(clientTransport)
    const resources = await client.resources()
    expect(resources.map((r) => r.uri)).toEqual([
      'file:///first.txt',
      'file:///second.txt',
    ])
  })

  it('resourceTemplates() follows resources/templates/list pagination across pages', async () => {
    const { clientTransport } = await makeServerWithPaginatedLists()
    await using client = await createMCPClientFromTransport(clientTransport)
    const templates = await client.resourceTemplates()
    expect(templates.map((t) => t.uriTemplate)).toEqual([
      'file:///first/{id}',
      'file:///second/{id}',
    ])
  })

  it('prompts() follows prompts/list pagination across pages', async () => {
    const { clientTransport } = await makeServerWithPaginatedLists()
    await using client = await createMCPClientFromTransport(clientTransport)
    const prompts = await client.prompts()
    expect(prompts.map((p) => p.name)).toEqual([
      'first_page_prompt',
      'second_page_prompt',
    ])
  })

  it('callTool does not re-list for a name absent from the cached list', async () => {
    const { clientTransport, getListRequests } =
      await makeServerWithPaginatedTools()
    await using client = await createMCPClientFromTransport(clientTransport)
    await client.tools()
    const listed = getListRequests()
    const result = await client.callTool('not_listed')
    expect(result.content).toEqual([
      { type: 'text', text: 'called not_listed' },
    ])
    await client.callTool('not_listed')
    expect(getListRequests()).toBe(listed)
  })

  it('callTool falls back to a plain call when tools/list fails', async () => {
    const { clientTransport } = await makeServerWithBrokenToolList()
    await using client = await createMCPClientFromTransport(clientTransport)
    const result = await client.callTool('anything')
    expect(result.content).toEqual([{ type: 'text', text: 'called anything' }])
  })

  it('direct callTool without prior discovery stays validation-free', async () => {
    const { clientTransport } = await makeServerWithLaxOutputSchemaTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    // The tool declares an outputSchema but returns only text content — the
    // raw result must come back, not the SDK's strict structured-content error.
    const result = await client.callTool('lax_tool')
    expect(result.content).toEqual([{ type: 'text', text: 'called lax_tool' }])
  })

  it('excludes task-required tools when the server lacks the tasks capability', async () => {
    const { clientTransport } = await makeServerWithUnsupportedTaskTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const tools = await client.tools()
    expect(tools.map((t) => t.name)).toEqual(['plain_tool'])
  })

  it('callTool throws MCPTaskRequiredToolError for a task-required tool the server cannot execute', async () => {
    const { clientTransport } = await makeServerWithUnsupportedTaskTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    await expect(client.callTool('needs_tasks')).rejects.toBeInstanceOf(
      MCPTaskRequiredToolError,
    )
    // Ordinary tools on the same server keep working.
    const result = await client.callTool('plain_tool')
    expect(result.content).toEqual([
      { type: 'text', text: 'called plain_tool' },
    ])
  })

  it('throws MCPTaskRequiredToolError when binding a task-required tool the server cannot execute', async () => {
    const { clientTransport } = await makeServerWithUnsupportedTaskTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const needsTasks = toolDefinition({
      name: 'needs_tasks',
      description: 'Requires tasks the server cannot execute',
      inputSchema: z.object({}),
    })
    await expect(client.tools([needsTasks])).rejects.toBeInstanceOf(
      MCPTaskRequiredToolError,
    )
  })

  it('callTool rejects immediately when the signal is already aborted', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    const controller = new AbortController()
    controller.abort()
    await expect(
      client.callTool(
        'get_weather',
        { city: 'Berlin' },
        { signal: controller.signal },
      ),
    ).rejects.toThrow()
  })

  it('cancels the remote task when callTool is aborted mid-poll', async () => {
    const { clientTransport, taskStore } = await makeServerWithPendingTaskTool()
    const sent: Array<string> = []
    const origSend = clientTransport.send.bind(clientTransport)
    clientTransport.send = (message, sendOptions) => {
      if ('method' in message && typeof message.method === 'string') {
        sent.push(message.method)
      }
      return origSend(message, sendOptions)
    }
    await using client = await createMCPClientFromTransport(clientTransport)
    const controller = new AbortController()
    const pending = client.callTool(
      'slow_task',
      { query: 'q' },
      { signal: controller.signal },
    )
    // Wait until the task exists server-side, then abort the poll loop.
    await vi.waitFor(async () => {
      const { tasks } = await taskStore.listTasks()
      expect(tasks).toHaveLength(1)
    })
    controller.abort()
    await expect(pending).rejects.toThrow()
    await vi.waitFor(() => {
      expect(sent).toContain('tasks/cancel')
    })
  })

  it('re-lists tools after a tools/list_changed notification', async () => {
    const { server, clientTransport, getListRequests } =
      await makeServerWithChangingTools()
    await using client = await createMCPClientFromTransport(clientTransport)
    await client.callTool('tool_a')
    const listed = getListRequests()
    await client.callTool('tool_a')
    expect(getListRequests()).toBe(listed) // cached — no re-list
    await server.sendToolListChanged()
    await vi.waitFor(async () => {
      await client.callTool('tool_a')
      expect(getListRequests()).toBeGreaterThan(listed)
    })
  })

  it('calls onToolListChanged on a tools/list_changed notification', async () => {
    const { server, clientTransport } = await makeServerWithChangingTools()
    const onToolListChanged = vi.fn()
    await using client = await createMCPClient({
      transport: clientTransport,
      onToolListChanged,
    })
    expect(onToolListChanged).not.toHaveBeenCalled()
    await server.sendToolListChanged()
    await vi.waitFor(() => expect(onToolListChanged).toHaveBeenCalledTimes(1))
    // The hook only reports. The next tools() call lists again.
    expect((await client.tools()).map((tool) => tool.name)).toEqual(['tool_a'])
  })

  it('calls onClose when the server closes the connection', async () => {
    const { server, clientTransport } = await makeServerWithChangingTools()
    const onClose = vi.fn()
    const client = await createMCPClient({
      transport: clientTransport,
      onClose,
    })
    await server.close()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    await client.close()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not call onClose for its own close()', async () => {
    const { clientTransport } = await makeServerWithChangingTools()
    const onClose = vi.fn()
    const client = await createMCPClient({
      transport: clientTransport,
      onClose,
    })
    await client.close()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('opens subscriptions/listen on a spec 2026 server that reports tool list changes', async () => {
    const { clientTransport, sawListen } = await makeModernChangingServer()
    await using client = await createMCPClientFromTransport(clientTransport)
    expect(client.capabilities).toMatchObject({
      tools: { listChanged: true },
    })
    expect(sawListen()).toBe(true)
  })

  it('still connects when subscriptions/listen fails', async () => {
    const { clientTransport } = await makeModernChangingServer({
      failListen: true,
    })
    await using client = await createMCPClientFromTransport(clientTransport)
    const result = await client.callTool('tool_a')
    expect(result.content).toEqual([{ type: 'text', text: 'called tool_a' }])
  })

  it('reads tools/list once per page on a spec 2026 server', async () => {
    const { clientTransport, getListRequests } =
      await makeModernChangingServer()
    await using client = await createMCPClientFromTransport(clientTransport)
    await client.tools()
    expect(getListRequests()).toBe(1)
  })

  it('lists tools again after a spec 2026 tool list change', async () => {
    const { clientTransport, notifyToolListChanged, getListRequests } =
      await makeModernChangingServer()
    await using client = await createMCPClientFromTransport(clientTransport)
    await client.callTool('tool_a')
    const listed = getListRequests()
    await client.callTool('tool_a')
    expect(getListRequests()).toBe(listed)
    await notifyToolListChanged()
    await vi.waitFor(async () => {
      await client.callTool('tool_a')
      expect(getListRequests()).toBeGreaterThan(listed)
    })
  })

  it('callTool throws MCPConnectionError when client is closed', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    const client = await createMCPClientFromTransport(clientTransport)
    await client.close()
    await expect(
      client.callTool('get_weather', { city: 'Tokyo' }),
    ).rejects.toThrow(MCPConnectionError)
  })

  it('close() is idempotent', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    const client = await createMCPClientFromTransport(clientTransport)
    await client.close()
    await expect(client.close()).resolves.toBeUndefined()
  })

  it('getInfo() retains no transport when createMCPClient is given a Transport instance', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClient({
      transport: clientTransport,
      prefix: 'wx',
    })
    // A ready-made Transport instance is single-use / not reconnectable, so
    // only serializable transport configs are retained as a descriptor.
    expect(client.getInfo()).toEqual({ transport: undefined, prefix: 'wx' })
  })

  it('getInfo() returns an undefined transport for a client built from a raw Transport', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClientFromTransport(
      clientTransport,
      'wx',
    )
    expect(client.getInfo()).toEqual({ transport: undefined, prefix: 'wx' })
  })

  it('closes on asyncDispose', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    let client: Awaited<ReturnType<typeof createMCPClientFromTransport>>
    {
      await using c = await createMCPClientFromTransport(clientTransport)
      client = c
      expect(await c.tools()).toBeDefined()
    }
    // after scope exit the client is closed; calling tools() rejects
    await expect(client.tools()).rejects.toThrow()
  })
})

describe('clientOptions', () => {
  function recordingValidator(): {
    schemas: Array<unknown>
    provider: jsonSchemaValidator
  } {
    const schemas: Array<unknown> = []
    return {
      schemas,
      provider: {
        // The SDK type says accepted data is T. This recorder accepts every input.
        getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
          schemas.push(schema)
          const validate: JsonSchemaValidator<T> = (input) => {
            const data = input as T
            return { valid: true, data, errorMessage: undefined }
          }
          return validate
        },
      },
    }
  }

  it('forwards a custom jsonSchemaValidator to the SDK client', async () => {
    const { clientTransport } = await makeServerWithStructuredTool()
    const { schemas, provider } = recordingValidator()
    await using client = await createMCPClientFromTransport(
      clientTransport,
      undefined,
      { jsonSchemaValidator: provider },
    )

    // The SDK compiles each output validator from the tool list cache.
    await client.tools()
    await client.callTool('lookup_user', { id: 'u-1' })

    expect(schemas).toEqual([expect.objectContaining({ type: 'object' })])
  })

  it('accepts clientOptions through createMCPClient', async () => {
    const { clientTransport } = await makeServerWithStructuredTool()
    const { schemas, provider } = recordingValidator()
    await using client = await createMCPClient({
      transport: clientTransport,
      clientOptions: { jsonSchemaValidator: provider },
    })

    await client.tools()
    await client.callTool('lookup_user', { id: 'u-1' })

    expect(schemas).toHaveLength(1)
  })

  it('falls back to the SDK default when no clientOptions are given', async () => {
    const { clientTransport } = await makeServerWithStructuredTool()
    await using client = await createMCPClientFromTransport(clientTransport)
    await client.tools()

    const result = await client.callTool('lookup_user', { id: 'u-1' })

    expect(result.structuredContent).toEqual({ id: 'u-1', name: 'Ada' })
  })

  it('reports clientOptions on getInfo so a rebuilt client keeps them', async () => {
    // `createMcpAppCallHandler` reconnects per call from `getInfo()`. A
    // descriptor that dropped `clientOptions` would hand the rebuilt client
    // back to the SDK's AJV default — the exact failure this option exists to
    // avoid, reintroduced for every MCP Apps widget call.
    const { clientTransport } = await makeServerWithStructuredTool()
    const { provider } = recordingValidator()
    await using client = await createMCPClient({
      transport: clientTransport,
      prefix: 'weather',
      clientOptions: { jsonSchemaValidator: provider },
    })

    expect(client.getInfo().clientOptions).toEqual({
      jsonSchemaValidator: provider,
    })
  })

  it('omits clientOptions from getInfo when none were given', async () => {
    const { clientTransport } = await makeServerWithStructuredTool()
    await using client = await createMCPClientFromTransport(clientTransport)

    // `toStrictEqual` rather than reading `.clientOptions`: the contract is that
    // the key is OMITTED, and `toBeUndefined()` passes either way.
    expect(client.getInfo()).toStrictEqual({
      transport: undefined,
      prefix: undefined,
    })
  })
})

describe('requestOptions', () => {
  it('limits the connect handshake with the timeout', async () => {
    // Nothing listens on the other end, so only the 50 ms timeout ends connect.
    const [clientTransport] = InMemoryTransport.createLinkedPair()
    const error: unknown = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 50 },
    }).catch((e: unknown) => e)
    if (!(error instanceof MCPConnectionError)) {
      throw new Error('expected MCPConnectionError')
    }
    expect(String(error.cause)).toContain('timed out after 50ms')
  }, 5000)

  it('sends the timeout with tools/list, tools/call, resources, and prompts', async () => {
    const { clientTransport } = await makeSilentServer()
    await using client = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 50 },
    })
    // The server never answers, so only the 50 ms timeout ends a request.
    await expect(client.tools()).rejects.toThrow('Request timed out')
    await expect(client.callTool('slow')).rejects.toThrow('Request timed out')
    await expect(client.resources()).rejects.toThrow('Request timed out')
    await expect(client.readResource('file:///a.txt')).rejects.toThrow(
      'Request timed out',
    )
    await expect(client.resourceTemplates()).rejects.toThrow(
      'Request timed out',
    )
    await expect(client.prompts()).rejects.toThrow('Request timed out')
    await expect(client.getPrompt('brief')).rejects.toThrow('Request timed out')
    // Both request shapes: no schema, and a result schema.
    await expect(client.request({ method: 'resources/list' })).rejects.toThrow(
      'Request timed out',
    )
    await expect(
      client.request({ method: 'prompts/list' }, z.object({})),
    ).rejects.toThrow('Request timed out')
  }, 5000)

  it('sends the timeout with the spec 2025 listTools cache fill', async () => {
    const { clientTransport } = await makeServerThatAnswersListOnce()
    await using client = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 50 },
    })
    // The raw walk gets the first answer. Only the cache fill is left
    // unanswered, so only the 50 ms timeout can end it.
    await expect(client.tools()).rejects.toThrow('Request timed out')
  }, 5000)

  it('restarts the timeout on progress with resetTimeoutOnProgress', async () => {
    const { clientTransport, sawProgressToken } = await makeProgressServer()
    await using client = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 200, resetTimeoutOnProgress: true },
    })
    // The tool runs 300 ms and reports progress every 50 ms.
    const result = await client.callTool('slow')
    expect(result.content).toEqual([{ type: 'text', text: 'done' }])
    // The client asked for progress, so the server could send it.
    expect(sawProgressToken()).toBe(true)
  })

  it('times out a long tool without resetTimeoutOnProgress', async () => {
    const { clientTransport } = await makeProgressServer()
    await using client = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 200 },
    })
    await expect(client.callTool('slow')).rejects.toThrow('Request timed out')
  })

  it('sends requestOptions with the execute of tools from client.tools()', async () => {
    const { clientTransport } = await makeProgressServer()
    await using client = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 200 },
    })
    const [tool] = await client.tools()
    await expect(
      tool!.execute!(
        {},
        { threadId: 'thread-1', toolCallId: 't', emitCustomEvent: () => {} },
      ),
    ).rejects.toThrow('Request timed out')
  })

  it('sends requestOptions with the execute of tools from client.tools([defs])', async () => {
    const { clientTransport } = await makeProgressServer()
    await using client = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 200 },
    })
    const [tool] = await client.tools([
      toolDefinition({
        name: 'slow',
        description: 'Slow tool',
        inputSchema: z.object({}),
      }),
    ])
    await expect(
      tool!.execute!(
        {},
        { threadId: 'thread-1', toolCallId: 't', emitCustomEvent: () => {} },
      ),
    ).rejects.toThrow('Request timed out')
  })

  it('reports requestOptions on getInfo so a rebuilt client keeps them', async () => {
    const { clientTransport } = await makeServerWithWeatherTool()
    await using client = await createMCPClient({
      transport: clientTransport,
      requestOptions: { timeout: 5000 },
    })
    expect(client.getInfo()).toStrictEqual({
      transport: undefined,
      prefix: undefined,
      requestOptions: { timeout: 5000 },
    })
  })
})

// tools/list always returns a new cursor, so pagination never reaches the last page.
async function makeServerWithUnendingToolList() {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  const server = new Server(
    { name: 'unending-list', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler('tools/list', (request) => {
    const cursor = request.params?.cursor
    const index = cursor === undefined ? 0 : Number(cursor)
    return {
      tools: [
        {
          name: `tool_${index}`,
          inputSchema: { type: 'object' },
        },
      ],
      nextCursor: String(index + 1),
    }
  })
  await server.connect(serverTransport)
  return { server, clientTransport }
}

// Spec 2026 server. Tool-list changes are sent only after subscriptions/listen.
// The server has no public setter for the negotiated era, so the test sets it.
async function makeModernChangingServer(options?: { failListen?: boolean }) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  const server = new Server(
    { name: 'modern-changing', version: '1.0.0' },
    {
      capabilities: { tools: { listChanged: true } },
      supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS, '2026-07-28'],
    },
  )
  Object.assign(server, { _negotiatedProtocolVersion: '2026-07-28' })
  let listRequests = 0
  let listening = false
  server.setRequestHandler('tools/list', () => {
    listRequests += 1
    return {
      tools: [
        {
          name: 'tool_a',
          description: 'A',
          inputSchema: { type: 'object' },
        },
      ],
    }
  })
  server.setRequestHandler('tools/call', (request) => ({
    content: [{ type: 'text' as const, text: `called ${request.params.name}` }],
  }))
  await server.connect(serverTransport)
  const previous = serverTransport.onmessage
  serverTransport.onmessage = (message, extra) => {
    if (!isSubscriptionsListen(message)) {
      previous?.(message, extra)
      return
    }
    if (options?.failListen) {
      void serverTransport.send({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32603, message: 'listen failed' },
      })
      return
    }
    listening = true
    void server.notification({
      method: 'notifications/subscriptions/acknowledged',
      params: {
        _meta: {
          'io.modelcontextprotocol/subscriptionId': message.id,
        },
        notifications: { toolsListChanged: true },
      },
    })
  }
  return {
    server,
    clientTransport,
    getListRequests: () => listRequests,
    sawListen: () => listening,
    notifyToolListChanged: async () => {
      if (!listening) return
      await server.sendToolListChanged()
    },
  }
}

function isSubscriptionsListen(
  message: JSONRPCMessage,
): message is JSONRPCMessage & {
  method: 'subscriptions/listen'
  id: string | number
} {
  if (!('method' in message) || !('id' in message)) return false
  return (
    message.method === 'subscriptions/listen' &&
    (typeof message.id === 'string' || typeof message.id === 'number')
  )
}

// A spec 2025 server that never answers a request after the handshake.
async function makeSilentServer() {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  const server = new Server(
    { name: 'silent', version: '1.0.0' },
    { capabilities: { tools: {}, resources: {}, prompts: {} } },
  )
  const never = () => new Promise<never>(() => {})
  server.setRequestHandler('tools/list', never)
  server.setRequestHandler('tools/call', never)
  server.setRequestHandler('resources/list', never)
  server.setRequestHandler('resources/read', never)
  server.setRequestHandler('resources/templates/list', never)
  server.setRequestHandler('prompts/list', never)
  server.setRequestHandler('prompts/get', never)
  await server.connect(serverTransport)
  return { server, clientTransport }
}

// A spec 2025 server that answers the first tools/list and never answers again.
async function makeServerThatAnswersListOnce() {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  const server = new Server(
    { name: 'answers-once', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  let calls = 0
  server.setRequestHandler('tools/list', () => {
    calls += 1
    if (calls > 1) return new Promise<never>(() => {})
    return {
      tools: [{ name: 'slow', inputSchema: { type: 'object' as const } }],
    }
  })
  await server.connect(serverTransport)
  return { server, clientTransport }
}

// A spec 2025 tool that runs 300 ms. It reports progress every 50 ms when
// the request carries a progressToken.
async function makeProgressServer() {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  const server = new Server(
    { name: 'progress', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  let sawToken = false
  server.setRequestHandler('tools/list', () => ({
    tools: [{ name: 'slow', inputSchema: { type: 'object' as const } }],
  }))
  server.setRequestHandler('tools/call', async (_request, ctx) => {
    const progressToken = ctx.mcpReq._meta?.progressToken
    if (progressToken !== undefined) sawToken = true
    for (let step = 1; step <= 6; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      if (progressToken !== undefined) {
        await ctx.mcpReq.notify({
          method: 'notifications/progress',
          params: { progressToken, progress: step, total: 6 },
        })
      }
    }
    return { content: [{ type: 'text' as const, text: 'done' }] }
  })
  await server.connect(serverTransport)
  return { server, clientTransport, sawProgressToken: () => sawToken }
}

describe('spec 2026 Mcp-Param headers', () => {
  // A strict spec 2026 HTTP server, like GitHub's. It rejects a tools/call
  // whose Mcp-Param-Region header is missing or differs from the argument.
  function strictHeaderServer() {
    const regions: Array<string | null> = []
    const tool = {
      name: 'lookup',
      inputSchema: {
        type: 'object',
        properties: { region: { type: 'string', 'x-mcp-header': 'Region' } },
        required: ['region'],
      },
    }
    const transport = new StreamableHTTPClientTransport(
      new URL('https://fixture.example/mcp'),
      {
        protocolVersion: '2026-07-28',
        fetch: async (_url, init) => {
          if (typeof init?.body !== 'string') {
            return new Response(null, { status: 405 })
          }
          const body = JSON.parse(init.body)
          if (body.id === undefined) return new Response(null, { status: 202 })
          if (body.method === 'tools/call') {
            const region = new Headers(init.headers).get('Mcp-Param-Region')
            regions.push(region)
            if (region !== body.params.arguments.region) {
              return Response.json(
                {
                  jsonrpc: '2.0',
                  id: body.id,
                  error: { code: -32020, message: 'Mcp-Param-Region mismatch' },
                },
                { status: 400 },
              )
            }
          }
          const result =
            body.method === 'server/discover'
              ? {
                  supportedVersions: ['2026-07-28'],
                  serverInfo: { name: 'fixture', version: '1' },
                  capabilities: { tools: {} },
                }
              : body.method === 'tools/list'
                ? { tools: [tool] }
                : { content: [{ type: 'text', text: 'ok' }] }
          return Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              resultType: 'complete',
              ttlMs: 0,
              cacheScope: 'private',
              ...result,
            },
          })
        },
      },
    )
    return { transport, regions }
  }

  it('sends the x-mcp-header argument as a header from tools()', async () => {
    const { transport, regions } = strictHeaderServer()
    const mcp = await createMCPClient({ transport })
    try {
      const [tool] = await mcp.tools()
      await expect(tool!.execute!({ region: 'eu' })).resolves.toBe('ok')
      expect(regions).toEqual(['eu'])
    } finally {
      await mcp.close()
    }
  })

  it('sends the x-mcp-header argument as a header from callTool()', async () => {
    const { transport, regions } = strictHeaderServer()
    const mcp = await createMCPClient({ transport })
    try {
      const result = await mcp.callTool('lookup', { region: 'eu' })
      expect(result.content).toEqual([{ type: 'text', text: 'ok' }])
      expect(regions).toEqual(['eu'])
    } finally {
      await mcp.close()
    }
  })
})
