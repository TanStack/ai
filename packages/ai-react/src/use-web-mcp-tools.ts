import { useEffect, useRef, useState } from 'react'
import { registerWebMCPTools, subscribeWebMCPTools } from '@tanstack/ai-client'
import type {
  AnyClientTool,
  InferredClientContext,
  RegisterWebMCPToolsOptions,
  SubscribeWebMCPToolsOptions,
  WebMCPToolOptions,
} from '@tanstack/ai-client'

/** Options for the React {@link useRegisterWebMCPTools} lifecycle hook. */
export type UseRegisterWebMCPToolsOptions<
  TTools extends ReadonlyArray<AnyClientTool>,
  TContext = InferredClientContext<TTools>,
> = Omit<RegisterWebMCPToolsOptions<TTools, TContext>, 'signal'> & {
  /** Receives an asynchronous registration failure. */
  onError?: (error: unknown) => void
}

type UseRegisterWebMCPToolsArguments<
  TTools extends ReadonlyArray<AnyClientTool>,
  TContext,
> =
  RegisterWebMCPToolsOptions<TTools, TContext> extends { context: unknown }
    ? [options: UseRegisterWebMCPToolsOptions<TTools, TContext>]
    : [options?: UseRegisterWebMCPToolsOptions<TTools, TContext>]

/**
 * Registers client tools with WebMCP for the lifetime of a React component.
 *
 * The hook replaces the registration when `tools` or `options` changes.
 * Unsupported browsers and server rendering do not register tools.
 *
 * @param tools - The executable client tools to expose through WebMCP.
 * @param options - Runtime context, per-tool options, and an error callback.
 *
 * @example
 * ```tsx
 * useRegisterWebMCPTools([searchProducts], {
 *   toolOptions: { searchProducts: { title: 'Search products' } },
 * })
 * ```
 */
function sameToolsList(
  prev: ReadonlyArray<AnyClientTool>,
  next: ReadonlyArray<AnyClientTool>,
): boolean {
  if (prev === next) return true
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return false
  }
  return true
}

function sameToolOptions(
  prev: Record<string, WebMCPToolOptions | undefined> | undefined,
  next: Record<string, WebMCPToolOptions | undefined> | undefined,
): boolean {
  if (prev === next) return true
  if (!prev || !next) return false
  for (const key in prev) {
    if (prev[key] !== next[key]) {
      const a = prev[key]
      const b = next[key]
      if (!a || !b) return false
      if (
        a.title !== b.title ||
        a.annotations?.readOnlyHint !== b.annotations?.readOnlyHint ||
        a.annotations?.untrustedContentHint !==
          b.annotations?.untrustedContentHint
      ) {
        return false
      }
    }
  }
  for (const key in next) {
    if (!(key in prev) && next[key] !== undefined) return false
  }
  return true
}

export function useRegisterWebMCPTools<
  const TTools extends ReadonlyArray<AnyClientTool>,
  TContext = InferredClientContext<TTools>,
>(
  tools: TTools,
  ...[options]: UseRegisterWebMCPToolsArguments<TTools, TContext>
) {
  const onErrorRef = useRef(options?.onError)
  onErrorRef.current = options?.onError

  const stableToolsRef = useRef(tools)
  if (!sameToolsList(stableToolsRef.current, tools)) {
    stableToolsRef.current = tools
  }
  const stableTools = stableToolsRef.current

  const stableToolOptionsRef = useRef(options?.toolOptions)
  if (
    !sameToolOptions(
      stableToolOptionsRef.current as
        | Record<string, WebMCPToolOptions | undefined>
        | undefined,
      options?.toolOptions as
        | Record<string, WebMCPToolOptions | undefined>
        | undefined,
    )
  ) {
    stableToolOptionsRef.current = options?.toolOptions
  }
  const stableToolOptions = stableToolOptionsRef.current
  const context = options?.context

  useEffect(() => {
    const controller = new AbortController()
    const registrationOptions = {
      ...(context !== undefined ? { context } : {}),
      ...(stableToolOptions !== undefined
        ? { toolOptions: stableToolOptions }
        : {}),
    }

    registerWebMCPTools(stableTools, {
      ...(registrationOptions as Omit<
        RegisterWebMCPToolsOptions<TTools, TContext>,
        'signal'
      >),
      signal: controller.signal,
    }).catch((error) => {
      if (!controller.signal.aborted) onErrorRef.current?.(error)
    })

    return () => controller.abort()
  }, [stableTools, context, stableToolOptions])
}

/** Options for {@link usePageWebMCPTools}. */
export type UsePageWebMCPToolsOptions = Omit<
  SubscribeWebMCPToolsOptions,
  'signal'
>

/**
 * Returns the WebMCP tools on the page as client tools for `useChat`.
 *
 * The list starts empty and updates when the page registers or removes a
 * tool. The hook reads the latest `filter` and `onError` on each update.
 * Unsupported browsers and server rendering return an empty array.
 *
 * @param options - A filter that skips tools, and an error callback.
 *
 * @example
 * ```tsx
 * const pageTools = usePageWebMCPTools({
 *   filter: (tool) => tool.origin === location.origin,
 * })
 * const chat = useChat({ threadId: 'support-1', connection, tools: pageTools })
 * ```
 */
export function usePageWebMCPTools(
  options?: UsePageWebMCPToolsOptions,
): Array<AnyClientTool> {
  const [tools, setTools] = useState<Array<AnyClientTool>>([])
  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    const controller = new AbortController()
    subscribeWebMCPTools(setTools, {
      signal: controller.signal,
      filter: (tool) => optionsRef.current?.filter?.(tool) ?? true,
      onError: (error) => optionsRef.current?.onError?.(error),
    })
    return () => controller.abort()
  }, [])

  return tools
}
