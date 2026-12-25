import { ChatStreamSummarizeAdapter } from '@tanstack/ai/adapters'
import { getOllamaHostFromEnv } from '../utils'
import { OllamaTextAdapter } from './text'
import type { InferTextProviderOptions } from '@tanstack/ai/adapters'
import type { OllamaTextConfig } from './text'
import type { OLLAMA_TEXT_MODELS as OllamaSummarizeModels } from '../model-meta'

export type OllamaSummarizeModel =
  | (typeof OllamaSummarizeModels)[number]
  | (string & {})

export interface OllamaSummarizeAdapterOptions<TModel extends string = string> {
  host?: string
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: OllamaTextConfig<TModel>['defaultModelOptions']
}

/**
 * Creates an Ollama summarize adapter with explicit host and model.
 *
 * @example
 * ```typescript
 * const adapter = createOllamaSummarize('mistral', 'http://localhost:11434');
 * ```
 */
export function createOllamaSummarize<TModel extends OllamaSummarizeModel>(
  model: TModel,
  host?: string,
  options?: OllamaSummarizeAdapterOptions<TModel>,
): ChatStreamSummarizeAdapter<
  TModel,
  InferTextProviderOptions<OllamaTextAdapter<TModel>>
> {
  return new ChatStreamSummarizeAdapter(
    new OllamaTextAdapter(
      {
        host: host ?? options?.host,
        defaultModelOptions: options?.defaultModelOptions,
      },
      model,
    ),
    model,
    'ollama',
  )
}

/**
 * Creates an Ollama summarize adapter with the `host` option, else the host
 * from the `OLLAMA_HOST` env var (falling back to the Ollama default).
 *
 * @example
 * ```typescript
 * const adapter = ollamaSummarize('mistral');
 * await summarize({ adapter, text: 'Long article text...' });
 * ```
 */
export function ollamaSummarize<TModel extends OllamaSummarizeModel>(
  model: TModel,
  options?: OllamaSummarizeAdapterOptions<TModel>,
): ChatStreamSummarizeAdapter<
  TModel,
  InferTextProviderOptions<OllamaTextAdapter<TModel>>
> {
  return createOllamaSummarize(
    model,
    options?.host ?? getOllamaHostFromEnv(),
    options,
  )
}
