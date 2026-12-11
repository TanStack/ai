import type { ChatMiddlewareContext, ToolCallHookContext } from './types'

/**
 * Internal symbol used by observability middleware (such as `otelMiddleware`)
 * to bind read-only execution scopes around model streaming and server tool
 * execution without expanding the public `ChatMiddleware` surface.
 */
export const BIND_EXECUTION_SCOPE = Symbol.for('tanstack.ai.bindExecutionScope')

/**
 * Internal context symbol attached on subagent `ToolExecutionContext` when an
 * observability middleware needs detached/background child launches isolated
 * from the closing parent `execute_tool` span.
 */
export const RUN_DETACHED_SCOPE = Symbol.for('tanstack.ai.runDetachedScope')

export interface ExecutionScopeBinders {
  model?: <T>(ctx: ChatMiddlewareContext, fn: () => T) => T
  tool?: <T>(
    ctx: ChatMiddlewareContext,
    hookCtx: ToolCallHookContext,
    fn: () => T,
  ) => T
  detached?: <T>(ctx: ChatMiddlewareContext, fn: () => T) => T
}

export type WithExecutionScope<T> = T & {
  [BIND_EXECUTION_SCOPE]?: ExecutionScopeBinders
}

/**
 * Wrap an `AsyncIterable` factory so opening the iterator, calling `next()`,
 * and closing on early exit (`return()`) execute inside `scope`, while yielding
 * chunks outside `scope` to downstream consumers.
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
  let completed = false
  try {
    while (true) {
      let step: IteratorResult<T>
      try {
        step = await scope(() => iterator.next())
      } catch (error) {
        completed = true
        throw error
      }
      if (step.done) {
        completed = true
        return step.value
      }
      yield step.value
    }
  } finally {
    if (!completed) {
      const ret = iterator.return
      if (ret) await scope(() => ret.call(iterator))
    }
  }
}
