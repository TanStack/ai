import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { defineAgent } from '../src/activities/chat/agents/define-agent'
import { MCPDuplicateToolNameError } from '../src/activities/chat/mcp/manager'
import { clientTool, collectChunks, createMockAdapter, ev } from './test-utils'
import type { StreamChunk } from '../src/types'
import type {
  ChatMCPOptions,
  MCPToolSource,
} from '../src/activities/chat/mcp/types'
import type { ChatMiddleware } from '../src/activities/chat/middleware/types'
import type {
  AnyServerTool,
  ServerTool,
} from '../src/activities/chat/tools/tool-definition'

// ============================================================================
// Fake MCP source factory
// ============================================================================

interface FakeSourceOpts {
  /** When true, tools() rejects with an error */
  fail?: boolean
  /** When true, tools() resolves but close() is counted separately */
  failClose?: boolean
}

function fakeSource(
  toolNames: ReadonlyArray<string>,
  opts?: FakeSourceOpts,
): MCPToolSource & {
  readonly closed: boolean
  readonly toolCallCount: number
} {
  let closed = false
  let toolCallCount = 0

  const source = {
    get closed() {
      return closed
    },
    get toolCallCount() {
      return toolCallCount
    },
    tools: (options?: { lazy?: boolean }): Promise<Array<ServerTool>> => {
      toolCallCount++
      if (opts?.fail) {
        return Promise.reject(
          new Error(`discovery failed for ${toolNames[0] ?? 'unknown'}`),
        )
      }
      const tools: Array<ServerTool> = toolNames.map(
        (name) =>
          ({
            __toolSide: 'server' as const,
            name,
            description: `MCP tool: ${name}`,
            execute: (_args: unknown) => ({ mcp: true, tool: name }),
          }) satisfies ServerTool,
      )
      // Spy-able: caller can inspect toolCallCount and options via the spy wrapping tools()
      void options // used by spy in lazyTools test
      return Promise.resolve(tools)
    },
    close: async (): Promise<void> => {
      closed = true
    },
  }
  return source
}

// ============================================================================
// Tests
// ============================================================================

