import type {
  ChatMiddleware,
  ChatMiddlewareContext,
} from '../activities/chat/middleware/types'
import type {
  SchemaInput,
  StreamChunk,
  Tool,
  ToolExecutionContext,
} from '../types'

/** Tool configuration exposed to the model by a GenUI server adapter. */
export interface GenUIToolConfig {
  /** Default tool name exposed to the model (overridden by `genUI({ toolName })`). */
  readonly name: string
  /** Tool description shown to the model. */
  readonly description: string
  /** JSON Schema or Standard Schema for tool arguments. */
  readonly inputSchema?: SchemaInput
}

/** Per-request stateful session for a GenUI server adapter. */
export interface GenUIServerSession {
  /** Observe, transform, or expand stream chunks (e.g., emit ACTIVITY_SNAPSHOT / ACTIVITY_DELTA). */
  onChunk?: (
    chunk: StreamChunk,
  ) =>
    | void
    | StreamChunk
    | Array<StreamChunk>
    | null
    | Promise<void | StreamChunk | Array<StreamChunk> | null>
  /** Handle the render tool's server execution and return feedback to the model. */
  execute?: (
    args: unknown,
    context?: ToolExecutionContext,
  ) => unknown | Promise<unknown>
  /** Clean up per-request resources on finish, abort, or error. */
  dispose?: () => void | Promise<void>
}

/** Server-side hooks for a Generative UI adapter. */
export interface GenUIServerAdapter {
  /** Primary render tool added to `chat()` when not already present. */
  readonly tool?: GenUIToolConfig
  /** Additional tools injected into `chat()`. */
  readonly tools?: ReadonlyArray<Tool<any, any, any, any, any>>
  /** Model-facing instructions appended to `systemPrompts`. */
  readonly instructions?: string | (() => string)
  /** Create a per-request session for streaming / tool execution. */
  readonly createSession?: (options: {
    toolName: string
    ctx: ChatMiddlewareContext<any>
  }) => GenUIServerSession
}

/** Minimal chat message shape required by client surface extractors. */
export interface GenUIMessageLike {
  readonly parts: ReadonlyArray<unknown>
}

/** Client-side surface extraction hooks for a Generative UI adapter. */
export interface GenUIClientAdapter<TSurface = unknown> {
  /** Fold `UIMessage` parts (e.g., activity parts) into renderer-ready surfaces. */
  readonly extractSurfaces: (
    messages: ReadonlyArray<GenUIMessageLike>,
  ) => Array<TSurface>
}

/**
 * Format-agnostic Generative UI adapter contract.
 * Implemented by protocol packages such as `@tanstack/ai-a2ui`,
 * `@tanstack/ai-standard-ui`, or custom user adapters.
 */
export interface GenUIAdapter<TSurface = unknown> {
  /** Adapter identifier (e.g., `'a2ui'`, `'standard-ui'`). */
  readonly name: string
  /** Cache key for client memoization (defaults to `name`). */
  readonly key?: string
  /** Server middleware hooks consumed by `genUI()`. */
  readonly server?: GenUIServerAdapter
  /** Client surface extraction hooks consumed by `genUiSurfaces()` / `useGenUi()`. */
  readonly client?: GenUIClientAdapter<TSurface>
}

/** Extract the surface type produced by a {@link GenUIAdapter}. */
export type InferGenUISurface<TAdapter> =
  TAdapter extends GenUIAdapter<infer TSurface> ? TSurface : unknown

/** Options for {@link genUI}. */
export interface GenUIOptions {
  /** The Generative UI adapter to wire into `chat()`. */
  readonly adapter: GenUIAdapter<any>
  /** Override the adapter's default render tool name. */
  readonly toolName?: string
}

/**
 * Type-safe helper for authoring a custom {@link GenUIAdapter}.
 */
export function defineGenUIAdapter<TSurface>(
  adapter: GenUIAdapter<TSurface>,
): GenUIAdapter<TSurface> {
  return adapter
}

/**
 * Chat middleware that wires any {@link GenUIAdapter} into `chat()`.
 * Adds the adapter's render tool and instructions, delegates stream chunk
 * handling and tool execution per request, and cleans up on completion.
 */
export function genUI(options: GenUIOptions): ChatMiddleware {
  const { adapter } = options
  const server = adapter.server
  if (!server) {
    throw new TypeError(
      `GenUI adapter "${adapter.name}" does not support server middleware.`,
    )
  }

  const effectiveToolName = options.toolName ?? server.tool?.name ?? 'render_ui'
  const instructions =
    typeof server.instructions === 'function'
      ? server.instructions()
      : server.instructions

  const sessions = new Map<string, GenUIServerSession>()
  const toolCallSessions = new Map<string, GenUIServerSession>()

  const ensureSession = (
    ctx: ChatMiddlewareContext<any>,
  ): GenUIServerSession => {
    let session = sessions.get(ctx.requestId)
    if (!session) {
      session =
        server.createSession?.({ toolName: effectiveToolName, ctx }) ?? {}
      sessions.set(ctx.requestId, session)
    }
    return session
  }

  const renderTool: Tool | undefined = server.tool
    ? {
        name: effectiveToolName,
        description: server.tool.description,
        ...(server.tool.inputSchema !== undefined
          ? { inputSchema: server.tool.inputSchema }
          : {}),
        execute: async (args: unknown, context?: ToolExecutionContext) => {
          const session = context?.toolCallId
            ? toolCallSessions.get(context.toolCallId)
            : undefined
          if (session?.execute) {
            return session.execute(args, context)
          }
          return { status: 'rendered' }
        },
      }
    : undefined

  const cleanup = async (ctx: { requestId: string }) => {
    const session = sessions.get(ctx.requestId)
    if (!session) return
    sessions.delete(ctx.requestId)
    for (const [toolCallId, owner] of toolCallSessions) {
      if (owner === session) toolCallSessions.delete(toolCallId)
    }
    await session.dispose?.()
  }

  return {
    name: `gen-ui:${adapter.name}`,
    onConfig(_ctx, config) {
      const existingNames = new Set(config.tools.map((t) => t.name))
      const addedTools: Array<Tool> = []
      if (renderTool && !existingNames.has(renderTool.name)) {
        addedTools.push(renderTool)
        existingNames.add(renderTool.name)
      }
      for (const extra of server.tools ?? []) {
        if (!existingNames.has(extra.name)) {
          addedTools.push(extra)
          existingNames.add(extra.name)
        }
      }

      const needsInstructions =
        Boolean(instructions) &&
        !config.systemPrompts.some((p) => p === instructions)

      if (addedTools.length === 0 && !needsInstructions) return
      return {
        ...(addedTools.length > 0
          ? { tools: [...config.tools, ...addedTools] }
          : {}),
        ...(needsInstructions && instructions
          ? { systemPrompts: [...config.systemPrompts, instructions] }
          : {}),
      }
    },
    async onChunk(ctx, chunk) {
      const session = ensureSession(ctx)
      if (!session.onChunk) return
      return session.onChunk(chunk)
    },
    onBeforeToolCall(ctx, hookCtx) {
      if (hookCtx.toolName === effectiveToolName && hookCtx.toolCallId) {
        toolCallSessions.set(hookCtx.toolCallId, ensureSession(ctx))
      }
    },
    onAfterToolCall(_ctx, info) {
      toolCallSessions.delete(info.toolCallId)
    },
    onFinish: cleanup,
    onAbort: cleanup,
    onError: cleanup,
  }
}
