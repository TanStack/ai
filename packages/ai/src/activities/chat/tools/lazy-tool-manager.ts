import { convertSchemaToJsonSchema } from './schema-converter'
import {
  lazySearchInputSchema,
  renderLazyCatalogEntry,
  searchLazyTools,
} from './lazy-tools'
import type { AnyTool, LazyToolsConfig, Tool } from '../../../types'

/**
 * Name of the synthetic tool the LLM calls to discover lazy tools.
 *
 * Exported so callers building custom message-compaction / history-trimming
 * logic can reference the discovery tool by constant instead of hard-coding
 * the string (which is an internal contract that could change).
 */
export const DISCOVERY_TOOL_NAME = '__lazy__tool__discovery__'

type LazyHistoryMessage = {
  role: string
  content?: any
  toolCalls?: Array<{
    id: string
    type: string
    function: { name: string; arguments: string }
  }>
  toolCallId?: string
}

/**
 * Manages lazy tool discovery for the chat agent loop.
 *
 * Lazy tools are not sent to the LLM initially. Instead, a synthetic
 * "discovery tool" is provided that lets the LLM discover lazy tools
 * by name, receiving their full descriptions and schemas on demand.
 */
export class LazyToolManager {
  private readonly eagerTools: ReadonlyArray<Tool>
  private readonly lazyToolMap: Map<string, Tool>
  private readonly discoveredTools: Set<string>
  private hasNewDiscoveries: boolean
  private readonly discoveryTool: Tool | null
  private readonly lazyToolsConfig: LazyToolsConfig
  /** Tools offered to the model this turn, set by `getExecutableTools()`. */
  private offeredTools = new Map<string, AnyTool>()

  constructor(
    tools: ReadonlyArray<Tool>,
    messages: ReadonlyArray<LazyHistoryMessage>,
    lazyToolsConfig: LazyToolsConfig = {},
  ) {
    this.lazyToolsConfig = lazyToolsConfig
    const eager: Array<Tool> = []
    this.lazyToolMap = new Map()
    this.discoveredTools = new Set()
    this.hasNewDiscoveries = false

    // Separate tools into eager and lazy
    for (const tool of tools) {
      if (tool.lazy) {
        this.lazyToolMap.set(tool.name, tool)
      } else {
        eager.push(tool)
      }
    }
    this.eagerTools = eager

    // If no lazy tools, no discovery tool needed
    if (this.lazyToolMap.size === 0) {
      this.discoveryTool = null
      return
    }

    // Scan message history to pre-populate discoveredTools
    this.scanMessageHistory(messages)

    // Create the synthetic discovery tool
    this.discoveryTool = this.createDiscoveryTool()
  }

  /**
   * Returns the set of tools that should be sent to the LLM:
   * eager tools + discovered lazy tools + discovery tool (if undiscovered tools remain).
   * Resets the hasNewDiscoveries flag.
   */
  getActiveTools(): Array<Tool> {
    this.hasNewDiscoveries = false

    const active: Array<Tool> = [...this.eagerTools]

    // Add discovered lazy tools
    for (const name of this.discoveredTools) {
      const tool = this.lazyToolMap.get(name)
      if (tool) {
        active.push(tool)
      }
    }

    // Add discovery tool if there are still undiscovered lazy tools
    if (
      this.discoveryTool &&
      this.discoveredTools.size < this.lazyToolMap.size
    ) {
      active.push(this.discoveryTool)
    }

    return active
  }

  /**
   * Returns the tools that should be available for *execution* this turn.
   *
   * This is the advertised set (`getActiveTools()`, passed in as `activeTools`)
   * plus the discovery tool when a pending call references it but it is no
   * longer advertised. Once every lazy tool has been discovered the discovery
   * tool is dropped from the advertised set, but a model may still re-request
   * discovery (long context / hallucination); keeping it executable lets that
   * call return the schemas again instead of failing with "Unknown tool".
   *
   * The advertised set is intentionally left unchanged — only execution lookup
   * is widened. Operates on the already-built `activeTools`: it must NOT call
   * `getActiveTools()`, which would reset `hasNewDiscoveries` before the
   * post-execution refresh check in the agent loop.
   */
  getExecutableTools(
    activeTools: ReadonlyArray<AnyTool>,
    pendingToolCallNames: ReadonlyArray<string>,
  ): ReadonlyArray<AnyTool> {
    // `activeTools` is the set after middleware. The discovery tool reads it
    // so it does not call an offered tool "Unknown".
    this.offeredTools = new Map(
      activeTools
        .filter((t) => t.name !== DISCOVERY_TOOL_NAME)
        .map((t) => [t.name, t]),
    )
    if (
      this.discoveryTool &&
      pendingToolCallNames.includes(DISCOVERY_TOOL_NAME) &&
      !activeTools.some((t) => t.name === DISCOVERY_TOOL_NAME)
    ) {
      return [...activeTools, this.discoveryTool]
    }
    return activeTools
  }

