import { toRunErrorPayload } from '../../error-payload'
import type {
  MCPServerSnapshot,
  MCPToolSnapshot,
} from '@tanstack/ai-event-client'
import type { AnyServerTool } from '../tools/tool-definition'
import { EventType } from '../../../types'
import type { CustomEvent } from '../../../types'

/**
 * True only when the server says that it runs in development. The MCP state has
 * server names, tool lists, and error messages, so an unknown environment
 * counts as production.
 *
 * Do not add a `typeof process` guard. A bundler can replace the literal and
 * leave `process` undefined, and the guard would then turn the state off.
 */
export function isDevelopment(): boolean {
  try {
    return process.env.NODE_ENV === 'development'
  } catch {
    return false
  }
}

/**
 * The message of an error and of its causes. Node reports a dead server as
 * `fetch failed`, and only the cause says why. On `localhost` that cause has
 * an empty message and a `code`.
 */
function errorText(error: unknown): string {
  const parts: Array<string> = []
  let current = error
  // The limit stops a chain that points back at itself.
  while (current instanceof Error && parts.length < 5) {
    const { code } = current as { code?: unknown }
    parts.push(current.message || String(code ?? current.name))
    current = current.cause
  }
  return parts.join(': ') || toRunErrorPayload(error).message
}

function mcpMetadata(tool: AnyServerTool) {
  return (
    tool.metadata as
      | {
          mcp?: {
            annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
          }
        }
      | undefined
  )?.mcp
}

function describeTool(
  tool: AnyServerTool,
  lazyNames: ReadonlySet<string>,
): MCPToolSnapshot {
  const annotations = mcpMetadata(tool)?.annotations
  return {
    name: tool.name,
    description: tool.description,
    readOnly: annotations?.readOnlyHint,
    destructive: annotations?.destructiveHint,
    ...(lazyNames.has(tool.name) && { lazy: true }),
    ...(tool.needsApproval && { needsApproval: true }),
  }
}

export interface ServerDiscovery {
  client: object
  result: PromiseSettledResult<Array<AnyServerTool>>
}

// Custom sources only promise tools() and close(). Read the optional identity
// separately, so even a throwing getter cannot hide a successful listing.
function identity(client: object) {
  const fields: Pick<MCPServerSnapshot, 'name' | 'version' | 'prefix'> = {}
  try {
    if ('serverInfo' in client) {
      const info = client.serverInfo
      if (info && typeof info === 'object') {
        const name = 'name' in info ? info.name : undefined
        const version = 'version' in info ? info.version : undefined
        if (typeof name === 'string') fields.name = name
        if (typeof version === 'string') fields.version = version
      }
    }
    // getInfo() includes transport settings and can be an unrelated async
    // method on a custom source. Only read the client's display prefix.
    const prefix = 'prefix' in client ? client.prefix : undefined
    if (typeof prefix === 'string' && prefix) fields.prefix = prefix
  } catch {
    // A source may already have closed after discovery failed.
  }
  return fields
}

export function describeServer(
  { client, result }: ServerDiscovery,
  lazyNames: ReadonlySet<string>,
  agent: string | undefined,
): MCPServerSnapshot {
  return {
    ...identity(client),
    ...(agent && { agent }),
    tools:
      result.status === 'fulfilled'
        ? result.value.map((tool) => describeTool(tool, lazyNames))
        : [],
    ...(result.status === 'rejected' && { error: errorText(result.reason) }),
  }
}

export function mcpStateChunk(
  servers: Array<MCPServerSnapshot>,
  runId: string,
): CustomEvent {
  return {
    type: EventType.CUSTOM,
    name: 'mcp:state',
    value: { type: 'tanstack.ai.mcp', runId, servers },
    timestamp: Date.now(),
  }
}
