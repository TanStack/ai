import { toRunErrorPayload } from '../../error-payload'
import type {
  MCPServerSnapshot,
  MCPToolSnapshot,
} from '@tanstack/ai-event-client'
import type { AnyServerTool } from '../tools/tool-definition'
import type { MCPToolSource } from './types'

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
            serverId?: string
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

/**
 * Describes the servers behind one source: a client is one server, a pool has
 * many. It copies single fields, because the rest of `getInfo()` has the
 * transport with its headers and env.
 */
export function describeServers(
  source: MCPToolSource,
  result: PromiseSettledResult<Array<AnyServerTool>>,
  lazyNames: ReadonlySet<string>,
  agent: string | undefined,
): Array<MCPServerSnapshot> {
  const clients = source.clients ? Object.values(source.clients) : [source]
  const tools = result.status === 'fulfilled' ? result.value : []
  return clients.map((client) => {
    const prefix = client.getInfo?.().prefix
    const { serverInfo } = client
    return {
      ...(prefix && { prefix }),
      ...(serverInfo && { name: serverInfo.name, version: serverInfo.version }),
      ...(agent && { agent }),
      tools: tools
        // ponytail: two pool servers with `prefix: ''` both list each other's
        // tools. To fix it, put the pool key on the tool metadata.
        .filter(
          (tool) =>
            clients.length === 1 || mcpMetadata(tool)?.serverId === prefix,
        )
        .map((tool) => describeTool(tool, lazyNames)),
      ...(result.status === 'rejected' && { error: errorText(result.reason) }),
    }
  })
}
