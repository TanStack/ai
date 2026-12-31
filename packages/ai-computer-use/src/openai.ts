import { createOpenaiChat, openaiText } from '@tanstack/ai-openai'
import { modelControlPlan } from './model-plan'
import type { OpenAITextConfig } from '@tanstack/ai-openai'
import type { ControlPlan } from './control-plan'
import type { ControlPermissions } from './model-plan'

export interface OpenAIControlPlanOptions
  extends
    ControlPermissions,
    Pick<ControlPlan, 'threadId' | 'signal' | 'maxActions'> {
  task: string
  /** Defaults to OPENAI_API_KEY. */
  apiKey?: string
  fetch?: OpenAITextConfig['fetch']
}

/** Start with Luna. Give Terra one fresh observation if the task is still unresolved. */
export function openaiControlPlan({
  apiKey,
  fetch,
  ...options
}: OpenAIControlPlanOptions): ControlPlan {
  const config = {
    fetch,
    maxRetries: 0,
    defaultModelOptions: { store: false, max_output_tokens: 768 },
  }
  const create = (model: 'gpt-6-luna' | 'gpt-6.1-terra') =>
    apiKey === undefined
      ? openaiText(model, config)
      : createOpenaiChat(model, apiKey, config)
  return modelControlPlan({
    ...options,
    adapter: create('gpt-6-luna'),
    reasoning: 'off',
    fallbackAdapter: create('gpt-6.1-terra'),
    fallbackReasoning: 'low',
  })
}
