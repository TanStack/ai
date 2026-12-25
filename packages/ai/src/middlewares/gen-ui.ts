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

/** Lifecycle state of a {@link GenUISurface}. */
export type GenUISurfaceStatus = 'streaming' | 'ready' | 'error' | 'cancelled'

/** A problem found while reading a surface (for example, an unknown component). */
export interface GenUISurfaceIssue {
  readonly code?: string
  readonly message: string
  readonly severity?: 'error' | 'warning' | 'info'
}

/**
 * One surface, in the same shape for every adapter.
 * `useGenUi()` and `genUiSurfaces()` return an array of these.
 */
export interface GenUISurface<TDocument = unknown, TExtra = undefined> {
  readonly id: string
  /**
   * Every adapter follows these rules:
   * - `'streaming'`: the surface is still arriving. `document` can be partial
   *   or undefined.
   * - `'ready'`: the surface is complete. `document` is defined.
   * - `'error'`: something failed. `issues` says why. `document` can still
   *   hold the last good state.
   * - `'cancelled'`: the producer stopped the surface.
   */
  readonly status: GenUISurfaceStatus
  /** The surface in the adapter's UI language. Always defined when `status` is `'ready'`. */
  readonly document?: TDocument
  readonly issues: ReadonlyArray<GenUISurfaceIssue>
  /** Adapter-specific detail. */
  readonly extra: TExtra
}

/** Client-side surface extraction hooks for a Generative UI adapter. */
export interface GenUIClientAdapter<TDocument = unknown, TExtra = undefined> {
  /**
   * Fold `UIMessage` parts (e.g., activity parts) into surfaces.
   * Must return one {@link GenUISurface} per surface. Set `extra: undefined`
   * when the adapter has no extra detail.
   */
  readonly extractSurfaces: (
    messages: ReadonlyArray<GenUIMessageLike>,
  ) => Array<GenUISurface<TDocument, TExtra>>
  /**
   * Activity types this adapter needs on the server, for example to edit a
   * surface from an earlier turn. Activity messages normally stay in the
   * browser. Pass the adapter to `useChat({ genUi: [adapter] })` and the chat
   * client also sends the activity messages of these types.
   */
  readonly sendActivityTypes?: ReadonlyArray<string>
}

/**
 * Format-agnostic Generative UI adapter contract.
 * Implemented by protocol packages such as `@tanstack/ai-a2ui`,
 * `@tanstack/ai-standard-ui`, or custom user adapters.
 */
export interface GenUIAdapter<TDocument = unknown, TExtra = undefined> {
  /** Adapter identifier (e.g., `'a2ui'`, `'standard-ui'`). */
  readonly name: string
  /** Cache key for client memoization (defaults to `name`). */
  readonly key?: string
  /** Server middleware hooks consumed by `genUI()`. */
  readonly server?: GenUIServerAdapter
  /** Client surface extraction hooks consumed by `genUiSurfaces()` / `useGenUi()`. */
  readonly client?: GenUIClientAdapter<TDocument, TExtra>
}

/** Extract the {@link GenUISurface} type produced by a {@link GenUIAdapter}. */
export type InferGenUISurface<TAdapter> =
  TAdapter extends GenUIAdapter<infer TDocument, infer TExtra>
    ? GenUISurface<TDocument, TExtra>
    : unknown

/** Options for {@link genUI}. */
export interface GenUIOptions {
  /** The Generative UI adapter to wire into `chat()`. */
  readonly adapter: GenUIAdapter<any, any>
  /** Override the adapter's default render tool name. */
  readonly toolName?: string
}

/**
 * Type-safe helper for authoring a custom {@link GenUIAdapter}.
 * `client.extractSurfaces` must return {@link GenUISurface} objects, so
 * `useGenUi()` gives the same shape for every adapter.
 *
 * ```ts
 * const metrics = defineGenUIAdapter({
 *   name: 'metrics',
 *   client: {
 *     extractSurfaces: (messages) =>
 *       messages.map((_, i) => ({
 *         id: `metric-${i}`,
 *         status: 'ready',
 *         document: { value: i },
 *         issues: [],
 *         extra: undefined,
 *       })),
 *   },
 * })
 * ```
 */
export function defineGenUIAdapter<TDocument = unknown, TExtra = undefined>(
  adapter: GenUIAdapter<TDocument, TExtra>,
): GenUIAdapter<TDocument, TExtra> {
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

  // The session is created in `onConfig`, the first hook of a request. Later
  // hooks only read it, so a chunk that arrives after cleanup cannot create a
  // session that is never disposed.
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

  // One render tool per request. Its `execute` closes over the request, so it
  // does not depend on `onBeforeToolCall`, which an earlier middleware can
  // short-circuit.
  const renderToolFor = (requestId: string): Tool | undefined =>
    server.tool
      ? {
          name: effectiveToolName,
          description: server.tool.description,
          ...(server.tool.inputSchema !== undefined
            ? { inputSchema: server.tool.inputSchema }
            : {}),
          execute: async (args: unknown, context?: ToolExecutionContext) => {
            const session = sessions.get(requestId)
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
    await session.dispose?.()
  }

  return {
    name: `gen-ui:${adapter.name}`,
    onConfig(ctx, config) {
      ensureSession(ctx)
      const renderTool = renderToolFor(ctx.requestId)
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
      const session = sessions.get(ctx.requestId)
      if (!session?.onChunk) return
      return session.onChunk(chunk)
    },
    onFinish: cleanup,
    onAbort: cleanup,
    onError: cleanup,
  }
}