describe('chat({ mcp })', () => {
  // --------------------------------------------------------------------------
  // Case 1: default connection:'close' closes every source after stream drains
  // --------------------------------------------------------------------------
  it('default connection closes sources after stream drains normally', async () => {
    const source = fakeSource(['mcpTool'])

    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('hi'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hello' }],
      mcp: { clients: [source] },
    })

    expect(source.closed).toBe(false)
    await collectChunks(stream as AsyncIterable<StreamChunk>)
    expect(source.closed).toBe(true)
  })

  // --------------------------------------------------------------------------
  // Case 2: connection:'keep-alive' does NOT close sources
  // --------------------------------------------------------------------------
  it("connection:'keep-alive' does not close sources", async () => {
    const source = fakeSource(['mcpTool'])

    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('hi'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hello' }],
      mcp: { clients: [source], connection: 'keep-alive' },
    })

    await collectChunks(stream as AsyncIterable<StreamChunk>)
    expect(source.closed).toBe(false)
  })

  // --------------------------------------------------------------------------
  // Case 3: close fires on ERROR (adapter throws) — source is closed
  // --------------------------------------------------------------------------
  it('source is closed when the adapter stream throws an error', async () => {
    const source = fakeSource(['mcpTool'])

    const { adapter } = createMockAdapter({
      chatStreamFn: () =>
        (async function* (): AsyncIterable<StreamChunk> {
          yield ev.runStarted()
          throw new Error('adapter boom')
        })(),
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hello' }],
      mcp: { clients: [source] },
    })

    await expect(
      collectChunks(stream as AsyncIterable<StreamChunk>),
    ).rejects.toThrow('adapter boom')

    expect(source.closed).toBe(true)
  })

  // --------------------------------------------------------------------------
  // Case 4: close fires on ABORT — source is closed after stream ends
  // --------------------------------------------------------------------------
  it('source is closed when the run is aborted mid-stream', async () => {
    const source = fakeSource(['mcpTool'])
    const abortController = new AbortController()

    const { adapter } = createMockAdapter({
      chatStreamFn: () =>
        (async function* (): AsyncIterable<StreamChunk> {
          yield ev.runStarted()
          yield ev.textStart()
          yield ev.textContent('chunk1')
          yield ev.textContent('chunk2')
          yield ev.textContent('chunk3')
          yield ev.textEnd()
          yield ev.runFinished('stop')
        })(),
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hello' }],
      mcp: { clients: [source] },
      abortController,
    })

    let count = 0
    for await (const _chunk of stream as AsyncIterable<StreamChunk>) {
      count++
      if (count === 2) {
        abortController.abort()
      }
    }

    // Stream drained (early) — the finally block must have run
    expect(source.closed).toBe(true)
  })

  // --------------------------------------------------------------------------
  // Case 5: discovered tools reach the run and execute
  // --------------------------------------------------------------------------
  it('discovered MCP tools are merged into the run and execute when called', async () => {
    const mcpExecuteSpy = vi.fn().mockReturnValue({ mcp: true, result: 'ok' })
    const source: MCPToolSource = {
      tools: async () => [
        {
          __toolSide: 'server' as const,
          name: 'mcpGetData',
          description: 'Fetches data via MCP',
          execute: mcpExecuteSpy,
        } satisfies ServerTool,
      ],
      close: async () => {},
    }

    const { adapter } = createMockAdapter({
      iterations: [
        // First iteration: model calls the MCP-discovered tool
        [
          ev.runStarted(),
          ev.toolStart('call_mcp', 'mcpGetData'),
          ev.toolArgs('call_mcp', '{"id":"42"}'),
          ev.runFinished('tool_calls'),
        ],
        // Second iteration: model produces final text
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('Data fetched.'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Get data' }],
      mcp: { clients: [source] },
    })

    const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

    // The MCP tool execute function ran
    expect(mcpExecuteSpy).toHaveBeenCalledTimes(1)
    expect(mcpExecuteSpy).toHaveBeenCalledWith(
      { id: '42' },
      expect.objectContaining({ toolCallId: 'call_mcp' }),
    )

    // There should be a tool result chunk in the stream
    const toolResultChunks = chunks.filter(
      (c) =>
        c.type === 'TOOL_CALL_RESULT' && 'content' in c && (c as any).content,
    )
    expect(toolResultChunks.length).toBeGreaterThanOrEqual(1)
  })

  // --------------------------------------------------------------------------
  // Case 6: lazyTools:true is forwarded to source.tools({ lazy: true })
  // --------------------------------------------------------------------------
  it('lazyTools:true is forwarded as { lazy: true } to source.tools()', async () => {
    const toolsSpy = vi.fn().mockResolvedValue([
      {
        __toolSide: 'server' as const,
        name: 'lazyMcpTool',
        description: 'lazy tool',
        execute: () => ({ ok: true }),
      } satisfies ServerTool,
    ])

    const source: MCPToolSource = {
      tools: toolsSpy,
      close: async () => {},
    }

    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: { clients: [source], lazyTools: true },
    })

    await collectChunks(stream as AsyncIterable<StreamChunk>)

    expect(toolsSpy).toHaveBeenCalledTimes(1)
    expect(toolsSpy).toHaveBeenCalledWith({ lazy: true })
  })

  it('passes the run abort signal to source.tools()', async () => {
    const toolsSpy = vi.fn().mockResolvedValue([])
    const source: MCPToolSource = { tools: toolsSpy, close: async () => {} }
    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const abortController = new AbortController()

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: { clients: [source] },
      abortController,
    })
    await collectChunks(stream as AsyncIterable<StreamChunk>)

    expect(toolsSpy).toHaveBeenCalledWith({
      lazy: false,
      signal: abortController.signal,
    })
  })

  // --------------------------------------------------------------------------
  // Case 7a: onDiscoveryError returning skips failed source, run proceeds
  // --------------------------------------------------------------------------
  it('onDiscoveryError returning skips the failed source and run proceeds', async () => {
    const failingSource = fakeSource(['willFail'], { fail: true })
    const goodSource = fakeSource(['goodTool'])
    const errorHandler = vi.fn()

    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('ok'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: {
        clients: [failingSource, goodSource],
        onDiscoveryError: errorHandler,
      },
    })

    // Run completes without throwing
    const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
    expect(chunks.some((c) => c.type === 'RUN_FINISHED')).toBe(true)

    // Error handler was called for the failing source
    expect(errorHandler).toHaveBeenCalledTimes(1)
    expect(errorHandler.mock.calls[0]![0]).toBeInstanceOf(Error)
  })

  // --------------------------------------------------------------------------
  // Case 7b: onDiscoveryError throwing causes chat() to reject
  // --------------------------------------------------------------------------
  it('onDiscoveryError throwing causes chat() to reject', async () => {
    const failingSource = fakeSource(['willFail'], { fail: true })

    const { adapter } = createMockAdapter({
      iterations: [],
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: {
        clients: [failingSource],
        onDiscoveryError: (_err: unknown) => {
          throw new Error('fatal discovery')
        },
      },
    })

    await expect(
      collectChunks(stream as AsyncIterable<StreamChunk>),
    ).rejects.toThrow('fatal discovery')
  })

  // --------------------------------------------------------------------------
  // Case 8a: Duplicate tool name across sources rejects with MCPDuplicateToolNameError
  // --------------------------------------------------------------------------
  it('duplicate MCP tool name rejects with MCPDuplicateToolNameError', async () => {
    const source1 = fakeSource(['sharedTool'])
    const source2 = fakeSource(['sharedTool'])

    const { adapter } = createMockAdapter({ iterations: [] })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: { clients: [source1, source2] },
    })

    await expect(
      collectChunks(stream as AsyncIterable<StreamChunk>),
    ).rejects.toBeInstanceOf(MCPDuplicateToolNameError)
  })

  // --------------------------------------------------------------------------
  // Case 8b: cleanup-on-failure — sources that connected are closed when discovery throws
  // --------------------------------------------------------------------------
  it('cleanup-on-failure: connected sources are closed when duplicate tool name is detected', async () => {
    const source1 = fakeSource(['dupTool'])
    const source2 = fakeSource(['dupTool'])

    const { adapter } = createMockAdapter({ iterations: [] })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: { clients: [source1, source2] },
    })

    await expect(
      collectChunks(stream as AsyncIterable<StreamChunk>),
    ).rejects.toBeInstanceOf(MCPDuplicateToolNameError)

    // The duplicate error triggers dispose() — both sources get closed
    expect(source1.closed).toBe(true)
    expect(source2.closed).toBe(true)
  })

  // --------------------------------------------------------------------------
  // Case 8c: cleanup-on-failure under default close when error is thrown directly
  // --------------------------------------------------------------------------
  it('cleanup-on-failure: sources that connected are closed when onDiscoveryError throws', async () => {
    const goodSource = fakeSource(['goodTool'])
    const failSource = fakeSource(['badTool'], { fail: true })

    const { adapter } = createMockAdapter({ iterations: [] })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: {
        clients: [goodSource, failSource],
        // No onDiscoveryError handler → fail-fast (throws)
      },
    })

    await expect(
      collectChunks(stream as AsyncIterable<StreamChunk>),
    ).rejects.toThrow('discovery failed')

    // goodSource connected and must be closed by cleanup-on-failure
    expect(goodSource.closed).toBe(true)
  })
})

