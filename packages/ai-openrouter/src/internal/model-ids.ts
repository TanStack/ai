import { OPENROUTER_CHAT_MODELS } from '../model-meta'

/**
 * The ids a call routes to: `model` with any `modelOptions.variant` suffix,
 * then each `modelOptions.models` fallback.
 */
export function openRouterRoutedModels(
  model: string,
  modelOptions: unknown,
): Array<string> {
  const record = (modelOptions ?? {}) as { variant?: unknown; models?: unknown }
  const primary =
    typeof record.variant === 'string' && record.variant
      ? `${model}:${record.variant}`
      : model
  const fallbacks = Array.isArray(record.models)
    ? record.models.filter((id): id is string => typeof id === 'string')
    : []
  return [primary, ...fallbacks]
}

/**
 * The catalog lists some `:variant` ids (for example `:free`) as their own
 * models. Such an id uses its own row only. Any other `:variant` id uses the
 * row of the id without its `:variant`.
 */
export function openRouterModelIn(
  set: ReadonlySet<string>,
  id: string,
): boolean {
  if (set.has(id)) return true
  const variantIndex = id.indexOf(':')
  if (variantIndex === -1) return false
  const catalog: ReadonlyArray<string> = OPENROUTER_CHAT_MODELS
  return !catalog.includes(id) && set.has(id.slice(0, variantIndex))
}
