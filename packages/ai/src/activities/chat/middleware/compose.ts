import {
  aiEventClient,
  hasAIDevtoolsListeners,
} from '@tanstack/ai-event-client'
import { BIND_EXECUTION_SCOPE } from './execution-scope'
import type { ExecutionScopeBinders } from './execution-scope'
import type { AgentLoopState, RunErrorEvent, StreamChunk } from '../../../types'
import type { InternalLogger } from '../../../logger/internal-logger'
import type {
  AbortInfo,
  AfterToolCallDecision,
  AfterToolCallInfo,
  BeforeToolCallDecision,
  ChatMiddleware,
  ChatMiddlewareConfig,
  ChatMiddlewareContext,
  ErrorInfo,
  FinishInfo,
  GuardToolCallDecision,
  InterruptBoundaryPhase,
  InterruptResolutionCollection,
  InterruptToolResume,
  IterationInfo,
  ModelCallRequest,
  SandboxFileHookEvent,
  StructuredOutputMiddlewareConfig,
  ToolCallHookContext,
  ToolPhaseCompleteInfo,
  SubagentUsageInfo,
  UsageInfo,
} from './types'
import type {
  GenericInterruptRequest,
  InterruptDefinition,
} from '../../../interrupt-definition'

/** One middleware's terminal-hook throw, captured instead of propagated. */
interface HookFailure {
  middleware: string
  error: unknown
}

/**
 * Merge one onConfig result into the config. A new `wrapFetch` chains inside
 * the current one. The same function (a spread config) does not wrap twice.
 */
function mergeConfig<
  T extends ChatMiddlewareConfig | StructuredOutputMiddlewareConfig,
>(current: T, result: Partial<T>): T {
  const outer = current.wrapFetch
  const inner = result.wrapFetch
  // `undefined` or the same function keeps the wrappers before it.
  const wrapFetch =
    outer && inner && inner !== outer
      ? (next: typeof fetch) => outer(inner(next))
      : (inner ?? outer)
  return {
    ...current,
    ...result,
    ...('messages' in result && !('providerMessages' in result)
      ? { providerMessages: result.messages }
      : {}),
    ...(wrapFetch ? { wrapFetch } : {}),
  }
}

/** Check if a middleware should be skipped for instrumentation events. */
function shouldSkipInstrumentation(mw: ChatMiddleware<any, any>): boolean {
  return mw.name === 'devtools' || mw.name === 'strip-to-spec'
}

/** Build the base context for middleware instrumentation events. */
function instrumentCtx(ctx: ChatMiddlewareContext<any>) {
  return {
    requestId: ctx.requestId,
    streamId: ctx.streamId,
    clientId: ctx.threadId,
    timestamp: Date.now(),
  }
}

// Shared empty array for MiddlewareRunner hook buckets with zero entries.
const EMPTY_MIDDLEWARES: ReadonlyArray<ChatMiddleware<any, any>> = []

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    typeof value === 'object' &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

/**
 * Internal middleware runner that manages composed execution of middleware hooks.
 * Created once per chat() invocation.
 */
export class MiddlewareRunner<
  TContext = unknown,
  TInterruptDefinitions extends InterruptDefinition<any, any, any, any> =
    InterruptDefinition<any, any, any, any>,
