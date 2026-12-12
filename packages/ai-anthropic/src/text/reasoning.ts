import {
  reasoningBudget,
  resolveReasoning,
} from '@tanstack/ai/adapter-internals'
import type { ModelReasoning, ReasoningRequest } from '@tanstack/ai'

type AnthropicEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const EFFORTS: ReadonlyArray<string> = ['low', 'medium', 'high', 'xhigh', 'max']
const isEffort = (value: string): value is AnthropicEffort =>
  EFFORTS.includes(value)

/**
 * The Claude models with adaptive thinking: 4.6 and later (pi's list). An
 * older model with effort levels, such as Opus 4.5, still thinks with a
 * token budget.
 */
const ADAPTIVE_THINKING = /opus-4-[6-9]|sonnet-4-[6-9]|opus-5|sonnet-5|fable-5/

/**
 * Drop a signed thinking block when the history before it no longer matches.
 * Compaction rewrites that prefix. The beta is `thinking-binding-controls-2026-08-01`.
 */
export const ANTHROPIC_THINKING_BINDING_BETA =
  'thinking-binding-controls-2026-08-01'

const DROP_BLOCK = {
  prefix_mismatch_behavior: 'drop_block',
} as const

/** The Messages API thinking fields for one request. */
export interface AnthropicThinkingFields {
  thinking?:
    | {
        type: 'adaptive'
        display: 'summarized' | 'omitted'
        block_binding: typeof DROP_BLOCK
      }
    | {
        type: 'enabled'
        budget_tokens: number
        block_binding: typeof DROP_BLOCK
      }
    | { type: 'disabled' }
    | { type: 'between_tools' }
  output_config?: { effort: AnthropicEffort }
}

/**
 * The thinking fields for `chat({ reasoning })`:
 * - `off`: thinking disabled. A model that cannot stop thinking never gets
 *   here, because the clamp moves `off` to its lowest level.
 * - `off` on a model whose `off` is `between_tools` (`claude-sonnet-5-5`):
 *   that type alone. `between_tools` rejects `display`, `budget_tokens`, and
 *   `block_binding`. It takes no other thinking field and no effort, so the
 *   request runs at the API's default effort (`high`).
 * - a budget model without adaptive thinking, or a request with
 *   `budgetTokens`: `thinking.type: 'enabled'` with the budget (pi's table
 *   when the request sets none).
 * - otherwise adaptive thinking with the model's effort for the level.
 *   `summary` picks whether the thinking text streams back.
 */
export function anthropicThinking(
  model: string,
  request: ReasoningRequest | undefined,
  reasoning: ModelReasoning | undefined,
): AnthropicThinkingFields {
  const resolved = resolveReasoning(request, reasoning)
  if (!resolved || !reasoning) return {}
  if (resolved.value === 'between_tools') {
    // `between_tools` rejects `display`, `budget_tokens`, and `block_binding`.
    return { thinking: { type: 'between_tools' } }
  }
  if (resolved.level === 'off') return { thinking: { type: 'disabled' } }
  const budgetOnly =
    reasoning.budget &&
    (resolved.budgetTokens !== undefined || !ADAPTIVE_THINKING.test(model))
  if (budgetOnly)
    return {
      thinking: {
        type: 'enabled',
        budget_tokens: reasoningBudget({
          level: resolved.level,
          summary: resolved.summary,
          ...(resolved.budgetTokens !== undefined
            ? { budgetTokens: resolved.budgetTokens }
            : {}),
        }),
        block_binding: DROP_BLOCK,
      },
    }
  const thinking = {
    type: 'adaptive' as const,
    display: resolved.summary ? ('summarized' as const) : ('omitted' as const),
    block_binding: DROP_BLOCK,
  }
  const effort = resolved.value
  if (!isEffort(effort)) return { thinking }
  return { thinking, output_config: { effort } }
}
