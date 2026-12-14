import { describe, it, expect } from 'vitest'
import {
  DISCOVERY_TOOL_NAME,
  LazyToolManager,
} from '../src/activities/chat/tools/lazy-tool-manager'
import type { Tool } from '../src/types'

function makeTool(
  name: string,
  opts?: { lazy?: boolean; execute?: (args: any) => any },
): Tool {
  return {
    name,
    description: `Tool: ${name}`,
    execute: opts?.execute ?? (async (args: any) => args),
    lazy: opts?.lazy,
  }
}

/** Find the discovery tool from the active tools list */
function findDiscoveryTool(manager: LazyToolManager): Tool | undefined {
  return manager.getActiveTools().find((t) => t.name === DISCOVERY_TOOL_NAME)
}

describe('LazyToolManager', () => {
  describe('construction and separation', () => {
    it('returns all tools unchanged when none are lazy', () => {
      const tools = [makeTool('a'), makeTool('b')]
      const manager = new LazyToolManager(tools, [])

      const active = manager.getActiveTools()
      expect(active).toHaveLength(2)
      expect(active.map((t) => t.name)).toEqual(['a', 'b'])
    })

    it('does not create discovery tool when no tools are lazy', () => {
      const tools = [makeTool('a'), makeTool('b')]
      const manager = new LazyToolManager(tools, [])

      const discovery = findDiscoveryTool(manager)
      expect(discovery).toBeUndefined()
    })

    it('separates lazy tools from eager tools', () => {
      const tools = [
        makeTool('eager1'),
        makeTool('lazy1', { lazy: true }),
        makeTool('eager2'),
        makeTool('lazy2', { lazy: true }),
      ]
      const manager = new LazyToolManager(tools, [])

      const active = manager.getActiveTools()
      const names = active.map((t) => t.name)

      // Eager tools should be present
      expect(names).toContain('eager1')
      expect(names).toContain('eager2')

      // Lazy tools should NOT be present (not yet discovered)
      expect(names).not.toContain('lazy1')
      expect(names).not.toContain('lazy2')

      // Discovery tool should be present
      expect(names).toContain(DISCOVERY_TOOL_NAME)

      // Total: 2 eager + 1 discovery = 3
      expect(active).toHaveLength(3)
    })
  })

  describe('discovery tool', () => {
    it('has correct name and description listing tool names', () => {
      const tools = [
        makeTool('lazyA', { lazy: true }),
        makeTool('lazyB', { lazy: true }),
      ]
      const manager = new LazyToolManager(tools, [])

      const discovery = findDiscoveryTool(manager)
      expect(discovery).toBeDefined()
      expect(discovery!.name).toBe(DISCOVERY_TOOL_NAME)
      expect(discovery!.description).toContain('lazyA')
      expect(discovery!.description).toContain('lazyB')
    })

    it('discovers valid tools and returns descriptions + schemas', async () => {
      const tools = [
        {
          name: 'weather',
          description: 'Get weather info',
          lazy: true,
          execute: async () => ({}),
          inputSchema: {
            type: 'object',
            properties: {
              location: { type: 'string', description: 'City name' },
            },
            required: ['location'],
          },
        } satisfies Tool,
      ]
      const manager = new LazyToolManager(tools, [])

      const discovery = findDiscoveryTool(manager)
      const result = await discovery!.execute!({
        toolNames: ['weather'],
      })

      expect(result.tools).toHaveLength(1)
      expect(result.tools[0].name).toBe('weather')
      expect(result.tools[0].description).toBe('Get weather info')
      expect(result.tools[0].inputSchema).toBeDefined()
      expect(result.errors).toBeUndefined()
    })

    it('returns errors for unknown tool names', async () => {
      const tools = [makeTool('lazyA', { lazy: true })]
      const manager = new LazyToolManager(tools, [])

      const discovery = findDiscoveryTool(manager)
      const result = await discovery!.execute!({
        toolNames: ['nonexistent'],
      })

      expect(result.tools).toHaveLength(0)
      expect(result.errors).toBeDefined()
      expect(result.errors).toHaveLength(1)
      expect(result.errors![0]).toContain('nonexistent')
    })

    it('handles mix of valid and invalid tool names', async () => {
      const tools = [
        makeTool('lazyA', { lazy: true }),
        makeTool('lazyB', { lazy: true }),
      ]
      const manager = new LazyToolManager(tools, [])

      const discovery = findDiscoveryTool(manager)
      const result = await discovery!.execute!({
        toolNames: ['lazyA', 'bogus', 'lazyB'],
      })

      expect(result.tools).toHaveLength(2)
      expect(result.tools.map((t: any) => t.name)).toEqual(['lazyA', 'lazyB'])
      expect(result.errors).toHaveLength(1)
      expect(result.errors![0]).toContain('bogus')
    })
  })

  describe('state tracking', () => {
    it('includes discovered tools in getActiveTools after discovery', async () => {
      const tools = [
        makeTool('eager1'),
        makeTool('lazyA', { lazy: true }),
        makeTool('lazyB', { lazy: true }),
      ]
      const manager = new LazyToolManager(tools, [])

      // Discover lazyA via the discovery tool
      const discovery = findDiscoveryTool(manager)
      await discovery!.execute!({ toolNames: ['lazyA'] })

      const active = manager.getActiveTools()
      const names = active.map((t) => t.name)

      expect(names).toContain('eager1')
      expect(names).toContain('lazyA')
      expect(names).not.toContain('lazyB')
      // Discovery tool should still be present since lazyB remains undiscovered
      expect(names).toContain(DISCOVERY_TOOL_NAME)
    })

    it('resets hasNewlyDiscoveredTools after getActiveTools', async () => {
      const tools = [makeTool('lazyA', { lazy: true })]
      const manager = new LazyToolManager(tools, [])

      expect(manager.hasNewlyDiscoveredTools()).toBe(false)

      const discovery = findDiscoveryTool(manager)
      await discovery!.execute!({ toolNames: ['lazyA'] })
      expect(manager.hasNewlyDiscoveredTools()).toBe(true)

      manager.getActiveTools()
      expect(manager.hasNewlyDiscoveredTools()).toBe(false)
    })

    it('removes discovery tool when all lazy tools discovered', async () => {
      const tools = [
        makeTool('lazyA', { lazy: true }),
        makeTool('lazyB', { lazy: true }),
      ]
      const manager = new LazyToolManager(tools, [])

      const discovery = findDiscoveryTool(manager)
      await discovery!.execute!({
        toolNames: ['lazyA', 'lazyB'],
      })

      const active = manager.getActiveTools()
      const names = active.map((t) => t.name)

      expect(names).toContain('lazyA')
      expect(names).toContain('lazyB')
      expect(names).not.toContain(DISCOVERY_TOOL_NAME)
    })

    it('correctly identifies undiscovered lazy tools via isUndiscoveredLazyTool', async () => {
      const tools = [
        makeTool('eager1'),
        makeTool('lazyA', { lazy: true }),
        makeTool('lazyB', { lazy: true }),
      ]
      const manager = new LazyToolManager(tools, [])

      expect(manager.isUndiscoveredLazyTool('lazyA')).toBe(true)
      expect(manager.isUndiscoveredLazyTool('lazyB')).toBe(true)
      expect(manager.isUndiscoveredLazyTool('eager1')).toBe(false)
      expect(manager.isUndiscoveredLazyTool('nonexistent')).toBe(false)

      const discovery = findDiscoveryTool(manager)
      await discovery!.execute!({ toolNames: ['lazyA'] })

      expect(manager.isUndiscoveredLazyTool('lazyA')).toBe(false)
      expect(manager.isUndiscoveredLazyTool('lazyB')).toBe(true)
    })

    it('provides helpful error message for undiscovered tools', () => {
      const tools = [makeTool('lazyA', { lazy: true })]
      const manager = new LazyToolManager(tools, [])

      const errorMsg = manager.getUndiscoveredToolError('lazyA')
      expect(errorMsg).toContain('lazyA')
      expect(errorMsg).toContain(DISCOVERY_TOOL_NAME)
      expect(errorMsg).toContain('must be discovered first')
    })
  })

  describe('executable tools (re-discovery robustness)', () => {
    it('keeps the discovery tool executable after all lazy tools are discovered', async () => {
      const tools = [makeTool('lazyA', { lazy: true })]
      const manager = new LazyToolManager(tools, [])

      // Discover the only lazy tool -> discovery tool removed from advertised set.
      const discovery = findDiscoveryTool(manager)
      await discovery!.execute!({ toolNames: ['lazyA'] })

      const active = manager.getActiveTools()
      expect(active.map((t) => t.name)).not.toContain(DISCOVERY_TOOL_NAME)

      // A re-discovery call should still resolve the discovery tool for execution.
      const exec = manager.getExecutableTools(active, [DISCOVERY_TOOL_NAME])
      expect(exec.map((t) => t.name)).toContain(DISCOVERY_TOOL_NAME)
    })

    it('does not change the set when no pending call references discovery', () => {
      const tools = [makeTool('lazyA', { lazy: true })]
      const manager = new LazyToolManager(tools, [])

      const active = manager.getActiveTools()
      const exec = manager.getExecutableTools(active, ['somethingElse'])
      expect(exec).toEqual(active)
    })

    it('does not duplicate the discovery tool while it is still advertised', () => {
      const tools = [
        makeTool('lazyA', { lazy: true }),
        makeTool('lazyB', { lazy: true }),
      ]
      const manager = new LazyToolManager(tools, [])

      const active = manager.getActiveTools()
      expect(active.map((t) => t.name)).toContain(DISCOVERY_TOOL_NAME)

      const exec = manager.getExecutableTools(active, [DISCOVERY_TOOL_NAME])
      const discoveryCount = exec.filter(
        (t) => t.name === DISCOVERY_TOOL_NAME,
      ).length
      expect(discoveryCount).toBe(1)
    })

    it('no-ops when there are no lazy tools', () => {
      const tools = [makeTool('a'), makeTool('b')]
      const manager = new LazyToolManager(tools, [])

      const active = manager.getActiveTools()
      const exec = manager.getExecutableTools(active, [DISCOVERY_TOOL_NAME])
      expect(exec).toEqual(active)
    })
  })

  describe('discovery of tools that are already offered', () => {
    it('returns an eager tool instead of "Unknown tool"', async () => {
      const manager = new LazyToolManager(
        [makeTool('eagerA'), makeTool('lazyA', { lazy: true })],
        [],
      )
      const active = manager.getActiveTools()
      const exec = manager.getExecutableTools(active, [DISCOVERY_TOOL_NAME])
      const discovery = exec.find((t) => t.name === DISCOVERY_TOOL_NAME)

      const result = await discovery!.execute!({ toolNames: ['eagerA'] })

      expect(result.tools).toEqual([
        { name: 'eagerA', description: 'Tool: eagerA' },
      ])
      expect(result.errors).toBeUndefined()
      expect(manager.hasNewlyDiscoveredTools()).toBe(false)
    })

    it('returns a tool that a middleware added to the offered set', async () => {
      const manager = new LazyToolManager(
        [makeTool('lazyA', { lazy: true })],
        [],
      )
      const offered = [...manager.getActiveTools(), makeTool('fromMiddleware')]
      const exec = manager.getExecutableTools(offered, [DISCOVERY_TOOL_NAME])
      const discovery = exec.find((t) => t.name === DISCOVERY_TOOL_NAME)

      const result = await discovery!.execute!({
        toolNames: ['fromMiddleware'],
      })

      expect(result.tools.map((t: Tool) => t.name)).toEqual(['fromMiddleware'])
      expect(result.errors).toBeUndefined()
    })

    it('still rejects an eager tool that a middleware filtered out', async () => {
      const manager = new LazyToolManager(
        [makeTool('eagerA'), makeTool('lazyA', { lazy: true })],
        [],
      )
      const offered = manager
        .getActiveTools()
        .filter((t) => t.name !== 'eagerA')
      const exec = manager.getExecutableTools(offered, [DISCOVERY_TOOL_NAME])
      const discovery = exec.find((t) => t.name === DISCOVERY_TOOL_NAME)

      const result = await discovery!.execute!({ toolNames: ['eagerA'] })

      expect(result.tools).toEqual([])
      expect(result.errors).toEqual([
        "Unknown tool: 'eagerA'. Available tools: [lazyA]",
      ])
    })
  })

  describe('idempotent discovery', () => {
    it('re-discovering an already-discovered tool returns its schema but does not flag a new discovery', async () => {
      const tools = [
        {
          name: 'weather',
          description: 'Get weather info',
          lazy: true,
          execute: async () => ({}),
          inputSchema: {
            type: 'object',
            properties: { location: { type: 'string' } },
            required: ['location'],
          },
        } satisfies Tool,
      ]
      const manager = new LazyToolManager(tools, [])
      // Capture the discovery tool instance while it is still advertised; its
      // execute closure stays valid even after it leaves the advertised set.
      const discovery = findDiscoveryTool(manager)

      // First discovery flags a new discovery.
      await discovery!.execute!({ toolNames: ['weather'] })
      expect(manager.hasNewlyDiscoveredTools()).toBe(true)
      manager.getActiveTools() // resets the flag

      // Re-discovery still returns the schema, but does NOT flag a refresh.
      const result = await discovery!.execute!({ toolNames: ['weather'] })
      expect(result.tools).toHaveLength(1)
      expect(result.tools[0].name).toBe('weather')
      expect(manager.hasNewlyDiscoveredTools()).toBe(false)
    })
  })

  describe('message history scanning', () => {
    it('pre-populates discovered tools from message history', () => {
      const tools = [
        makeTool('lazyA', { lazy: true }),
        makeTool('lazyB', { lazy: true }),
        makeTool('lazyC', { lazy: true }),
      ]
      const messages = [
        { role: 'user', content: 'hello' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tc_1',
              type: 'function',
              function: {
                name: DISCOVERY_TOOL_NAME,
                arguments: JSON.stringify({ toolNames: ['lazyA'] }),
              },
            },
          ],
        },
        {
          role: 'tool',
          content: JSON.stringify({
            tools: [
              {
                name: 'lazyA',
                description: 'Tool: lazyA',
                inputSchema: {},
              },
            ],
          }),
          toolCallId: 'tc_1',
        },
      ]

      const manager = new LazyToolManager(tools, messages as any)

      const active = manager.getActiveTools()
      const names = active.map((t) => t.name)

      // lazyA should already be discovered from history
      expect(names).toContain('lazyA')
      // lazyB and lazyC still undiscovered
      expect(names).not.toContain('lazyB')
      expect(names).not.toContain('lazyC')
      // Discovery tool should still exist
      expect(names).toContain(DISCOVERY_TOOL_NAME)
    })

    it('handles malformed discovery results in history gracefully', () => {
      const tools = [makeTool('lazyA', { lazy: true })]
      const messages = [
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tc_bad',
              type: 'function',
              function: {
                name: DISCOVERY_TOOL_NAME,
                arguments: '{}',
              },
            },
          ],
        },
        {
          role: 'tool',
          content: 'THIS IS NOT VALID JSON{{{',
          toolCallId: 'tc_bad',
        },
      ]

      // Should not throw
      expect(() => new LazyToolManager(tools, messages as any)).not.toThrow()

      const manager = new LazyToolManager(tools, messages as any)
      // lazyA should still be undiscovered
      expect(manager.isUndiscoveredLazyTool('lazyA')).toBe(true)
    })

    it('ignores discovery results for tools not in current tool list', () => {
      const tools = [makeTool('lazyA', { lazy: true })]
      const messages = [
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'tc_1',
              type: 'function',
              function: {
                name: DISCOVERY_TOOL_NAME,
                arguments: JSON.stringify({
                  toolNames: ['removedTool'],
                }),
              },
            },
          ],
        },
        {
          role: 'tool',
          content: JSON.stringify({
            tools: [
              {
                name: 'removedTool',
                description: 'This tool no longer exists',
                inputSchema: {},
              },
            ],
          }),
          toolCallId: 'tc_1',
        },
      ]

      const manager = new LazyToolManager(tools, messages as any)

      // removedTool should not appear in discovered set (it's not in lazyToolMap)
      expect(manager.isUndiscoveredLazyTool('removedTool')).toBe(false)
      // lazyA is still undiscovered
      expect(manager.isUndiscoveredLazyTool('lazyA')).toBe(true)
    })
  })
})

