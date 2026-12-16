import { chat } from '@tanstack/ai'
import { createOpenaiChat, openaiText } from '@tanstack/ai-openai'
import { streamControlPlan } from './control-plan'
import type { OpenAITextConfig } from '@tanstack/ai-openai'
import type { ComputerControl, ControlPlan } from './control-plan'

export interface OpenAIControlPlanOptions extends Omit<
  ControlPlan,
  'plan' | 'fallback'
> {
  task: string
  /** Permit only these controls. Field values stay local. */
  include: (control: ComputerControl) => boolean
  verifyStep: NonNullable<ControlPlan['verifyStep']>
  /** Defaults to OPENAI_API_KEY. */
  apiKey?: string
  fetch?: OpenAITextConfig['fetch']
}

/** Start with Luna. Give Terra one fresh observation if the task is still unresolved. */
export function openaiControlPlan({
  task,
  include,
  allow,
  verifyStep,
  apiKey,
  fetch,
  ...options
}: OpenAIControlPlanOptions): ControlPlan {
  if (
    typeof include !== 'function' ||
    typeof verifyStep !== 'function' ||
    typeof allow !== 'function'
  )
    throw new TypeError(
      'openaiControlPlan requires include, allow and verifyStep functions.',
    )

  function planner(
    model: 'gpt-6-luna' | 'gpt-6.1-terra',
  ): NonNullable<ControlPlan['fallback']> {
    return (controls, completed, signal) => {
      const visible = controls
        .filter(include)
        .map(({ value, ...control }) => control)
      if (!visible.length) return []
      const history = completed.map((step) => ({
        ...step,
        name: visible.find((c) => c.id === step.id)?.name,
      }))
      const goal = history.length
        ? task +
          '\nOnly finish the remaining steps. Already performed (do not repeat): ' +
          JSON.stringify(history)
        : task
      return streamControlPlan(goal, async function* (prompt) {
        signal?.throwIfAborted()
        const config = { fetch, maxRetries: 0 }
        const adapter =
          apiKey === undefined
            ? openaiText(model, config)
            : createOpenaiChat(model, apiKey, config)
        const abortController = new AbortController()
        const abort = () => abortController.abort(signal?.reason)
        signal?.addEventListener('abort', abort, { once: true })
        try {
          yield* chat({
            adapter,
            abortController,
            threadId: options.threadId ?? 'control-plan',
            reasoning: model === 'gpt-6-luna' ? 'off' : 'low',
            modelOptions: { store: false, max_output_tokens: 768 },
            messages: [{ role: 'user', content: prompt }],
          })
        } finally {
          signal?.removeEventListener('abort', abort)
          abortController.abort()
        }
      })(visible, signal)
    }
  }

  const first = planner('gpt-6-luna')
  return {
    ...options,
    plan: (controls, signal) => first(controls, [], signal),
    fallback: planner('gpt-6.1-terra'),
    allow: (step, target, controls) =>
      include(target) && allow(step, target, controls),
    verifyStep,
  }
}