// ============================================================================
// Structured-output runners + mcp
//
// chat() has THREE runners (streaming text, streaming structured output, and
// non-streaming/agentic structured output). The mcp wiring (discover → merge →
// dispose) lives in all of them, but the cases above only exercise the
// streaming-text runner. These pin the structured-output runners so the
// discovery/merge/close logic can't silently regress there.
// ============================================================================

describe('chat({ mcp }) — structured-output runners', () => {
  const OutSchema = z.object({ ok: z.boolean() })

  // A single chatStream turn that finishes without a tool call, so the agent
  // loop ends and the runner proceeds to structured-output finalization.
  const finishTurn = () => [
    ev.runStarted(),
    ev.textStart(),
    ev.textContent('{"ok":true}'),
    ev.textEnd(),
    ev.runFinished('stop'),
  ]

  it('streaming structured output (stream:true) discovers MCP tools and closes the source on drain', async () => {
    const source = fakeSource(['mcpTool'])
    const { adapter } = createMockAdapter({
      iterations: [finishTurn()],
      structuredOutput: async () => ({
        data: { ok: true },
        rawText: '{"ok":true}',
      }),
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'extract' }],
      outputSchema: OutSchema,
      stream: true,
      mcp: { clients: [source] },
    })

    await collectChunks(stream)

    expect(source.toolCallCount).toBe(1) // discovery ran in this runner
    expect(source.closed).toBe(true) // dispose ran in this runner
  })

  it('streaming structured output with keep-alive does NOT close the source', async () => {
    const source = fakeSource(['mcpTool'])
    const { adapter } = createMockAdapter({
      iterations: [finishTurn()],
      structuredOutput: async () => ({
        data: { ok: true },
        rawText: '{"ok":true}',
      }),
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'extract' }],
      outputSchema: OutSchema,
      stream: true,
      mcp: { clients: [source], connection: 'keep-alive' },
    })

    await collectChunks(stream)

    expect(source.closed).toBe(false)
  })

  it('non-streaming structured output (Promise) discovers MCP tools and closes the source', async () => {
    const source = fakeSource(['mcpTool'])
    const { adapter } = createMockAdapter({
      iterations: [finishTurn()],
      structuredOutput: async () => ({
        data: { ok: true },
        rawText: '{"ok":true}',
      }),
    })

    const result = await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'extract' }],
      outputSchema: OutSchema,
      mcp: { clients: [source] },
    })

    expect(result).toEqual({ ok: true })
    expect(source.toolCallCount).toBe(1)
    expect(source.closed).toBe(true)
  })

  it('discovered MCP tool executes inside the structured-output agent loop', async () => {
    const mcpExecuteSpy = vi.fn().mockReturnValue({ mcp: true })
    const source: MCPToolSource = {
      tools: async () => [
        {
          __toolSide: 'server' as const,
          name: 'mcpDo',
          description: 'does a thing via MCP',
          execute: mcpExecuteSpy,
        } satisfies ServerTool,
      ],
      close: async () => {},
    }

    const { adapter } = createMockAdapter({
      iterations: [
        // Turn 1: the model calls the MCP-discovered tool.
        [
          ev.runStarted(),
          ev.toolStart('call_mcp', 'mcpDo'),
          ev.toolArgs('call_mcp', '{}'),
          ev.runFinished('tool_calls'),
        ],
        // Turn 2: the model finishes; finalization produces the structured output.
        finishTurn(),
      ],
      structuredOutput: async () => ({
        data: { ok: true },
        rawText: '{"ok":true}',
      }),
    })

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'do it then summarize' }],
      outputSchema: OutSchema,
      stream: true,
      mcp: { clients: [source] },
    })

    await collectChunks(stream)

    expect(mcpExecuteSpy).toHaveBeenCalledTimes(1)
  })
})