> {
  private readonly middlewares: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly logger: InternalLogger
  private readonly setupMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly providesMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onConfigMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onStructuredOutputConfigMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onStartMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onChunkMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly sandboxMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onBeforeToolCallMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onGuardToolCallMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onAfterToolCallMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onUsageMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onFinishMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onAbortMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onErrorMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onIterationMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onShouldContinueMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onModelErrorMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onToolPhaseCompleteMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onInterruptBoundaryMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onInterruptResolutionMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >
  private readonly onBeforeModelCallMws: ReadonlyArray<
    ChatMiddleware<TContext, TInterruptDefinitions>
  >

  readonly hasSetup: boolean
  readonly hasOnConfig: boolean
  readonly hasOnStructuredOutputConfig: boolean
  readonly hasOnStart: boolean
  readonly hasOnChunk: boolean
  readonly hasOnIteration: boolean
  readonly hasOnInterruptBoundary: boolean
  readonly hasOnBeforeModelCall: boolean
  readonly hasOnModelError: boolean
  readonly hasOnShouldContinue: boolean
  readonly hasOnToolPhaseComplete: boolean
  readonly hasOnFinish: boolean
  readonly hasOnAbort: boolean
  readonly hasOnError: boolean
  readonly hasOnUsage: boolean
  readonly hasSandbox: boolean

  constructor(
    middlewares: ReadonlyArray<ChatMiddleware<TContext, TInterruptDefinitions>>,
    logger: InternalLogger,
  ) {
    this.middlewares = middlewares
    this.logger = logger

    if (middlewares.length === 0) {
      this.setupMws = EMPTY_MIDDLEWARES
      this.providesMws = EMPTY_MIDDLEWARES
      this.onConfigMws = EMPTY_MIDDLEWARES
      this.onStructuredOutputConfigMws = EMPTY_MIDDLEWARES
      this.onStartMws = EMPTY_MIDDLEWARES
      this.onChunkMws = EMPTY_MIDDLEWARES
      this.sandboxMws = EMPTY_MIDDLEWARES
      this.onBeforeToolCallMws = EMPTY_MIDDLEWARES
      this.onGuardToolCallMws = EMPTY_MIDDLEWARES
      this.onAfterToolCallMws = EMPTY_MIDDLEWARES
      this.onUsageMws = EMPTY_MIDDLEWARES
      this.onFinishMws = EMPTY_MIDDLEWARES
      this.onAbortMws = EMPTY_MIDDLEWARES
      this.onErrorMws = EMPTY_MIDDLEWARES
      this.onIterationMws = EMPTY_MIDDLEWARES
      this.onShouldContinueMws = EMPTY_MIDDLEWARES
      this.onModelErrorMws = EMPTY_MIDDLEWARES
      this.onToolPhaseCompleteMws = EMPTY_MIDDLEWARES
      this.onInterruptBoundaryMws = EMPTY_MIDDLEWARES
      this.onInterruptResolutionMws = EMPTY_MIDDLEWARES
      this.onBeforeModelCallMws = EMPTY_MIDDLEWARES

      this.hasSetup = false
      this.hasOnConfig = false
      this.hasOnStructuredOutputConfig = false
      this.hasOnStart = false
      this.hasOnChunk = false
      this.hasOnIteration = false
      this.hasOnInterruptBoundary = false
      this.hasOnBeforeModelCall = false
      this.hasOnModelError = false
      this.hasOnShouldContinue = false
      this.hasOnToolPhaseComplete = false
      this.hasOnFinish = false
      this.hasOnAbort = false
      this.hasOnError = false
      this.hasOnUsage = false
      this.hasSandbox = false
      return
    }

    let setupMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let providesMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onConfigMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onStructuredOutputConfigMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onStartMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onChunkMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let sandboxMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onBeforeToolCallMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onGuardToolCallMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onAfterToolCallMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onUsageMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onFinishMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onAbortMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onErrorMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onIterationMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onShouldContinueMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onModelErrorMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onToolPhaseCompleteMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onInterruptBoundaryMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onInterruptResolutionMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null
    let onBeforeModelCallMws: Array<
      ChatMiddleware<TContext, TInterruptDefinitions>
    > | null = null

    for (const mw of middlewares) {
      if (mw.setup) (setupMws ??= []).push(mw)
      if (mw.provides && mw.provides.length > 0) (providesMws ??= []).push(mw)
      if (mw.onConfig) (onConfigMws ??= []).push(mw)
      if (mw.onStructuredOutputConfig)
        (onStructuredOutputConfigMws ??= []).push(mw)
      if (mw.onStart) (onStartMws ??= []).push(mw)
      if (mw.onChunk) (onChunkMws ??= []).push(mw)
      if (mw.sandbox) (sandboxMws ??= []).push(mw)
      if (mw.onBeforeToolCall) (onBeforeToolCallMws ??= []).push(mw)
      if (mw.onGuardToolCall) (onGuardToolCallMws ??= []).push(mw)
      if (mw.onAfterToolCall) (onAfterToolCallMws ??= []).push(mw)
      if (mw.onUsage) (onUsageMws ??= []).push(mw)
      if (mw.onFinish) (onFinishMws ??= []).push(mw)
      if (mw.onAbort) (onAbortMws ??= []).push(mw)
      if (mw.onError) (onErrorMws ??= []).push(mw)
      if (mw.onIteration) (onIterationMws ??= []).push(mw)
      if (mw.onShouldContinue) (onShouldContinueMws ??= []).push(mw)
      if (mw.onModelError) (onModelErrorMws ??= []).push(mw)
      if (mw.onToolPhaseComplete) (onToolPhaseCompleteMws ??= []).push(mw)
      if (mw.onInterruptBoundary) (onInterruptBoundaryMws ??= []).push(mw)
      if (mw.onInterruptResolution) (onInterruptResolutionMws ??= []).push(mw)
      if (mw.onBeforeModelCall) (onBeforeModelCallMws ??= []).push(mw)
    }

    this.setupMws = setupMws ?? EMPTY_MIDDLEWARES
    this.providesMws = providesMws ?? EMPTY_MIDDLEWARES
    this.onConfigMws = onConfigMws ?? EMPTY_MIDDLEWARES
    this.onStructuredOutputConfigMws =
      onStructuredOutputConfigMws ?? EMPTY_MIDDLEWARES
    this.onStartMws = onStartMws ?? EMPTY_MIDDLEWARES
    this.onChunkMws = onChunkMws ?? EMPTY_MIDDLEWARES
    this.sandboxMws = sandboxMws ?? EMPTY_MIDDLEWARES
    this.onBeforeToolCallMws = onBeforeToolCallMws ?? EMPTY_MIDDLEWARES
    this.onGuardToolCallMws = onGuardToolCallMws ?? EMPTY_MIDDLEWARES
    this.onAfterToolCallMws = onAfterToolCallMws ?? EMPTY_MIDDLEWARES
    this.onUsageMws = onUsageMws ?? EMPTY_MIDDLEWARES
    this.onFinishMws = onFinishMws ?? EMPTY_MIDDLEWARES
    this.onAbortMws = onAbortMws ?? EMPTY_MIDDLEWARES
    this.onErrorMws = onErrorMws ?? EMPTY_MIDDLEWARES
    this.onIterationMws = onIterationMws ?? EMPTY_MIDDLEWARES
    this.onShouldContinueMws = onShouldContinueMws ?? EMPTY_MIDDLEWARES
    this.onModelErrorMws = onModelErrorMws ?? EMPTY_MIDDLEWARES
    this.onToolPhaseCompleteMws = onToolPhaseCompleteMws ?? EMPTY_MIDDLEWARES
    this.onInterruptBoundaryMws = onInterruptBoundaryMws ?? EMPTY_MIDDLEWARES
    this.onInterruptResolutionMws =
      onInterruptResolutionMws ?? EMPTY_MIDDLEWARES
    this.onBeforeModelCallMws = onBeforeModelCallMws ?? EMPTY_MIDDLEWARES

    this.hasSetup = this.setupMws.length > 0 || this.providesMws.length > 0
    this.hasOnConfig = this.onConfigMws.length > 0
    this.hasOnStructuredOutputConfig =
      this.onStructuredOutputConfigMws.length > 0
    this.hasOnStart = this.onStartMws.length > 0
    this.hasOnChunk = this.onChunkMws.length > 0
    this.hasOnIteration = this.onIterationMws.length > 0
    this.hasOnInterruptBoundary = this.onInterruptBoundaryMws.length > 0
    this.hasOnBeforeModelCall = this.onBeforeModelCallMws.length > 0
    this.hasOnModelError = this.onModelErrorMws.length > 0
    this.hasOnShouldContinue = this.onShouldContinueMws.length > 0
    this.hasOnToolPhaseComplete = this.onToolPhaseCompleteMws.length > 0
    this.hasOnFinish = this.onFinishMws.length > 0
    this.hasOnAbort = this.onAbortMws.length > 0
    this.hasOnError = this.onErrorMws.length > 0
    this.hasOnUsage = this.onUsageMws.length > 0
    this.hasSandbox = this.sandboxMws.length > 0
  }

  get hasMiddleware(): boolean {
    return this.middlewares.length > 0
  }

  get hasModelErrorHook(): boolean {
    return this.hasOnModelError
  }

  private emitHookExecuted(
    mw: ChatMiddleware<TContext, TInterruptDefinitions>,
    ctx: ChatMiddlewareContext<TContext>,
    hookName: string,
    start: number,
    hasTransform: boolean,
  ): void {
    aiEventClient.emit('middleware:hook:executed', {
      ...instrumentCtx(ctx),
      middlewareName: mw.name || 'unnamed',
      hookName,
      iteration: ctx.iteration,
      duration: Date.now() - start,
      hasTransform,
    })
  }

  private logMiddlewareHook(
    mw: ChatMiddleware<TContext, TInterruptDefinitions>,
    hookName: string,
    extra?: Record<string, unknown>,
  ): void {
    if (!this.logger.isEnabled('middleware')) return
    this.logger.middleware(
      `hook=${hookName} middleware=${mw.name ?? 'unnamed'}`,
      { middleware: mw.name ?? 'unnamed', hook: hookName, ...extra },
    )
  }

  async runOnInterruptBoundary(
    ctx: ChatMiddlewareContext<TContext> & { phase: InterruptBoundaryPhase },
  ): Promise<ReadonlyArray<GenericInterruptRequest<TInterruptDefinitions>>> {
    if (this.onInterruptBoundaryMws.length === 0) return []
    const requests: Array<GenericInterruptRequest<TInterruptDefinitions>> = []
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onInterruptBoundaryMws) {
      if (mw.onInterruptBoundary) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const result = await mw.onInterruptBoundary(ctx)
        if (result?.interrupts) requests.push(...result.interrupts)
        if (!skip) {
          this.logMiddlewareHook(mw, 'onInterruptBoundary')
          if (devtoolsActive) {
            this.emitHookExecuted(
              mw,
              ctx,
              'onInterruptBoundary',
              start,
              result?.interrupts !== undefined,
            )
          }
        }
      }
    }
    return requests
  }

  async runOnInterruptResolution(
    ctx: ChatMiddlewareContext<TContext>,
    resolutions: InterruptResolutionCollection<TInterruptDefinitions>,
  ): Promise<{ toolResume?: InterruptToolResume }> {
    if (this.onInterruptResolutionMws.length === 0) return {}
    let toolResume: InterruptToolResume | undefined
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onInterruptResolutionMws) {
      if (mw.onInterruptResolution) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const next = await mw.onInterruptResolution(ctx, resolutions)
        if (next?.toolResume !== undefined) {
          const priority: Record<InterruptToolResume, number> = {
            continue: 0,
            cancel: 1,
            stop: 2,
          }
          if (
            toolResume === undefined ||
            priority[next.toolResume] > priority[toolResume]
          ) {
            toolResume = next.toolResume
          }
        }
        if (!skip) {
          this.logMiddlewareHook(mw, 'onInterruptResolution')
          if (devtoolsActive) {
            this.emitHookExecuted(
              mw,
              ctx,
              'onInterruptResolution',
              start,
              next !== undefined,
            )
          }
        }
      }
    }
    return toolResume === undefined ? {} : { toolResume }
  }

  /**
   * Pipe config through all middleware onConfig hooks in order.
   * Each middleware receives the merged config from previous middleware.
   * Partial returns are shallow-merged with the current config.
   */
  async runOnConfig(
    ctx: ChatMiddlewareContext<TContext>,
    config: ChatMiddlewareConfig,
  ): Promise<ChatMiddlewareConfig> {
    if (this.onConfigMws.length === 0) return config
    let current = config
    const devtoolsActive = hasAIDevtoolsListeners()
    const configLogEnabled = this.logger.isEnabled('config')
    for (const mw of this.onConfigMws) {
      if (mw.onConfig) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const result = await mw.onConfig(ctx, current)
        const hasTransform = result !== undefined && result !== null
        if (hasTransform) {
          current = mergeConfig(current, result)
          if (!skip && configLogEnabled) {
            this.logger.config(
              `middleware=${mw.name ?? 'unnamed'} keys=${Object.keys(result).join(',')}`,
              {
                middleware: mw.name ?? 'unnamed',
                changes: result,
              },
            )
          }
        }
        if (!skip && devtoolsActive) {
          const base = instrumentCtx(ctx)
          aiEventClient.emit('middleware:hook:executed', {
            ...base,
            middlewareName: mw.name || 'unnamed',
            hookName: 'onConfig',
            iteration: ctx.iteration,
            duration: Date.now() - start,
            hasTransform,
          })
          if (hasTransform) {
            aiEventClient.emit('middleware:config:transformed', {
              ...base,
              middlewareName: mw.name || 'unnamed',
              iteration: ctx.iteration,
              changes: result,
            })
          }
        }
      }
    }
    return current
  }

  /**
   * Pipe config through all middleware onStructuredOutputConfig hooks in order.
   * Each middleware receives the merged config from previous middleware.
   * Partial returns are shallow-merged with the current config.
   *
   * Called once at the structured-output boundary, before runOnConfig at the
   * same boundary (which receives a ChatMiddlewareConfig view, no outputSchema).
   */
  async runOnStructuredOutputConfig(
    ctx: ChatMiddlewareContext<TContext>,
    config: StructuredOutputMiddlewareConfig,
  ): Promise<StructuredOutputMiddlewareConfig> {
    if (this.onStructuredOutputConfigMws.length === 0) return config
    let current = config
    const devtoolsActive = hasAIDevtoolsListeners()
    const configLogEnabled = this.logger.isEnabled('config')
    for (const mw of this.onStructuredOutputConfigMws) {
      if (mw.onStructuredOutputConfig) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const result = await mw.onStructuredOutputConfig(ctx, current)
        const hasTransform = result !== undefined && result !== null
        if (hasTransform) {
          current = mergeConfig(current, result)
          if (!skip && configLogEnabled) {
            this.logger.config(
              `middleware=${mw.name ?? 'unnamed'} keys=${Object.keys(result).join(',')}`,
              {
                middleware: mw.name ?? 'unnamed',
                changes: result,
              },
            )
          }
        }
        if (!skip && devtoolsActive) {
          const base = instrumentCtx(ctx)
          aiEventClient.emit('middleware:hook:executed', {
            ...base,
            middlewareName: mw.name || 'unnamed',
            hookName: 'onStructuredOutputConfig',
            iteration: ctx.iteration,
            duration: Date.now() - start,
            hasTransform,
          })
          if (hasTransform) {
            aiEventClient.emit('middleware:config:transformed', {
              ...base,
              middlewareName: mw.name || 'unnamed',
              iteration: ctx.iteration,
              // `result` is `Partial<StructuredOutputMiddlewareConfig>` —
              // Object.fromEntries(Object.entries(result)) yields the
              // structural `Record<string, unknown>` the event emitter wants
              // without an `as` cast.
              changes: Object.fromEntries(Object.entries(result)),
            })
          }
        }
      }
    }
    return current
  }

  /**
   * Run all `setup` hooks in array order, then assert every declared `provides`
   * capability was actually provided. Wires the last-wins duplicate-provide
   * warning into the registry. Runs before init `onConfig`.
   *
   * Takes the full `ChatMiddlewareContext` — the same stable context the engine
   * threads through every other hook — because it both forwards `ctx` to each
   * `setup` hook and emits instrumentation events from it.
   */
  async runSetup(ctx: ChatMiddlewareContext<TContext>): Promise<void> {
    if (!this.hasSetup) return
    ctx.capabilities.setOnDuplicate((name) => {
      this.logger.warn(
        `capability "${name}" was provided more than once; last provider wins`,
        { capability: name },
      )
    })

    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.setupMws) {
      if (mw.setup) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        await mw.setup(ctx)
        if (!skip) {
          this.logMiddlewareHook(mw, 'setup')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'setup', start, false)
          }
        }
      }
    }

    for (const mw of this.providesMws) {
      for (const handle of mw.provides ?? []) {
        if (!ctx.capabilities.has(handle)) {
          throw new Error(
            `Middleware "${mw.name ?? 'unnamed'}" declares it provides ` +
              `"${handle.capabilityName}" but never called provide() in setup().`,
          )
        }
      }
    }
  }

  /**
   * Call onStart on all middleware in order.
   */
  async runOnStart(ctx: ChatMiddlewareContext<TContext>): Promise<void> {
    if (this.onStartMws.length === 0) return
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onStartMws) {
      if (mw.onStart) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        await mw.onStart(ctx)
        if (!skip) {
          this.logMiddlewareHook(mw, 'onStart')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onStart', start, false)
          }
        }
      }
    }
  }

  /**
   * Pipe a single chunk through all middleware onChunk hooks in order.
   * Returns the resulting chunks (0..N) to yield to the consumer.
   *
   * - void: pass through unchanged
   * - chunk: replace with this chunk
   * - chunk[]: expand to multiple chunks
   * - null: drop the chunk entirely
   */
  async runOnChunk(
    ctx: ChatMiddlewareContext<TContext>,
    chunk: StreamChunk,
  ): Promise<Array<StreamChunk>> {
    if (this.onChunkMws.length === 0) return [chunk]
    let chunks: Array<StreamChunk> = [chunk]
    const logEnabled = this.logger.isEnabled('middleware')
    const devtoolsActive = hasAIDevtoolsListeners()

    for (const mw of this.onChunkMws) {
      if (!mw.onChunk) continue
      const skip = shouldSkipInstrumentation(mw)
      const shouldLog = !skip && logEnabled
      const shouldEmit = !skip && devtoolsActive

      let nextChunks: Array<StreamChunk> | null = null
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i]
        if (!c) continue
        // Cast: @ag-ui/core Zod passthrough types prevent direct `.type` access
        const chunkType = c.type
        if (shouldLog) {
          this.logger.middleware(
            `hook=onChunk middleware=${mw.name ?? 'unnamed'} in=${chunkType}`,
            { middleware: mw.name ?? 'unnamed', hook: 'onChunk', in: c },
          )
        }
        const rawResult = mw.onChunk(ctx, c)
        const result = isPromiseLike(rawResult) ? await rawResult : rawResult
        if (result === null) {
          nextChunks ??= chunks.slice(0, i)
          // Drop this chunk
          if (shouldLog) {
            this.logger.middleware(
              `hook=onChunk middleware=${mw.name ?? 'unnamed'} in=${chunkType} out=<dropped>`,
              {
                middleware: mw.name ?? 'unnamed',
                hook: 'onChunk',
                dropped: true,
              },
            )
          }
          if (shouldEmit) {
            aiEventClient.emit('middleware:chunk:transformed', {
              ...instrumentCtx(ctx),
              middlewareName: mw.name || 'unnamed',
              originalChunkType: chunkType,
              resultCount: 0,
              wasDropped: true,
            })
          }
          continue
        } else if (result === undefined) {
          // Pass through — no instrumentation for pass-throughs
          nextChunks?.push(c)
        } else if (Array.isArray(result)) {
          nextChunks ??= chunks.slice(0, i)
          // Expand
          nextChunks.push(...result)
          if (shouldLog) {
            this.logger.middleware(
              `hook=onChunk middleware=${mw.name ?? 'unnamed'} in=${chunkType} out=[${result.map((r: StreamChunk) => r.type).join(',')}]`,
              {
                middleware: mw.name ?? 'unnamed',
                hook: 'onChunk',
                in: c,
                out: result,
              },
            )
          }
          if (shouldEmit) {
            aiEventClient.emit('middleware:chunk:transformed', {
              ...instrumentCtx(ctx),
              middlewareName: mw.name || 'unnamed',
              originalChunkType: chunkType,
              resultCount: result.length,
              wasDropped: false,
            })
          }
        } else {
          nextChunks ??= chunks.slice(0, i)
          // Replace
          nextChunks.push(result)
          if (shouldLog) {
            this.logger.middleware(
              `hook=onChunk middleware=${mw.name ?? 'unnamed'} in=${chunkType} out=${result.type}`,
              {
                middleware: mw.name ?? 'unnamed',
                hook: 'onChunk',
                in: c,
                out: result,
              },
            )
          }
          if (shouldEmit) {
            aiEventClient.emit('middleware:chunk:transformed', {
              ...instrumentCtx(ctx),
              middlewareName: mw.name || 'unnamed',
              originalChunkType: chunkType,
              resultCount: 1,
              wasDropped: false,
            })
          }
        }
      }
      if (nextChunks !== null) {
        chunks = nextChunks
      }
    }

    return chunks
  }

  /**
   * Dispatch a sandbox file event to every middleware's `sandbox` hooks, in
   * array order: the catch-all `onFile` then the type-specific hook. Errors are
   * logged and swallowed so one bad hook can't break the run.
   */
  async runSandboxFile(
    ctx: ChatMiddlewareContext<TContext>,
    event: SandboxFileHookEvent,
  ): Promise<void> {
    if (this.sandboxMws.length === 0) return
    const typed = (
      {
        create: 'onFileCreate',
        change: 'onFileChange',
        delete: 'onFileDelete',
      } as const
    )[event.type]
    for (const mw of this.sandboxMws) {
      const hooks = mw.sandbox
      if (!hooks) continue
      for (const fn of [hooks.onFile, hooks[typed]]) {
        if (!fn) continue
        try {
          await fn(ctx, event)
        } catch (error) {
          this.logger.sandbox(
            `hook=${typed} middleware=${mw.name ?? 'unnamed'} threw`,
            { middleware: mw.name ?? 'unnamed', error },
          )
        }
      }
    }
  }

  /**
   * Run onBeforeToolCall through middleware in order.
   * Returns the first non-void decision, or undefined to continue normally.
   */
  async runOnBeforeToolCall(
    ctx: ChatMiddlewareContext<TContext>,
    hookCtx: ToolCallHookContext,
  ): Promise<BeforeToolCallDecision> {
    if (this.onBeforeToolCallMws.length === 0) return undefined
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onBeforeToolCallMws) {
      if (mw.onBeforeToolCall) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const decision = await mw.onBeforeToolCall(ctx, hookCtx)
        const hasTransform = decision !== undefined && decision !== null
        if (!skip) {
          this.logMiddlewareHook(mw, 'onBeforeToolCall')
          if (devtoolsActive) {
            this.emitHookExecuted(
              mw,
              ctx,
              'onBeforeToolCall',
              start,
              hasTransform,
            )
          }
        }
        if (hasTransform) {
          return decision
        }
      }
    }
    return undefined
  }

  /**
   * Run onGuardToolCall through middleware in order. Every guard runs until
   * one returns a decision, so an earlier `onBeforeToolCall` decision never
   * skips a guard. Returns that decision, or undefined to allow the call.
   */
  async runOnGuardToolCall(
    ctx: ChatMiddlewareContext<TContext>,
    hookCtx: ToolCallHookContext,
  ): Promise<GuardToolCallDecision> {
    if (this.onGuardToolCallMws.length === 0) return undefined
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onGuardToolCallMws) {
      if (mw.onGuardToolCall) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const decision = await mw.onGuardToolCall(ctx, hookCtx)
        const decided = decision !== undefined && decision !== null
        if (!skip) {
          this.logMiddlewareHook(mw, 'onGuardToolCall')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onGuardToolCall', start, decided)
          }
        }
        if (decided) {
          return decision
        }
      }
    }
    return undefined
  }

  /**
   * Run onAfterToolCall on all middleware in order.
   * A `replaceResult` decision changes `info.result` for the next middleware.
   * A `metadata` value on it changes `info.metadata`. Missing or `undefined`
   * keeps the current metadata.
   * Returns the final result and metadata, or undefined when no middleware
   * replaced the result.
   */
  async runOnAfterToolCall(
    ctx: ChatMiddlewareContext<TContext>,
    info: AfterToolCallInfo,
  ): Promise<AfterToolCallDecision> {
    if (this.onAfterToolCallMws.length === 0) return undefined
    let current = info
    let replacement: AfterToolCallDecision = undefined
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onAfterToolCallMws) {
      if (mw.onAfterToolCall) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const decision = await mw.onAfterToolCall(ctx, current)
        // Check the type: a hook written before this decision existed can
        // return any value, and that must not replace the result.
        const replaces = decision?.type === 'replaceResult'
        if (replaces) {
          current = {
            ...current,
            result: decision.result,
            metadata: decision.metadata ?? current.metadata,
          }
          replacement = {
            type: 'replaceResult',
            result: current.result,
            metadata: current.metadata,
          }
        }
        if (!skip) {
          this.logMiddlewareHook(mw, 'onAfterToolCall')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onAfterToolCall', start, replaces)
          }
        }
      }
    }
    return replacement
  }

  /**
   * Compose internal `[BIND_EXECUTION_SCOPE].model` binders across middlewares
   * in array order, returning a pure scope runner or `undefined` if none exist.
   */
  modelExecutionScope(
    ctx: ChatMiddlewareContext<TContext>,
  ): (<R>(fn: () => R) => R) | undefined {
    return this.composeScopeBinder(ctx, 'model')
  }

  /**
   * Compose internal `[BIND_EXECUTION_SCOPE].detached` binders across middlewares
   * in array order so detached/background child runs only drop parent span context
   * when an active observability middleware instruments this run.
   */
  detachedExecutionScope(
    ctx: ChatMiddlewareContext<TContext>,
  ): (<R>(fn: () => R) => R) | undefined {
    return this.composeScopeBinder(ctx, 'detached')
  }

  private composeScopeBinder(
    ctx: ChatMiddlewareContext<TContext>,
    key: 'model' | 'detached',
  ): (<R>(fn: () => R) => R) | undefined {
    const binders: Array<NonNullable<ExecutionScopeBinders[typeof key]>> = []
    for (const mw of this.middlewares) {
      const binder = (
        mw as Partial<
          Record<typeof BIND_EXECUTION_SCOPE, ExecutionScopeBinders>
        >
      )[BIND_EXECUTION_SCOPE]?.[key]
      if (binder) binders.push(binder)
    }
    if (binders.length === 0) return undefined
    const middlewareCtx = ctx as ChatMiddlewareContext
    return <R>(fn: () => R): R => {
      let runner = fn
      for (let i = binders.length - 1; i >= 0; i--) {
        const binder = binders[i]
        if (!binder) continue
        const next = runner
        runner = () => binder(middlewareCtx, next)
      }
      return runner()
    }
  }

  /**
   * Bind server tool execution inside internal `[BIND_EXECUTION_SCOPE].tool`
   * scopes in array order without intercepting arguments or return values.
   */
  runWithToolScope<T>(
    ctx: ChatMiddlewareContext<TContext>,
    hookCtx: ToolCallHookContext,
    fn: () => T,
  ): T {
    const middlewareCtx = ctx as ChatMiddlewareContext
    let runner = fn
    for (let i = this.middlewares.length - 1; i >= 0; i--) {
      const mw = this.middlewares[i]
      const binder = (
        mw as
          | Partial<Record<typeof BIND_EXECUTION_SCOPE, ExecutionScopeBinders>>
          | undefined
      )?.[BIND_EXECUTION_SCOPE]?.tool
      if (!binder) continue
      const next = runner
      runner = () => binder(middlewareCtx, hookCtx, next)
    }
    return runner()
  }

  /**
   * Run onSubagentUsage on all middleware in order.
   */
  async runOnSubagentUsage(
    ctx: ChatMiddlewareContext<TContext>,
    info: SubagentUsageInfo,
  ): Promise<void> {
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.middlewares) {
      if (!mw.onSubagentUsage) continue
      const skip = shouldSkipInstrumentation(mw)
      const start = !skip && devtoolsActive ? Date.now() : 0
      await mw.onSubagentUsage(ctx, info)
      if (skip) continue
      this.logger.middleware(
        `hook=onSubagentUsage middleware=${mw.name ?? 'unnamed'}`,
        { middleware: mw.name ?? 'unnamed', hook: 'onSubagentUsage' },
      )
      if (devtoolsActive) {
        aiEventClient.emit('middleware:hook:executed', {
          ...instrumentCtx(ctx),
          middlewareName: mw.name || 'unnamed',
          hookName: 'onSubagentUsage',
          iteration: ctx.iteration,
          duration: Date.now() - start,
          hasTransform: false,
        })
      }
    }
  }

  /**
   * Run onUsage on all middleware in order.
   */
  async runOnUsage(
    ctx: ChatMiddlewareContext<TContext>,
    usage: UsageInfo,
  ): Promise<void> {
    if (this.onUsageMws.length === 0) return
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onUsageMws) {
      if (mw.onUsage) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        await mw.onUsage(ctx, usage)
        if (!skip) {
          this.logMiddlewareHook(mw, 'onUsage')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onUsage', start, false)
          }
        }
      }
    }
  }

  /**
   * Await ONE terminal hook and RETURN its throw instead of letting it escape
   * the caller's loop, logging it on the `errors` channel first so the failure
   * is never invisible. `undefined` means the hook completed.
   *
   * Capturing (rather than swallowing at this level) is what lets isolation and
   * reporting coexist: every caller gives every middleware its turn, and then
   * each decides on its own whether the collected failures are worth telling the
   * caller about. See {@link runOnFinish} vs {@link runOnAbort} /
   * {@link runOnError}.
   */
  private async captureTerminalHook(
    mw: ChatMiddleware<TContext, TInterruptDefinitions>,
    hookName: 'onFinish' | 'onAbort' | 'onError',
    invoke: () => void | Promise<void>,
  ): Promise<HookFailure | undefined> {
    try {
      await invoke()
      return undefined
    } catch (error) {
      this.logger.errors(`middleware ${hookName} hook failed`, {
        middleware: mw.name ?? 'unnamed',
        hook: hookName,
        error,
      })
      return { middleware: mw.name ?? 'unnamed', error }
    }
  }

  /**
   * Run onFinish on all middleware in order.
   *
   * ISOLATED **and** REPORTED. `onFinish` is the only terminal fan-out on the
   * SUCCESS path, and it is where `withPersistence.onFinish` writes the
   * assistant turn through the store. So the two properties are needed together
   * and neither may be traded for the other:
   *
   * - ISOLATION: every middleware's hook runs even if an earlier one threw, so a
   *   transient store error cannot skip a later middleware's own bookkeeping.
   *   Each failure is captured by {@link captureTerminalHook}, not propagated
   *   mid-loop.
   * - REPORTING: after the loop, the failures are rethrown. `chat()`'s catch
   *   treats what we throw as a genuine error (it is not a
   *   `MiddlewareAbortError`, and `structuralInterruptFailure` does not match
   *   it) and rethrows it out of the generator.
   *
   * What that rethrow can and cannot achieve depends on the transport, because
   * this fan-out is awaited AFTER the adapter's `RUN_FINISHED` has already been
   * yielded (`chat()` yields terminal chunks while streaming, then awaits this
   * hook on its way out). The success terminal is therefore already gone; the
   * rethrow can only append to what the consumer saw, never retract it:
   *
   * - NON-DURABLE transport: the throw escapes the generator mid-response, and
   *   the SSE / HTTP-stream encoder turns it into a TRAILING `RUN_ERROR` on the
   *   wire carrying the store's own message and `code`. `ai-client` surfaces
   *   that as an error status, so the user is not told the turn was saved when
   *   it was not.
   * - DURABLE transport: the throw reaches the durability sink instead. The
   *   terminal was already persisted AND forwarded, so the sink deliberately
   *   does NOT append a second, contradictory terminal, and `terminalForwarded`
   *   (see `stream-to-response.ts`) suppresses the rethrow to the live consumer.
   *   The `RUN_FINISHED` stands and the failure is RECORDED SERVER-SIDE on the
   *   sink's `errors` channel. That is the intended outcome, not a gap: the save
   *   failed, not the run — the consumer did receive the complete stream, so
   *   telling it the run errored would be the lie. What the rethrow buys here is
   *   that the sink sees the failure at all; while this loop swallowed, the only
   *   trace anywhere was {@link captureTerminalHook}'s log line.
   *
   * Either way, swallowing is the one option ruled out: a failed
   * `messages.append` would otherwise leave a `completed` run record with the
   * assistant turn missing from storage and nothing beyond a middleware log
   * line, and the client would go on to send a history the server has no record
   * of.
   *
   * A single failure is rethrown AS-IS so the store's own error — its message,
   * `cause`, `code` and `instanceof` identity — is what reaches the caller and
   * the wire; wrapping the common case would bury it. Two or more become an
   * `AggregateError` (never a `MiddlewareAbortError`, so it cannot be mistaken
   * for an abort) rather than picking a winner and dropping the rest.
   */
  async runOnFinish(
    ctx: ChatMiddlewareContext<TContext>,
    info: FinishInfo,
  ): Promise<void> {
    if (this.onFinishMws.length === 0) return
    const failures: Array<HookFailure> = []
    let firstFailure: HookFailure | undefined

    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onFinishMws) {
      const hook = mw.onFinish
      if (hook) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const failure = await this.captureTerminalHook(mw, 'onFinish', () =>
          hook.call(mw, ctx, info),
        )
        if (failure !== undefined) {
          firstFailure ??= failure
          failures.push(failure)
          continue
        }
        if (!skip) {
          this.logMiddlewareHook(mw, 'onFinish')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onFinish', start, false)
          }
        }
      }
    }

    if (firstFailure !== undefined) {
      throw failures.length === 1
        ? firstFailure.error
        : new AggregateError(
            failures.map((f) => f.error),
            `${failures.length} middleware onFinish hooks failed: ` +
              failures.map((f) => f.middleware).join(', '),
          )
    }
  }

  /**
   * Run onAbort on all middleware in order.
   *
   * ISOLATED and DELIBERATELY SWALLOWED. `onAbort` is a pure teardown fan-out
   * released from `chat()`'s `finally`, on a path where the outcome is already
   * decided: the run stopped, and the caller is being told why. A throw here has
   * nothing better to report than the abort reason it would DISPLACE — the
   * `finally` would surface a flaky store's error in place of "client
   * disconnected" — so failures are logged on the `errors` channel and go no
   * further. That is not a silent failure; it is refusing to let teardown
   * rewrite an outcome it did not produce.
   *
   * Isolation matters independently: these hooks release PER-MIDDLEWARE
   * resources (`withSandbox.onAbort` detaches or destroys the sandbox and stamps
   * `detachedSince`; `withPersistence.onAbort` records the run status through the
   * store), so an unguarded loop turns one transient store error into a
   * permanently leaked sandbox for every middleware ordered after it.
   */
  async runOnAbort(
    ctx: ChatMiddlewareContext<TContext>,
    info: AbortInfo,
  ): Promise<void> {
    if (this.onAbortMws.length === 0) return
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onAbortMws) {
      const hook = mw.onAbort
      if (hook) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const failure = await this.captureTerminalHook(mw, 'onAbort', () =>
          hook.call(mw, ctx, info),
        )
        if (failure === undefined && !skip) {
          this.logMiddlewareHook(mw, 'onAbort')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onAbort', start, false)
          }
        }
      }
    }
  }

  /**
   * Run onError on all middleware in order.
   *
   * ISOLATED and DELIBERATELY SWALLOWED, for the same reason as
   * {@link runOnAbort} and NOT merely because it is teardown: the run has
   * already failed, `info.error` IS that failure, and `chat()` rethrows it to the
   * caller the moment this fan-out returns. A propagated hook throw could only
   * REPLACE the run's real error with a teardown artifact — strictly less
   * information for the caller, who is already learning the run failed. Reporting
   * would buy nothing and cost the diagnosis, so failures are logged on the
   * `errors` channel and stop there.
   *
   * Contrast {@link runOnFinish}, where nothing else is telling the caller
   * anything is wrong — which is why that one reports.
   */
  async runOnError(
    ctx: ChatMiddlewareContext<TContext>,
    info: ErrorInfo,
  ): Promise<void> {
    if (this.onErrorMws.length === 0) return
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onErrorMws) {
      const hook = mw.onError
      if (hook) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const failure = await this.captureTerminalHook(mw, 'onError', () =>
          hook.call(mw, ctx, info),
        )
        if (failure === undefined && !skip) {
          this.logMiddlewareHook(mw, 'onError')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onError', start, false)
          }
        }
      }
    }
  }

  /**
   * Run onIteration on all middleware in order.
   * Called at the start of each agent loop iteration.
   */
  async runOnIteration(
    ctx: ChatMiddlewareContext<TContext>,
    info: IterationInfo,
  ): Promise<void> {
    if (this.onIterationMws.length === 0) return
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onIterationMws) {
      if (mw.onIteration) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        await mw.onIteration(ctx, info)
        if (!skip) {
          this.logMiddlewareHook(mw, 'onIteration')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onIteration', start, false)
          }
        }
      }
    }
  }

  /**
   * Run onShouldContinue through middleware in order (AND semantics).
   * Any explicit `false` stops further iterations; `true` / void / undefined pass.
   * Called after `agentLoopStrategy` has already approved continuation.
   */
  async runOnShouldContinue(
    ctx: ChatMiddlewareContext<TContext>,
    state: AgentLoopState,
  ): Promise<boolean> {
    if (this.onShouldContinueMws.length === 0) return true
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onShouldContinueMws) {
      if (mw.onShouldContinue) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        const result = await mw.onShouldContinue(ctx, state)
        if (!skip) {
          this.logMiddlewareHook(mw, 'onShouldContinue', { result })
          if (devtoolsActive) {
            this.emitHookExecuted(
              mw,
              ctx,
              'onShouldContinue',
              start,
              result === false,
            )
          }
        }
        if (result === false) {
          return false
        }
      }
    }
    return true
  }

  /**
   * Run onModelError on all middleware in order. Each one can call
   * `ctx.retry()`, so every middleware sees the error.
   */
  async runOnModelError(
    ctx: ChatMiddlewareContext<TContext>,
    error: RunErrorEvent,
  ): Promise<void> {
    if (this.onModelErrorMws.length === 0) return
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onModelErrorMws) {
      if (mw.onModelError) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        await mw.onModelError(ctx, error)
        if (!skip) {
          this.logMiddlewareHook(mw, 'onModelError')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onModelError', start, false)
          }
        }
      }
    }
  }

  /**
   * Run onBeforeModelCall in order. The first middleware that returns a turn
   * answers the call, and later middleware is not called.
   */
  async runOnBeforeModelCall(
    ctx: ChatMiddlewareContext<TContext>,
    request: ModelCallRequest,
  ) {
    if (this.onBeforeModelCallMws.length === 0) return undefined
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onBeforeModelCallMws) {
      if (!mw.onBeforeModelCall) continue
      const skip = shouldSkipInstrumentation(mw)
      const start = !skip && devtoolsActive ? Date.now() : 0
      const turn = await mw.onBeforeModelCall(ctx, request)
      if (!skip) {
        this.logger.middleware(
          `hook=onBeforeModelCall middleware=${mw.name ?? 'unnamed'}`,
          { middleware: mw.name ?? 'unnamed', hook: 'onBeforeModelCall' },
        )
        if (devtoolsActive) {
          aiEventClient.emit('middleware:hook:executed', {
            ...instrumentCtx(ctx),
            middlewareName: mw.name || 'unnamed',
            hookName: 'onBeforeModelCall',
            iteration: ctx.iteration,
            duration: Date.now() - start,
            hasTransform: Boolean(turn),
          })
        }
      }
      if (turn) return { turn, middleware: mw.name || 'unnamed' }
    }
    return undefined
  }

  /**
   * Run onToolPhaseComplete on all middleware in order.
   * Called after all tool calls in an iteration have been processed.
   */
  async runOnToolPhaseComplete(
    ctx: ChatMiddlewareContext<TContext>,
    info: ToolPhaseCompleteInfo,
  ): Promise<void> {
    if (this.onToolPhaseCompleteMws.length === 0) return
    const devtoolsActive = hasAIDevtoolsListeners()
    for (const mw of this.onToolPhaseCompleteMws) {
      if (mw.onToolPhaseComplete) {
        const skip = shouldSkipInstrumentation(mw)
        const start = !skip && devtoolsActive ? Date.now() : 0
        await mw.onToolPhaseComplete(ctx, info)
        if (!skip) {
          this.logMiddlewareHook(mw, 'onToolPhaseComplete')
          if (devtoolsActive) {
            this.emitHookExecuted(mw, ctx, 'onToolPhaseComplete', start, false)
          }
        }
      }
    }
  }
}