function lazyTool(name: string, description: string) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties: {} },
    lazy: true,
  }
}

describe('LazyToolManager — catalog includeDescription', () => {
  it("lists names only by default ('none'), preserving legacy output", () => {
    const mgr = new LazyToolManager([lazyTool('alpha', 'Does A. Extra.')], [])
    const discovery = mgr
      .getActiveTools()
      .find((t) => t.name === '__lazy__tool__discovery__')
    expect(discovery?.description).toContain('Available tools: [alpha].')
  })

  it('includes first sentences when configured', () => {
    const mgr = new LazyToolManager(
      [lazyTool('alpha', 'Does A. Extra.'), lazyTool('beta', 'Does B. Extra.')],
      [],
      { includeDescription: 'first-sentence' },
    )
    const discovery = mgr
      .getActiveTools()
      .find((t) => t.name === '__lazy__tool__discovery__')
    expect(discovery?.description).toContain('alpha — Does A.')
    expect(discovery?.description).toContain('beta — Does B.')
  })
})

describe("LazyToolManager — catalog 'search'", () => {
  const tools = [
    lazyTool('search_inventory', 'Search the guitar inventory.'),
    lazyTool('check_stock', 'Check stock level for a guitar.'),
  ]
  const discoveryOf = (mgr: LazyToolManager) =>
    mgr.getActiveTools().find((t) => t.name === DISCOVERY_TOOL_NAME)!

  it('lists no tool names and accepts a query', () => {
    const discovery = discoveryOf(
      new LazyToolManager(tools, [], { catalog: 'search' }),
    )
    expect(discovery.description).not.toContain('search_inventory')
    expect(discovery.description).not.toContain('check_stock')
    expect(discovery.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        query: { type: 'string' },
        toolNames: { type: 'array', items: { type: 'string' } },
      },
    })
    expect(discovery.inputSchema).not.toHaveProperty('anyOf')
  })

  it('discovers the tools that match a query, sent from the next step', async () => {
    const mgr = new LazyToolManager(tools, [], { catalog: 'search' })
    const result = await discoveryOf(mgr).execute!({ query: 'stock level' })
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
      'check_stock',
    ])
    expect(mgr.hasNewlyDiscoveredTools()).toBe(true)
    expect(mgr.getActiveTools().map((t) => t.name)).toContain('check_stock')
  })

  it('says when nothing matches, without listing the tools', async () => {
    const mgr = new LazyToolManager(tools, [], { catalog: 'search' })
    const result = await discoveryOf(mgr).execute!({ query: 'weather' })
    expect(result.tools).toEqual([])
    expect(result.errors?.[0]).toContain("No tools match 'weather'")
    const unknown = await discoveryOf(mgr).execute!({ toolNames: ['nope'] })
    expect(unknown.errors?.[0]).not.toContain('search_inventory')
  })

  it('still discovers exact names', async () => {
    const mgr = new LazyToolManager(tools, [], { catalog: 'search' })
    const result = await discoveryOf(mgr).execute!({
      toolNames: ['search_inventory'],
    })
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
      'search_inventory',
    ])
  })

  it('returns an error when called with no query and no names', async () => {
    const mgr = new LazyToolManager(tools, [], { catalog: 'search' })
    const result = await discoveryOf(mgr).execute!({})
    expect(result.tools).toEqual([])
    expect(result.errors?.[0]).toContain('Pass a query or toolNames.')
  })

  it('a second search returns tools not yet discovered', async () => {
    const mgr = new LazyToolManager(tools, [], { catalog: 'search' })
    await discoveryOf(mgr).execute!({ query: 'stock level' })
    const result = await discoveryOf(mgr).execute!({ query: 'guitar' })
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
      'search_inventory',
    ])
  })

  it('says tools are already available when a repeat query has no new match', async () => {
    const mgr = new LazyToolManager(tools, [], { catalog: 'search' })
    await discoveryOf(mgr).execute!({ query: 'stock level' })
    const result = await discoveryOf(mgr).execute!({ query: 'stock level' })
    expect(result.tools).toEqual([])
    expect(result.errors?.[0]).toContain('Already available: check_stock')
    expect(result.errors?.[0]).not.toContain('No tools match')
  })

  it('returns a query match and an exact name together', async () => {
    const mgr = new LazyToolManager(tools, [], { catalog: 'search' })
    const result = await discoveryOf(mgr).execute!({
      query: 'stock level',
      toolNames: ['search_inventory'],
    })
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      'check_stock',
      'search_inventory',
    ])
  })
})

