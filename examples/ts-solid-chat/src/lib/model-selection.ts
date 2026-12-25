export type Provider =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'grok'
  | 'groq'
  | 'openrouter'
  | 'zai'

export interface ModelOption {
  provider: Provider
  model: string
  label: string
}

export const MODEL_OPTIONS: Array<ModelOption> = [
  { provider: 'openai', model: 'gpt-4o', label: 'OpenAI - GPT-4o' },
  { provider: 'openai', model: 'gpt-4o-mini', label: 'OpenAI - GPT-4o Mini' },
  { provider: 'openai', model: 'gpt-5', label: 'OpenAI - GPT-5' },

  {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    label: 'Anthropic - Claude Sonnet 4.6',
  },
  {
    provider: 'anthropic',
    model: 'claude-opus-4-8',
    label: 'Anthropic - Claude Opus 4.8',
  },
  {
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    label: 'Anthropic - Claude Haiku 4.5',
  },

  {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    label: 'Gemini - 2.5 Flash',
  },
  {
    provider: 'gemini',
    model: 'gemini-2.5-pro',
    label: 'Gemini - 2.5 Pro',
  },

  {
    provider: 'ollama',
    model: 'mistral:7b',
    label: 'Ollama - Mistral 7B',
  },
  {
    provider: 'ollama',
    model: 'mistral',
    label: 'Ollama - Mistral',
  },
  {
    provider: 'ollama',
    model: 'gpt-oss:20b',
    label: 'Ollama - GPT-OSS 20B',
  },
  {
    provider: 'ollama',
    model: 'granite4:3b',
    label: 'Ollama - Granite4 3B',
  },
  {
    provider: 'ollama',
    model: 'smollm',
    label: 'Ollama - SmolLM',
  },

  { provider: 'zai', model: 'glm-5.3', label: 'Z.AI - GLM-5.3' },
  { provider: 'zai', model: 'glm-5.3-flash', label: 'Z.AI - GLM-5.3 Flash' },
  { provider: 'zai', model: 'glm-5.2', label: 'Z.AI - GLM-5.2' },
  { provider: 'zai', model: 'glm-5.1', label: 'Z.AI - GLM-5.1' },
  { provider: 'zai', model: 'glm-5-turbo', label: 'Z.AI - GLM-5 Turbo' },
  { provider: 'zai', model: 'glm-5', label: 'Z.AI - GLM-5' },
  { provider: 'zai', model: 'glm-5v-turbo', label: 'Z.AI - GLM-5V Turbo' },
  { provider: 'zai', model: 'glm-4.7', label: 'Z.AI - GLM-4.7' },
  { provider: 'zai', model: 'glm-4.6v', label: 'Z.AI - GLM-4.6V' },
  { provider: 'zai', model: 'glm-4.6', label: 'Z.AI - GLM-4.6' },

  {
    provider: 'openrouter',
    model: 'openai/gpt-5.1',
    label: 'OpenRouter - GPT-5.1',
  },
  {
    provider: 'openrouter',
    model: 'openai/gpt-4o-mini',
    label: 'OpenRouter - GPT-4o Mini',
  },

  {
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    label: 'Groq - GPT-OSS 120B',
  },
  {
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    label: 'Groq - GPT-OSS 20B',
  },
  {
    provider: 'groq',
    model: 'qwen/qwen3.8-27b',
    label: 'Groq - Qwen3.8 27B',
  },

  {
    provider: 'grok',
    model: 'grok-4.7',
    label: 'Grok - Grok 4.7',
  },
  {
    provider: 'grok',
    model: 'grok-4.1-fast-non-reasoning',
    label: 'Grok - Grok 4.1 Fast',
  },
  {
    provider: 'grok',
    model: 'grok-4.3',
    label: 'Grok - Grok 4.3',
  },
  {
    provider: 'grok',
    model: 'grok-build-0.1',
    label: 'Grok - Grok Build 0.1',
  },
]

export const DEFAULT_MODEL_OPTION = MODEL_OPTIONS[0]

const STORAGE_KEY = 'tanstack-ai-model-preference'

export function getStoredModelPreference(): ModelOption | null {
  if (typeof window === 'undefined') return null

  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (!stored) return null

    const parsed = JSON.parse(stored) as { provider: Provider; model: string }
    const option = MODEL_OPTIONS.find(
      (opt) => opt.provider === parsed.provider && opt.model === parsed.model,
    )

    return option || null
  } catch {
    return null
  }
}

export function setStoredModelPreference(option: ModelOption): void {
  if (typeof window === 'undefined') return

  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ provider: option.provider, model: option.model }),
    )
  } catch {
    return
  }
}

export function getDefaultModelOption(): ModelOption {
  const stored = getStoredModelPreference()
  return stored || MODEL_OPTIONS[0]
}
