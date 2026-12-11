import type { OpenRouterBaseOptions } from '../../packages/ai-openrouter/src/text/text-provider-options'

/** OpenRouter `supported_parameters` names that differ from the SDK's keys. */
export const OPENROUTER_PARAM_NAMES: Record<string, string> = {
  max_tokens: 'maxCompletionTokens',
  frequency_penalty: 'frequencyPenalty',
  presence_penalty: 'presencePenalty',
  repetition_penalty: 'repetitionPenalty',
  logit_bias: 'logitBias',
  top_logprobs: 'topLogprobs',
  top_k: 'topK',
  top_p: 'topP',
  top_a: 'topA',
  min_p: 'minP',
  response_format: 'responseFormat',
  tool_choice: 'toolChoice',
  include_reasoning: 'includeReasoning',
  max_completion_tokens: 'maxCompletionTokens',
  web_search_options: 'webSearchOptions',
  parallel_tool_calls: 'parallelToolCalls',
}

const BASE_OPTION_KEYS: ReadonlySet<string> = new Set([
  'stop',
  'maxCompletionTokens',
  'temperature',
  'topP',
  'frequencyPenalty',
  'presencePenalty',
  'logitBias',
  'logprobs',
  'topLogprobs',
  'seed',
  'responseFormat',
  'toolChoice',
  'parallelToolCalls',
] satisfies Array<keyof OpenRouterBaseOptions>)

/**
 * The `OpenRouterBaseOptions` keys that a model's `supported_parameters` map
 * to. A parameter with no such key is dropped: `Pick<OpenRouterBaseOptions, K>`
 * does not compile for an unknown `K`, and OpenRouter adds parameters often.
 */
export function openRouterBaseOptionKeys(
  supportedParameters: Array<string> = [],
): Array<string> {
  return supportedParameters
    .map((param) => OPENROUTER_PARAM_NAMES[param] ?? param)
    .filter((key) => BASE_OPTION_KEYS.has(key))
}
