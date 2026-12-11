import type { ChatMiddlewareContext, ToolCallHookContext } from './types'

/**
 * Internal symbol used by observability middleware (such as `otelMiddleware`)
 * to bind read-only execution scopes around model streaming and server tool
 * execution without expanding the public `ChatMiddleware` surface.
 */
export const BIND_EXECUTION_SCOPE = Symbol.for('tanstack.ai.bindExecutionScope')

export interface ExecutionScopeBinders {
  model?: <T>(ctx: ChatMiddlewareContext, fn: () => T) => T
  tool?: <T>(
    ctx: ChatMiddlewareContext,
    hookCtx: ToolCallHookContext,
    fn: () => T,
  ) => T
}

export type WithExecutionScope<T> = T & {
  [BIND_EXECUTION_SCOPE]?: ExecutionScopeBinders
}

let detachedScopeBinder: (<T>(fn: () => T) => T) | undefined

/**
 * Register a runner (e.g. `otelContext.with(ROOT_CONTEXT, fn)`) used to isolate
 * background/detached subagent launches from any closing parent tool span.
 * Keeps core `@tanstack/ai` free of a hard runtime import of `@opentelemetry/api`.
 */
export function registerDetachedScopeBinder(
  binder: <T>(fn: () => T) => T,
): void {
  detachedScopeBinder = binder
}

/** Run `fn` inside the registered detached root scope when one is active. */
export function runInDetachedScope<T>(fn: () => T): T {
  return detachedScopeBinder ? detachedScopeBinder(fn) : fn()
}

/**
 * Wrap an `AsyncIterable` factory so opening the iterator, calling `next()`,
 * and calling `return()` execute inside `scope`, while yielding chunks outside
 * `scope` to downstream consumers.
 */
export async function* withExecutionScope<T>(
  scope: (<R>(fn: () => R) => R) | undefined,
  open: () => AsyncIterable<T>,
): AsyncGenerator<T> {
  if (!scope) {
    yield* open()
    return
  }
  const iterator = scope(() => open()[Symbol.asyncIterator]())
  try {
    while (true) {
      const step = await scope(() => iterator.next())
      if (step.done) return
      yield step.value
    }
  } finally {
    const ret = iterator.return
    if (ret) await scope(() => ret.call(iterator))
  }
}
