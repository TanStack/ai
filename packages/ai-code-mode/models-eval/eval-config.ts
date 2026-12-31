export type EvalProvider =
  | 'ollama'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'grok'
  | 'groq'

export interface EvalModel {
  /** Human-readable label */
  name: string
  /** Provider-qualified model id: `provider:model` (e.g. `openai:gpt-4o`) */
  model: string
}

export type ModelCategory = 'local' | 'cloud'

/** Split a `provider:model` string. First `:` is the delimiter. */
export function parseModelId(model: string): {
  provider: EvalProvider
  modelId: string
} {
  const idx = model.indexOf(':')
  if (idx === -1) {
    throw new Error(
      `Invalid model format "${model}". Expected "provider:model" (e.g. "openai:gpt-4o").`,
    )
  }
  return {
    provider: model.slice(0, idx) as EvalProvider,
    modelId: model.slice(idx + 1),
  }
}

export function isCloudModel(model: string): boolean {
  const { provider, modelId } = parseModelId(model)
  if (provider !== 'ollama') return true
  return modelId.includes(':cloud')
}

export function getModelCategory(model: string): ModelCategory {
  return isCloudModel(model) ? 'cloud' : 'local'
}

/**
 * Default models to benchmark (see pull-models.sh for Ollama pulls).
 * Cloud baselines require respective API keys.
 *
 * Excluded from default runs (still runnable with `--models <id>` if installed):
 * - ollama:granite4:3b — emits invalid `typescriptCode` (esbuild parse errors), then hallucinates answers.
 * - ollama:ministral-3 — calls tools but generated TS often mishandles API (e.g. `.rows`), repeated failures.
 * - ollama:mistral:7b — answers with markdown "code" only; does not invoke `execute_typescript` reliably.
 * - ollama:qwen3:8b, ollama:rnj-1:8b, ollama:qwen3.5:9b, ollama:qwen2.5-coder:14b, ollama:qwen3:14b,
 *   ollama:qwen3-coder, ollama:devstral-small-2
 *   — hallucinate results or fail to use external_queryTable correctly.
 */
export const EVAL_MODELS: Array<EvalModel> = [
  // --- Ollama (working) ---
  { name: 'GPT-OSS 20B', model: 'ollama:gpt-oss:20b' },
  { name: 'Nemotron Cascade 2', model: 'ollama:nemotron-cascade-2' },
  { name: 'Gemma 4 31B', model: 'ollama:gemma4:31b' },
  { name: 'Inkling 2 Mini', model: 'ollama:inkling-2-mini' },
  { name: 'Muse Glimmer 1.5', model: 'ollama:muse-glimmer-1.5' },
  { name: 'Qwen 3.8 27B', model: 'ollama:qwen3.8' },
  { name: 'Qwen 4 35B-A3B', model: 'ollama:qwen4:35b-a3b' },
  { name: 'GLM-4.7 Flash', model: 'ollama:glm-4.7-flash' },
  { name: 'Gemma 4 26B', model: 'ollama:gemma4:26b' },
  { name: 'Nemotron 3 Nano 30B', model: 'ollama:nemotron-3-nano:30b' },
  { name: 'Flint 1.1', model: 'ollama:flint-1.1' },
  { name: 'Granite 4.2', model: 'ollama:granite4.2' },

  // --- Cloud baselines ---
  { name: 'Claude Haiku 4.5', model: 'anthropic:claude-haiku-4-5' },
  { name: 'GPT-4o Mini', model: 'openai:gpt-4o-mini' },

  // --- Gemini ---
  { name: 'Gemini 2.5 Flash', model: 'gemini:gemini-2.5-flash' },

  // --- Grok (xAI) ---
  { name: 'Grok Build 0.1', model: 'grok:grok-build-0.1' },

  // --- Groq ---
  { name: 'GPT-OSS 120B (Groq)', model: 'groq:openai/gpt-oss-120b' },
  { name: 'Qwen3.8 27B (Groq)', model: 'groq:qwen/qwen3.8-27b' },
]