  /**
   * Returns whether new tools have been discovered since the last getActiveTools() call.
   */
  hasNewlyDiscoveredTools(): boolean {
    return this.hasNewDiscoveries
  }

  /**
   * Returns true if the given name is a lazy tool that has not yet been discovered.
   */
  isUndiscoveredLazyTool(name: string): boolean {
    return this.lazyToolMap.has(name) && !this.discoveredTools.has(name)
  }

  /**
   * Returns a helpful error message for when an undiscovered lazy tool is called.
   */
  getUndiscoveredToolError(name: string): string {
    return `Error: Tool '${name}' must be discovered first. Call ${DISCOVERY_TOOL_NAME} with toolNames: ['${name}'] to discover it.`
  }

  /**
   * Re-scans message history (for example, after `init` `onConfig` middleware
   * loads persisted messages) and merges newly discovered lazy tools into
   * `currentTools` without clobbering middleware-added, transformed, or
   * removed tools.
   *
   * If middleware removed the discovery tool from `currentTools`, no lazy
   * tools are injected. Returns `null` when `currentTools` does not change.
   */
  rescanMessages(
    messages: ReadonlyArray<LazyHistoryMessage>,
    currentTools: ReadonlyArray<AnyTool>,
  ): Array<AnyTool> | null {
    if (this.lazyToolMap.size === 0) return null
    if (!currentTools.some((t) => t.name === DISCOVERY_TOOL_NAME)) return null

    const newlyDiscovered = this.scanMessageHistory(messages)
    if (newlyDiscovered.length === 0) return null

    const allDiscovered = this.discoveredTools.size >= this.lazyToolMap.size
    const nextTools: Array<AnyTool> = allDiscovered
      ? currentTools.filter((t) => t.name !== DISCOVERY_TOOL_NAME)
      : [...currentTools]

    const existingNames = new Set(nextTools.map((t) => t.name))
    for (const name of newlyDiscovered) {
      if (existingNames.has(name)) continue
      const tool = this.lazyToolMap.get(name)
      if (tool) {
        nextTools.push(tool)
        existingNames.add(name)
      }
    }

    return nextTools
  }

  /**
   * Scans message history to find previously discovered lazy tools.
   * Looks for assistant messages with discovery tool calls and their
   * corresponding tool result messages.
   * Returns the names of lazy tools newly added to `discoveredTools`.
   */
  private scanMessageHistory(
    messages: ReadonlyArray<LazyHistoryMessage>,
  ): Array<string> {
    const newlyDiscovered: Array<string> = []
    // Collect tool call IDs for discovery tool invocations
    const discoveryCallIds = new Set<string>()

    for (const msg of messages) {
      if (msg.role === 'assistant' && msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          if (tc.function.name === DISCOVERY_TOOL_NAME) {
            discoveryCallIds.add(tc.id)
          }
        }
      }
    }

    if (discoveryCallIds.size === 0) return newlyDiscovered

    // Find corresponding tool result messages
    for (const msg of messages) {
      if (
        msg.role === 'tool' &&
        msg.toolCallId &&
        discoveryCallIds.has(msg.toolCallId)
      ) {
        try {
          const content =
            typeof msg.content === 'string'
              ? msg.content
              : JSON.stringify(msg.content)
          const parsed = JSON.parse(content)
          if (parsed && Array.isArray(parsed.tools)) {
            for (const tool of parsed.tools) {
              if (
                tool &&
                typeof tool.name === 'string' &&
                this.lazyToolMap.has(tool.name) &&
                !this.discoveredTools.has(tool.name)
              ) {
                this.discoveredTools.add(tool.name)
                newlyDiscovered.push(tool.name)
              }
            }
          }
        } catch {
          // Malformed JSON — skip gracefully
        }
      }
    }

