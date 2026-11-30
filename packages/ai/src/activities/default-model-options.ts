/** The `defaultModelOptions` field of every adapter factory config. */
export interface DefaultModelOptionsConfig<TProviderOptions> {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: TProviderOptions | undefined
}

/**
 * Puts the adapter's `defaultModelOptions` under the call's `modelOptions`.
 *
 * The merge is one level deep. A key that the call sets replaces the default
 * key in full. A call key set to `undefined` keeps the default, so a route
 * can forward an optional request field. When the adapter has no defaults,
 * this returns `options` as is (the same object).
 *
 * Each activity calls this once, so the middleware, devtools events or logs,
 * and the adapter all read the same merged value.
 */
export function withDefaultModelOptions<
  T extends {
    adapter: { defaultModelOptions?: object | undefined }
    modelOptions?: object | undefined
  },
>(options: T): T {
  const defaults = options.adapter.defaultModelOptions
  if (defaults === undefined) return options
  const callOptions = Object.entries(options.modelOptions ?? {}).filter(
    ([, value]) => value !== undefined,
  )
  return {
    ...options,
    modelOptions: { ...defaults, ...Object.fromEntries(callOptions) },
  }
}