describe('chat({ mcp }) abort during discovery', () => {
  /** A source whose discovery the caller aborts; it then rejects like an SDK. */
  function abortingSource(abortController: AbortController): MCPToolSource {
    return {
      tools: (options) => {
        abortController.abort()
        return Promise.reject(options?.signal?.reason)
      },
      close: async () => {},
    }
  }

  it('ends the stream through the abort path and calls onAbort', async () => {
    const { adapter } = createMockAdapter({ iterations: [] })
    const abortController = new AbortController()
    const onAbort = vi.fn()
    const onError = vi.fn()

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: { clients: [abortingSource(abortController)] },
      middleware: [{ name: 'observer', onAbort, onError }],
      abortController,
    })
    await collectChunks(stream as AsyncIterable<StreamChunk>)

    expect(onAbort).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
  })

  it('raises no tool interrupt for a pending client tool after the abort', async () => {
    const { adapter, calls } = createMockAdapter({ iterations: [] })
    const abortController = new AbortController()
    const onAbort = vi.fn()

    const stream = chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        { role: 'user', content: 'Notify me' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_client',
              type: 'function' as const,
              function: {
                name: 'showNotification',
                arguments: '{"message":"done"}',
              },
            },
          ],
        },
      ],
      tools: [clientTool('showNotification')],
      mcp: { clients: [abortingSource(abortController)] },
      middleware: [{ name: 'observer', onAbort }],
      abortController,
    })
    const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

    expect(onAbort).toHaveBeenCalledOnce()
    expect(
      chunks.some(
        (c) =>
          c.type === 'RUN_FINISHED' &&
          'outcome' in c &&
          c.outcome?.type === 'interrupt',
      ),
    ).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('calls onAbort on the structured output path too', async () => {
    const { adapter } = createMockAdapter({ iterations: [] })
    const abortController = new AbortController()
    const onAbort = vi.fn()

    await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      mcp: { clients: [abortingSource(abortController)] },
      middleware: [{ name: 'observer', onAbort }],
      outputSchema: z.object({ ok: z.boolean() }),
      abortController,
    }).catch(() => undefined)

    expect(onAbort).toHaveBeenCalledOnce()
  })
})