describe('LazyToolManager rescanMessages', () => {
  const discoveryMessages = (names: Array<string>) => [
    {
      role: 'assistant',
      toolCalls: [
        {
          id: 'disc_1',
          type: 'function',
          function: {
            name: DISCOVERY_TOOL_NAME,
            arguments: JSON.stringify({ toolNames: names }),
          },
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'disc_1',
      content: JSON.stringify({
        tools: names.map((name) => ({ name, description: `Tool: ${name}` })),
      }),
    },
  ]

  it('merges newly discovered lazy tools while preserving added, transformed, and removed tools', () => {
    const eagerKeep = makeTool('eagerKeep')
    const eagerDrop = makeTool('eagerDrop')
    const lazyA = makeTool('lazyA', { lazy: true })
    const lazyB = makeTool('lazyB', { lazy: true })
    const manager = new LazyToolManager(
      [eagerKeep, eagerDrop, lazyA, lazyB],
      [],
    )

    const wrappedKeep = { ...eagerKeep, description: 'Wrapped' }
    const added = makeTool('addedByMiddleware')
    const current = [
      wrappedKeep,
      manager.getActiveTools().find((t) => t.name === DISCOVERY_TOOL_NAME)!,
      added,
    ]

    const next = manager.rescanMessages(discoveryMessages(['lazyA']), current)
    expect(next).not.toBeNull()
    expect(next!.map((t) => t.name)).toEqual([
      'eagerKeep',
      DISCOVERY_TOOL_NAME,
      'addedByMiddleware',
      'lazyA',
    ])
    expect(next![0]).toBe(wrappedKeep)
    expect(next![2]).toBe(added)
    expect(manager.isUndiscoveredLazyTool('lazyA')).toBe(false)
    expect(manager.isUndiscoveredLazyTool('lazyB')).toBe(true)
    expect(manager.hasNewlyDiscoveredTools()).toBe(false)
  })

  it('drops the discovery tool when all lazy tools are discovered', () => {
    const lazyA = makeTool('lazyA', { lazy: true })
    const added = makeTool('added')
    const manager = new LazyToolManager([lazyA], [])
    const current = [...manager.getActiveTools(), added]

    const next = manager.rescanMessages(discoveryMessages(['lazyA']), current)
    expect(next).toEqual([added, lazyA])
  })

  it('returns null without injecting lazy tools when discovery tool was removed', () => {
    const lazyA = makeTool('lazyA', { lazy: true })
    const extra = makeTool('extra')
    const manager = new LazyToolManager([lazyA], [])

    expect(
      manager.rescanMessages(discoveryMessages(['lazyA']), [extra]),
    ).toBeNull()
    expect(manager.isUndiscoveredLazyTool('lazyA')).toBe(true)
  })

  it('returns null when no new lazy tools are discovered', () => {
    const lazyA = makeTool('lazyA', { lazy: true })
    const manager = new LazyToolManager([lazyA], [])
    const current = manager.getActiveTools()

    expect(
      manager.rescanMessages([{ role: 'user', content: 'hi' }], current),
    ).toBeNull()
  })
})
