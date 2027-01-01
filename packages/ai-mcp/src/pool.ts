import { createMCPClient } from './client'
import { DuplicateToolNameError, MCPConnectionError } from './errors'
import type { MCPClient } from './client'
import type {
  MCPClientOptions,
  McpServerTool,
  ServerDescriptor,
  ToolsOptions,
} from './types'
import type {
  ClientOptions,
  ReadResourceResult,
} from '@modelcontextprotocol/client'
import type { TransportConfig } from './transport'

// Shared by the pool and chat without adding an option to custom sources.
const MCP_SERVER_LISTING = Symbol.for('tanstack.ai.mcp.serverListing')

export type MCPClientsConfig = Record<string, MCPClientOptions>

export interface MCPClients<
  TServers extends Record<string, ServerDescriptor> = Record<
    string,
    ServerDescriptor
  >,
> {
  /** Typed per-server access (typed defs, resources, prompts on one server). */
  readonly clients: { [K in keyof TServers]: MCPClient<TServers[K]> }
  /**
   * All servers' tools, flattened and auto-prefixed by config key.
   * `options` (including `lazy`) is forwarded to every client's `tools()`.
   */
  tools: (options?: ToolsOptions) => Promise<Array<McpServerTool>>
  /**
   * Reads an MCP resource by URI from the server that owns it. A `ui://`
   * read must reach that server.
   *
   * - `options.serverId`: when it equals a client's prefix, only that client
   *   is read, and its error is thrown as is. Otherwise each client is tried
   *   in turn and the first result that contains `uri` is returned. If all
   *   clients fail, the thrown error has every client error as its cause.
   * - `options.meta`: sent as the request `_meta` to each server that is read.
   *
   * Required so a pool source emits `ui-resource` events for MCP Apps widgets
   * (the chat manager binds `readResource` only when the source exposes it).
   */
  readResource: (
    uri: string,
    options?: { serverId?: string; meta?: Record<string, unknown> },
  ) => Promise<ReadResourceResult>
  /**
   * Lists concrete resources from every server in the pool. Used by
   * `chat({ mcp: { attachResources: { auto: true } } })`.
   */
  resources: (options?: {
    signal?: AbortSignal
  }) => Promise<Array<{ uri: string; name?: string; mimeType?: string }>>
  /**
   * Renders a prompt from the first server that has it. Used by
   * `chat({ mcp: { prompts } })`.
   */
  getPrompt: (
    name: string,
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Promise<{
    messages: Array<{
      role: string
      content?: { type: string; text?: string } | null
    }>
  }>
  /**
   * The connection descriptors for every server in the pool, keyed by config
   * key (the serverId / default prefix). Used by `createMcpAppCallHandler` to
   * reconnect per-call (serverless-safe) without a separate transport-config
   * map. Each value mirrors the owning client's `getInfo()`.
   */
  getServers: () => Record<
    string,
    {
      transport: TransportConfig | undefined
      prefix: string | undefined
      clientOptions?: ClientOptions
      toolFilter?: MCPClientOptions['toolFilter']
      needsApproval?: MCPClientOptions['needsApproval']
      toolName?: MCPClientOptions['toolName']
      requestOptions?: MCPClientOptions['requestOptions']
    }
  >
  /** Close every client. */
  close: () => Promise<void>
  [Symbol.asyncDispose]: () => Promise<void>
}

export async function createMCPClients<
  TServers extends Record<string, ServerDescriptor> = Record<
    string,
    ServerDescriptor
  >,
>(
  // When TServers is a generated `MCPServers` map, the config keys are
  // constrained to the declared servers (missing/typo'd key → compile error).
  config: { [K in keyof TServers]: MCPClientOptions } & MCPClientsConfig,
): Promise<MCPClients<TServers>> {
  const names = Object.keys(config)

  // Connect all in parallel; on any failure, close the successes and throw once.
  const settled = await Promise.allSettled(
    names.map(async (name) => {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const opts = config[name]!
      // default prefix = config key; `prefix: ''` disables; explicit string wins
      const prefix = opts.prefix === undefined ? name : opts.prefix || undefined
      const client = await createMCPClient({ ...opts, prefix })
      return [name, client] as readonly [string, MCPClient<ServerDescriptor>]
    }),
  )

  const ok = settled.filter(
    (
      r,
    ): r is PromiseFulfilledResult<
      readonly [string, MCPClient<ServerDescriptor>]
    > => r.status === 'fulfilled',
  )
  const failed = settled
    .map((r, i) => (r.status === 'rejected' ? names[i] : null))
    .filter((n): n is string => n !== null)

  if (failed.length > 0) {
    // Cleanup already-connected clients — no leaks.
    await Promise.allSettled(ok.map((r) => r.value[1].close()))
    // Attach the first rejection's reason as the cause so the underlying
    // connect error isn't lost (mirrors the tools() path).
    const firstRejection = settled.find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    )
    throw new MCPConnectionError(
      `Failed to connect MCP server(s): ${failed.join(', ')}`,
      firstRejection?.reason,
    )
  }

  // Cast via `unknown`: the runtime map is descriptor-agnostic
  // (`MCPClient<ServerDescriptor>` values), but per-key the public type is the
  // narrowed `MCPClient<TServers[K]>`. Those no longer structurally overlap
  // because `tools()` is now descriptor-typed (`DescriptorTools<TServer>`), yet
  // the generated descriptor is a compile-time overlay only — the runtime
  // values are identical, so the through-`unknown` cast is sound here.
  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- descriptor is a compile-time overlay; runtime MCPClient values are identical regardless of TServer
  const clients = Object.fromEntries(ok.map((r) => r.value)) as unknown as {
    [K in keyof TServers]: MCPClient<TServers[K]>
  }

  const pool: MCPClients<TServers> = {
    clients,
    async tools(
      options?: ToolsOptions & {
        /** @internal Report each listing before the pool flattens or rejects it. */
        [MCP_SERVER_LISTING]?: (
          client: object,
          result: PromiseSettledResult<Array<McpServerTool>>,
        ) => void
      },
    ): Promise<Array<McpServerTool>> {
      // Settle (like the connect path) so a single failing server is reported
      // by config key instead of rejecting with an unattributed SDK error.
      const entries = Object.entries(clients)
      const results = await Promise.allSettled(
        entries.map(([, c]) =>
          (c as MCPClient<ServerDescriptor>).tools(options),
        ),
      )
      const report = options?.[MCP_SERVER_LISTING]
      if (report) {
        entries.forEach(([, client], i) => {
          const result = results[i]
          if (result) report(client, result)
        })
      }
      const failedNames = entries
        .map(([key], i) => (results[i]?.status === 'rejected' ? key : null))
        .filter((k): k is string => k !== null)
      if (failedNames.length > 0) {
        const firstFailure = results.find(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        )
        throw new MCPConnectionError(
          `Failed to list tools from MCP server(s): ${failedNames.join(', ')}`,
          firstFailure?.reason,
        )
      }
      const all = results.flatMap((r) =>
        r.status === 'fulfilled' ? r.value : [],
      )
      const seen = new Set<string>()
      for (const t of all) {
        if (seen.has(t.name)) throw new DuplicateToolNameError(t.name)
        seen.add(t.name)
      }
      return all
    },
    getServers(): Record<
      string,
      {
        transport: TransportConfig | undefined
        prefix: string | undefined
        clientOptions?: ClientOptions
        toolFilter?: MCPClientOptions['toolFilter']
        needsApproval?: MCPClientOptions['needsApproval']
        toolName?: MCPClientOptions['toolName']
        requestOptions?: MCPClientOptions['requestOptions']
      }
    > {
      // Keyed by config key (serverId / default prefix). Read each underlying
      // client's original descriptor via getInfo().
      return Object.fromEntries(
        Object.entries(clients).map(([key, c]) => [key, c.getInfo()]),
      )
    },
    async resources(options?: {
      signal?: AbortSignal
    }): Promise<Array<{ uri: string; name?: string; mimeType?: string }>> {
      const listed = await Promise.allSettled(
        Object.values(clients).map((c) =>
          (c as MCPClient<ServerDescriptor>).resources(options),
        ),
      )
      const rejected = listed.filter((result) => result.status === 'rejected')
      if (listed.length > 0 && rejected.length === listed.length) {
        throw new Error(`Failed to list MCP resources from any pooled client`, {
          cause: new AggregateError(rejected.map((result) => result.reason)),
        })
      }
      const uris = new Set<string>()
      const out: Array<{ uri: string; name?: string; mimeType?: string }> = []
      for (const result of listed) {
        if (result.status !== 'fulfilled') continue
        for (const item of result.value) {
          if (uris.has(item.uri)) continue
          uris.add(item.uri)
          out.push(item)
        }
      }
      return out
    },
    async getPrompt(
      name: string,
      args?: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) {
      const errors: Array<unknown> = []
      for (const c of Object.values(clients)) {
        try {
          return await (c as MCPClient<ServerDescriptor>).getPrompt(
            name,
            args,
            options,
          )
        } catch (err) {
          errors.push(err)
        }
      }
      throw new Error(
        `Failed to get MCP prompt "${name}" from any pooled client`,
        { cause: errors.length ? new AggregateError(errors) : undefined },
      )
    },
    async readResource(
      uri: string,
      options?: { serverId?: string; meta?: Record<string, unknown> },
    ): Promise<ReadResourceResult> {
      // A serverId that equals a client prefix names the owner: read only it.
      // Without an owner, try each client. A non-owning server may resolve an
      // unrelated URI, so only accept a result whose `contents` actually
      // include the requested `uri`; otherwise keep trying.
      // ponytail: a client with `prefix: ''` has no serverId, so its reads
      // still try each client, and its meta then reaches every server.
      // Upgrade path: track resource ownership.
      const serverId = options?.serverId
      const all = Object.values(clients)
      const owner =
        serverId === undefined
          ? undefined
          : all.find((c) => c.getInfo().prefix === serverId)
      const candidates = owner === undefined ? all : [owner]
      const errors: Array<unknown> = []
      for (const c of candidates) {
        try {
          const result = await (c as MCPClient<ServerDescriptor>).readResource(
            uri,
            { meta: options?.meta },
          )
          if (result.contents.some((entry) => entry.uri === uri)) {
            return result
          }
        } catch (err) {
          // The owner's error is the real failure: throw it as is.
          if (owner !== undefined) throw err
          errors.push(err)
        }
      }
      // Distinguish the two failure modes and never leave `cause` undefined:
      // - at least one client threw → attach EVERY thrown error as an
      //   AggregateError cause. Keeping all of them matters in a multi-server
      //   pool: if the owning server fails first and an unrelated server fails
      //   after, a "last error wins" cause would bury the error you actually need.
      // - every client responded but none owned the uri → there is no thrown
      //   error to attach, so explain that the uri was not found on any server.
      if (errors.length > 0) {
        throw new Error(
          `Failed to read MCP resource "${uri}": no client could resolve it (${errors.length} error(s) attached)`,
          { cause: new AggregateError(errors) },
        )
      }
      throw new Error(
        `Failed to read MCP resource "${uri}": no configured MCP server owns this uri`,
      )
    },
    async close(): Promise<void> {
      await Promise.all(
        Object.values(clients).map((c) =>
          (c as MCPClient<ServerDescriptor>).close(),
        ),
      )
    },
    async [Symbol.asyncDispose](): Promise<void> {
      await pool.close()
    },
  }

  return pool
}