// ============================================================================
// The MCP tab of the devtools reads the `mcp:state` chunk. It goes out only in
// development: it has server names, tool lists, and error messages.
// ============================================================================

describe.each(['text', 'structured output'])(
  'chat({ mcp }) devtools state on the %s stream',
  (path) => {
    beforeEach(() => {
      vi.stubEnv('NODE_ENV', 'development')
    })
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    /** Runs one chat and keeps the chunks that arrive before a throw. */
    async function run(
      mcp: ChatMCPOptions,
      middleware?: Array<ChatMiddleware>,
    ) {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('{"ok":true}'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
        structuredOutput: async () => ({
          data: { ok: true },
          rawText: '{"ok":true}',
        }),
      })
      const base = {
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user' as const, content: 'hi' }],
        mcp,
        middleware,
      }
      const stream = (
        path === 'text'
          ? chat(base)
          : chat({
              ...base,
              outputSchema: z.object({ ok: z.boolean() }),
              stream: true,
            })
      ) as AsyncIterable<StreamChunk>

      const chunks: Array<StreamChunk> = []
      let error: unknown
      try {
        for await (const chunk of stream) chunks.push(chunk)
      } catch (thrown) {
        error = thrown
      }
      const states = chunks.filter(
        (chunk) => chunk.type === 'CUSTOM' && chunk.name === 'mcp:state',
      )
      return { chunks, error, states }
    }

    const deadSource = {
      serverInfo: { name: 'docs-server', version: '0.3.1' },
      prefix: 'docs',
      // What Node throws when nothing listens on a localhost port.
      tools: () =>
        Promise.reject(
          new TypeError('fetch failed', {
            cause: Object.assign(new AggregateError([]), {
              code: 'ECONNREFUSED',
            }),
          }),
        ),
      close: async () => {},
    }
    const deadServer = {
      prefix: 'docs',
      name: 'docs-server',
      version: '0.3.1',
      tools: [],
      error: 'fetch failed: ECONNREFUSED',
    }

    it('reports the servers and their tools after the run starts', async () => {
      const mcpTool = (
        name: string,
        serverId: string,
        options?: { needsApproval?: boolean; annotations?: object },
      ): AnyServerTool => {
        const { annotations, ...tool } = options ?? {}
        return {
          __toolSide: 'server',
          name,
          description: `About ${name}`,
          metadata: { mcp: { serverId, annotations } },
          ...tool,
        }
      }
      const getInfo = vi.fn(async () => {
        throw new Error('unrelated custom method')
      })
      const shop = {
        serverInfo: { name: 'guitar-shop', version: '1.2.0' },
        prefix: 'shop',
        transport: { headers: { Authorization: 'Bearer secret' } },
        getInfo,
        tools: async () => [
          mcpTool('shop_search', 'shop', {
            annotations: { readOnlyHint: true },
          }),
          mcpTool('shop_buy', 'shop', {
            annotations: { readOnlyHint: false, destructiveHint: true },
            needsApproval: true,
          }),
        ],
        close: async () => {},
      }
      const docs = {
        prefix: 'kb',
        tools: async () => [mcpTool('kb_lookup', 'kb')],
        close: async () => {},
      }
      const empty = { ...fakeSource([]), prefix: 'empty' }
      const { chunks, states } = await run({
        clients: [shop, docs, empty],
        maxTools: 2,
      })
      const start = chunks.findIndex((c) => c.type === 'RUN_STARTED')
      expect(start).toBeGreaterThanOrEqual(0)
      expect(chunks.findIndex((c) => c === states[0])).toBeGreaterThan(start)
      expect(states[0]).toMatchObject({
        value: {
          servers: [
            {
              prefix: 'shop',
              name: 'guitar-shop',
              version: '1.2.0',
              tools: [
                {
                  name: 'shop_search',
                  description: 'About shop_search',
                  readOnly: true,
                },
                {
                  name: 'shop_buy',
                  description: 'About shop_buy',
                  readOnly: false,
                  destructive: true,
                  needsApproval: true,
                },
              ],
            },
            {
              prefix: 'kb',
              // `maxTools: 2` moved this one behind tool discovery.
              tools: [
                {
                  name: 'kb_lookup',
                  description: 'About kb_lookup',
                  lazy: true,
                },
              ],
            },
            { prefix: 'empty', tools: [] },
          ],
        },
      })
      expect(getInfo).not.toHaveBeenCalled()
      expect(JSON.stringify(chunks)).not.toContain('secret')
    })

    it('shows why a skipped server failed', async () => {
      const { chunks, error, states } = await run({
        clients: [
          fakeSource(['search']),
          deadSource,
          // Not every client rejects with an `Error`.
          { ...deadSource, tools: () => Promise.reject({ message: 'busy' }) },
        ],
        onDiscoveryError: () => {},
      })

      expect(error).toBeUndefined()
      expect(chunks.at(-1)?.type).toBe('RUN_FINISHED')
      expect(states[0]).toMatchObject({
        value: {
          servers: [
            { tools: [{ name: 'search' }] },
            deadServer,
            { ...deadServer, error: 'busy' },
          ],
        },
      })
    })

    it('shows the servers of a run that a failed server stops', async () => {
      const { chunks, error, states } = await run({
        clients: [fakeSource(['search']), deadSource],
      })

      expect(error).toMatchObject({ message: 'fetch failed' })
      const start = chunks.findIndex((c) => c.type === 'RUN_STARTED')
      expect(start).toBeGreaterThanOrEqual(0)
      expect(chunks.findIndex((c) => c === states[0])).toBeGreaterThan(start)
      expect(chunks.some((c) => c.type === 'RUN_FINISHED')).toBe(false)
      expect(states[0]).toMatchObject({
        value: { servers: [{ tools: [{ name: 'search' }] }, deadServer] },
      })
    })

    it('sends nothing when the run ends before it starts', async () => {
      const { chunks } = await run({ clients: [fakeSource(['search'])] }, [
        {
          name: 'replay',
          onConfig: () => {
            throw Object.assign(new Error('already committed'), {
              name: 'InterruptReplaySignal',
              continuationRunId: 'run-0',
            })
          },
        },
      ])

      expect(chunks.map((chunk) => chunk.type)).toEqual(['RUN_FINISHED'])
    })

    it.each(['production', 'test', undefined])(
      'sends nothing when NODE_ENV is %s',
      async (env) => {
        vi.stubEnv('NODE_ENV', env)

        const healthy = await run({ clients: [fakeSource(['search'])] })
        expect(healthy.states).toEqual([])
        expect(healthy.error).toBeUndefined()

        const failed = await run({ clients: [deadSource] })
        expect(failed.chunks).toEqual([])
        expect(failed.error).toMatchObject({ message: 'fetch failed' })
      },
    )
  },
)

describe('chat({ mcp }) devtools state in a subagent', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('names the agent that uses the server', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('Paris'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })
    const researcher = defineAgent({
      name: 'researcher',
      description: 'Looks up facts',
      run: (ctx) =>
        chat({
          adapter,
          messages: ctx.messages,
          mcp: { clients: [fakeSource(['search'])] },
          ...ctx.forward,
        }),
    })

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        subagents: { agents: [researcher], router: () => 'researcher' },
      }) as AsyncIterable<StreamChunk>,
    )

    expect(
      chunks.find(
        (chunk) => chunk.type === 'CUSTOM' && chunk.name === 'mcp:state',
      ),
    ).toMatchObject({
      value: {
        servers: [{ agent: 'researcher', tools: [{ name: 'search' }] }],
      },
    })
  })
})
