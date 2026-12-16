import { openaiText } from '@tanstack/ai-openai'
import type { ControlPlanner } from '@tanstack/ai-computer-use'

// This is the only provider-specific part of the example. Local runs skip it.
export function getPlanner(): ControlPlanner | undefined {
  if (!process.env.OPENAI_API_KEY) return
  const config = { maxRetries: 0, defaultModelOptions: { store: false } }
  return {
    adapter: openaiText('gpt-6-luna', config),
    reasoning: 'off',
    fallbackAdapter: openaiText('gpt-6.3-astra', config),
    fallbackReasoning: 'low',
  }
}