    return newlyDiscovered
  }

  /**
   * Creates the synthetic discovery tool that the LLM can call
   * to discover lazy tools' descriptions and schemas.
   */
  private createDiscoveryTool(): Tool {
    const undiscoveredNames = (): Array<string> => {
      const names: Array<string> = []
      for (const [name] of this.lazyToolMap) {
        if (!this.discoveredTools.has(name)) {
          names.push(name)
        }
      }
      return names
    }

    const lazyToolMap = this.lazyToolMap

    // Build the static description, rendering each entry per includeDescription.
    // With the default 'none' this is byte-identical to the legacy output.
    const include = this.lazyToolsConfig.includeDescription ?? 'none'
    const allLazyEntries = Array.from(this.lazyToolMap.values()).map((t) =>
      renderLazyCatalogEntry(t.name, t.description, include),
    )
    // With catalog 'search', no tool is listed: the model finds them by query.
    const search = this.lazyToolsConfig.catalog === 'search'
    const description = search
      ? `You have access to additional tools that are not listed here. Call this tool with a query that says what you need to do. It returns the best matching tools with their full descriptions and argument schemas, and you can use them after that. You can also pass exact tool names.`
      : `You have access to additional tools that can be discovered. Available tools: [${allLazyEntries.join(', ')}]. Call this tool with a list of tool names to discover their full descriptions and argument schemas before using them.`

    // Use the arrow function to capture `this` context
    const manager = this

    return {
      name: DISCOVERY_TOOL_NAME,
      description,
      inputSchema: search
        ? lazySearchInputSchema
        : {
            type: 'object',
            properties: {
              toolNames: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'List of tool names to discover. Each name must match one of the available tools.',
              },
            },
            required: ['toolNames'],
          },
      execute: (args: { toolNames?: Array<string>; query?: string }) => {
        const tools: Array<{
          name: string
          description: string
          inputSchema?: any
        }> = []
        const errors: Array<string> = []

        const names = new Set(args.toolNames ?? [])
        const query = args.query?.trim() ?? ''
        if (search && !query && names.size === 0) {
          errors.push('Pass a query or toolNames.')
        } else if (search && query) {
          const ranked = searchLazyTools(
            lazyToolMap.values(),
            query,
            lazyToolMap.size,
          )
          const fresh = ranked
            .filter((tool) => !manager.discoveredTools.has(tool.name))
            .slice(0, 10)
          if (ranked.length === 0) {
            errors.push(
              `No tools match '${query.slice(0, 80)}'. Try other words.`,
            )
          } else if (fresh.length === 0) {
            const listed = ranked
              .slice(0, 10)
              .map((tool) => tool.name)
              .join(', ')
            errors.push(`Already available: ${listed}.`)
          }
          for (const tool of fresh) names.add(tool.name)
        }

        for (const name of names) {
          const lazyTool = lazyToolMap.get(name)
          // A tool already offered this turn (eager, discovered, or added by
          // middleware) returns its schema like a re-discovered lazy tool.
          const tool = lazyTool ?? manager.offeredTools.get(name)
          if (tool) {
            // Only flag a refresh for genuinely new discoveries. Re-requesting
            // an already-discovered tool still returns its schema below (the
            // model asked for it), but must not trigger a redundant tool-list
            // refresh + continue in the agent loop.
            if (lazyTool && !manager.discoveredTools.has(name)) {
              manager.discoveredTools.add(name)
              manager.hasNewDiscoveries = true
            }
            const jsonSchema = tool.inputSchema
              ? convertSchemaToJsonSchema(tool.inputSchema)
              : undefined
            tools.push({
              name: tool.name,
              description: tool.description,
              ...(jsonSchema ? { inputSchema: jsonSchema } : {}),
            })
          } else {
            errors.push(
              search
                ? `Unknown tool: '${name}'. Call this tool with a query to find tools.`
                : `Unknown tool: '${name}'. Available tools: [${undiscoveredNames().join(', ')}]`,
            )
          }
        }

        const result: {
          tools: typeof tools
          errors?: Array<string>
        } = { tools }

        if (errors.length > 0) {
          result.errors = errors
        }

        return result
      },
    }
  }
}
