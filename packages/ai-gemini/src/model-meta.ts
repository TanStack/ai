import type { Modality, ModelReasoning } from '@tanstack/ai'
import type { ModelReasoningCapability } from '@tanstack/ai/adapter-internals'
import type {
  GeminiCachedContentOptions,
  GeminiCommonConfigOptions,
  GeminiSafetyOptions,
  GeminiStructuredOutputOptions,
  GeminiToolConfigOptions,
} from './text/text-provider-options'
import type { GeminiEmbeddingProviderOptions } from './embedding/embedding-provider-options'

// Reasoning shapes: the levels a model has for `chat({ reasoning })`, and
// the provider value to send for each. Each model points at one of them.
const BUDGET_MINIMAL_TO_HIGH = {
  levels: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' },
  budget: true,
} as const
const BUDGET_OFF_HIGH = {
  levels: { off: 'off', high: 'high' },
  budget: true,
} as const
const EFFORT_LOW_TO_HIGH = {
  levels: { low: 'low', medium: 'medium', high: 'high' },
  budget: false,
} as const
const EFFORT_LOW_TO_XHIGH = {
  levels: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' },
  budget: false,
} as const
const EFFORT_MINIMAL_TO_HIGH = {
  levels: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' },
  budget: false,
} as const

interface ModelMeta<TProviderOptions = unknown> {
  name: string
  supports: {
    input: Array<'text' | 'image' | 'audio' | 'video' | 'document'>
    output: Array<'text' | 'image' | 'audio' | 'video'>
    capabilities?: Array<
      | 'agentic_video'
      | 'audio_generation'
      | 'batch_api'
      | 'caching'
      | 'function_calling'
      | 'live_api'
      | 'structured_output'
      | 'thinking'
    >
    tools?: Array<
      | 'code_execution'
      | 'file_search'
      | 'google_search'
      | 'google_search_retrieval'
      | 'google_maps'
      | 'url_context'
      | 'computer_use'
    >
  }
  max_input_tokens?: number
  max_output_tokens?: number
  knowledge_cutoff?: string
  pricing?: {
    input: {
      normal: number
      cached?: number
    }
    output: {
      normal: number
    }
  }
  /**
   * Type-level description of which provider options this model supports.
   */
  providerOptions?: TProviderOptions
  /** The model's data for `chat({ reasoning })`. None: it does not reason. */
  reasoning?: ModelReasoning
}

const GEMINI_3_1_PRO = {
  name: 'gemini-3.1-pro-preview',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video', 'document'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: ['code_execution', 'file_search', 'google_search', 'url_context'],
  },
  pricing: {
    input: {
      normal: 2.5,
    },
    output: {
      normal: 15,
    },
  },
  reasoning: EFFORT_LOW_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

// The custom tools endpoint of Gemini 3.1 Pro, at the same price.
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-pro
const GEMINI_3_1_PRO_CUSTOMTOOLS = {
  name: 'gemini-3.1-pro-preview-customtools',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video', 'document'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: ['code_execution', 'file_search', 'google_search', 'url_context'],
  },
  pricing: {
    input: {
      normal: 2.5,
    },
    output: {
      normal: 15,
    },
  },
  reasoning: EFFORT_LOW_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_3_FLASH = {
  name: 'gemini-3-flash-preview',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video', 'document'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: ['code_execution', 'file_search', 'google_search', 'url_context'],
  },
  pricing: {
    input: {
      normal: 0.5,
    },
    output: {
      normal: 3,
    },
  },
  reasoning: EFFORT_MINIMAL_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

/**
 * Gemini 3 Pro Image ("Nano Banana Pro") — GA. Accepts the ten standard
 * aspect ratios at 1K / 2K / 4K.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3-pro-image
 */
const GEMINI_3_PRO_IMAGE = {
  name: 'gemini-3-pro-image',
  max_input_tokens: 65_536,
  max_output_tokens: 32_768,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image'],
    output: ['text', 'image'],
    capabilities: ['batch_api', 'structured_output', 'thinking'],
    tools: ['google_search'],
  },
  pricing: {
    input: {
      normal: 2,
    },
    output: {
      normal: 0.134,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

/**
 * Gemini 3.1 Flash Image ("Nano Banana 2") — GA. The only native image model
 * that accepts the 512 (0.5K) resolution tier.
 *
 * @deprecated Google names `gemini-nano-banana-3` as the replacement. No
 * shutdown date is announced. Use {@link GEMINI_NANO_BANANA_3}.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-image
 */
const GEMINI_3_1_FLASH_IMAGE = {
  name: 'gemini-3.1-flash-image',
  max_input_tokens: 131_072,
  max_output_tokens: 32_768,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image'],
    output: ['text', 'image'],
    capabilities: ['batch_api', 'thinking'],
    tools: ['google_search'],
  },
  pricing: {
    input: {
      normal: 0.5,
    },
    output: {
      normal: 3,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Gemini 3.1 Flash Lite Image ("Nano Banana 2 Lite") — GA. 1K output only.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite-image
 */
const GEMINI_3_1_FLASH_LITE_IMAGE = {
  name: 'gemini-3.1-flash-lite-image',
  max_input_tokens: 65_536,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image'],
    output: ['text', 'image'],
    capabilities: ['batch_api', 'structured_output', 'thinking'],
    tools: ['google_search'],
  },
  pricing: {
    input: {
      normal: 0.25,
    },
    output: {
      normal: 1.5,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

/**
 * Nano Banana 2.1 — GA. 1K / 2K / 4K output, no 512 tier. The id does not
 * follow the `gemini-<version>-flash-image` pattern of the earlier models.
 * Token limits are the values `GET /v1beta/models` returns.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-2.1
 */
const GEMINI_NANO_BANANA_2_1 = {
  name: 'gemini-nano-banana-2.1',
  max_input_tokens: 65_536,
  max_output_tokens: 65_536,
  supports: {
    input: ['text', 'image'],
    output: ['text', 'image'],
    capabilities: ['batch_api', 'thinking'],
    tools: ['google_search'],
  },
  pricing: {
    input: {
      normal: 1.5,
    },
    output: {
      normal: 7.5,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Nano Banana 3 — GA. 1K / 2K / 4K / 8K output, no 512 tier. Adds
 * transparent backgrounds, mask edits, upscaling, layered SVG output, video
 * input, and Google Image Search grounding. Paid tier only. Pricing is per 1M
 * tokens: image output is $30 / 1M ($0.0336 per 1K image, $0.3402 per 8K).
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3
 */
const GEMINI_NANO_BANANA_3 = {
  name: 'gemini-nano-banana-3',
  max_input_tokens: 131_072,
  max_output_tokens: 65_536,
  supports: {
    input: ['text', 'image', 'video'],
    output: ['text', 'image'],
    capabilities: ['batch_api', 'thinking'],
    tools: ['google_search'],
  },
  pricing: {
    input: {
      normal: 1.5,
    },
    output: {
      normal: 7.5,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

const GEMINI_3_1_FLASH_LITE = {
  name: 'gemini-3.1-flash-lite',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video', 'document'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: ['code_execution', 'file_search', 'google_search', 'url_context'],
  },
  pricing: {
    input: {
      normal: 0.25,
    },
    output: {
      normal: 1.5,
    },
  },
  reasoning: EFFORT_MINIMAL_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_3_1_FLASH_LITE_PREVIEW = {
  name: 'gemini-3.1-flash-lite-preview',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video', 'document'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: ['code_execution', 'file_search', 'google_search', 'url_context'],
  },
  pricing: {
    input: {
      normal: 0.25,
    },
    output: {
      normal: 1.5,
    },
  },
  reasoning: EFFORT_MINIMAL_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_2_5_PRO = {
  name: 'gemini-2.5-pro',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video', 'document'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_maps',
      'google_search',
      'url_context',
    ],
  },
  pricing: {
    input: {
      normal: 2.5,
    },
    output: {
      normal: 15,
    },
  },
  reasoning: BUDGET_MINIMAL_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_2_5_PRO_TTS = {
  name: 'gemini-2.5-pro-preview-tts',
  max_input_tokens: 8_192,
  max_output_tokens: 16_384,
  knowledge_cutoff: '2025-05-01',
  supports: {
    input: ['text'],
    output: ['audio'],
    capabilities: ['audio_generation'],
  },
  pricing: {
    input: {
      normal: 2.5,
    },
    output: {
      normal: 15,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

const GEMINI_2_5_FLASH = {
  name: 'gemini-2.5-flash',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_maps',
      'google_search',
      'url_context',
    ],
  },
  pricing: {
    input: {
      normal: 1,
    },
    output: {
      normal: 2.5,
    },
  },
  reasoning: BUDGET_OFF_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

/**
const GEMINI_2_5_FLASH_LIVE = {
  name: 'gemini-2.5-flash-native-audio-preview-09-2025',
  max_input_tokens: 141_072,
  max_output_tokens: 8_192,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'audio', 'video'],
    output: ['text', 'audio'],
    capabilities: [
      'audio_generation',
      'file_search',
      'function_calling',
      'live_api',
      'search_grounding',
      'thinking',
    ],
  },
  pricing: {
    // todo find this info
    input: {
      normal: 0,
    },
    output: {
      normal: 0,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
  GeminiSafetyOptions &
  GeminiGenerationConfigOptions &
  GeminiCachedContentOptions
>
*/
const GEMINI_2_5_FLASH_TTS = {
  name: 'gemini-2.5-flash-preview-tts',
  max_input_tokens: 8_192,
  max_output_tokens: 16_384,
  knowledge_cutoff: '2025-05-01',
  supports: {
    input: ['text'],
    output: ['audio'],
    capabilities: ['audio_generation', 'batch_api'],
  },
  pricing: {
    input: {
      normal: 1,
    },
    output: {
      normal: 2.5,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Gemini 3.1 Flash TTS Preview - latest expressive TTS model with
 * 200+ audio tags, 70+ languages, and multi-speaker dialogue support.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-tts-preview
 */
const GEMINI_3_1_FLASH_TTS = {
  name: 'gemini-3.1-flash-tts-preview',
  max_input_tokens: 32_768,
  max_output_tokens: 16_384,
  knowledge_cutoff: '2025-05-01',
  supports: {
    input: ['text'],
    output: ['audio'],
    capabilities: ['audio_generation', 'batch_api'],
  },
  pricing: {
    input: {
      normal: 0.5,
    },
    output: {
      normal: 10,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Gemini 3.8 Flash TTS.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-tts
 */
const GEMINI_3_8_FLASH_TTS = {
  name: 'gemini-3.8-flash-tts',
  max_input_tokens: 8_192,
  max_output_tokens: 16_384,
  supports: {
    input: ['text'],
    output: ['audio'],
    capabilities: ['audio_generation', 'batch_api'],
  },
  pricing: {
    input: {
      normal: 0.5,
    },
    output: {
      normal: 9,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Gemini 3.8 Flash-Lite TTS.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-lite-tts
 */
const GEMINI_3_8_FLASH_LITE_TTS = {
  name: 'gemini-3.8-flash-lite-tts',
  max_input_tokens: 8_192,
  max_output_tokens: 16_384,
  supports: {
    input: ['text'],
    output: ['audio'],
    capabilities: ['audio_generation', 'batch_api'],
  },
  pricing: {
    input: {
      normal: 0.5,
    },
    output: {
      normal: 6,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Lyria 3 Pro Preview — Google's flagship music generation model.
 * Generates full-length songs with multiple verses, choruses, and bridges.
 * Outputs MP3 or WAV at 48 kHz stereo.
 * @see https://ai.google.dev/gemini-api/docs/models/lyria-3-pro-preview
 */
const LYRIA_3_PRO = {
  name: 'lyria-3-pro-preview',
  max_input_tokens: 131_072,
  supports: {
    input: ['text', 'image'],
    output: ['audio'],
    capabilities: ['audio_generation'],
  },
  pricing: {
    input: {
      normal: 0,
    },
    output: {
      normal: 0,
    },
  },
} as const satisfies ModelMeta

/**
 * Lyria 3 Clip Preview — 30-second music clips in MP3 format.
 * @see https://ai.google.dev/gemini-api/docs/music-generation
 */
const LYRIA_3_CLIP = {
  name: 'lyria-3-clip-preview',
  max_input_tokens: 131_072,
  supports: {
    input: ['text', 'image'],
    output: ['audio'],
    capabilities: ['audio_generation'],
  },
  pricing: {
    input: {
      normal: 0,
    },
    output: {
      normal: 0,
    },
  },
} as const satisfies ModelMeta

const GEMINI_2_5_FLASH_LITE = {
  name: 'gemini-2.5-flash-lite',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'audio', 'video', 'document'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: ['code_execution', 'google_maps', 'google_search', 'url_context'],
  },
  pricing: {
    input: {
      normal: 0.1,
    },
    output: {
      normal: 0.4,
    },
  },
  reasoning: BUDGET_OFF_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

/**
 * Veo video generation models. Pricing is per second of generated video
 * (audio+video rate where the model supports audio).
 */
const VEO_3_1_PREVIEW = {
  name: 'veo-3.1-generate-preview',
  max_input_tokens: 1024,
  max_output_tokens: 1,
  supports: {
    input: ['text', 'image'],
    output: ['video', 'audio'],
  },
  pricing: {
    input: {
      normal: 0,
    },
    output: {
      normal: 0.4,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

const VEO_3_1_FAST_PREVIEW = {
  name: 'veo-3.1-fast-generate-preview',
  max_input_tokens: 1024,
  max_output_tokens: 1,
  supports: {
    input: ['text', 'image'],
    output: ['video', 'audio'],
  },
  pricing: {
    input: {
      normal: 0,
    },
    output: {
      normal: 0.15,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

const VEO_3_1_LITE_PREVIEW = {
  name: 'veo-3.1-lite-generate-preview',
  max_input_tokens: 1024,
  max_output_tokens: 1,
  supports: {
    input: ['text', 'image'],
    output: ['video', 'audio'],
  },
  pricing: {
    input: {
      normal: 0,
    },
    output: {
      normal: 0.05,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Gemini Omni 1.1 Flash. Multimodal video generation with conversational
 * editing. Serves only the Interactions API (`generateContent` rejects
 * it), so it routes through the interactions-based path of the video
 * adapter, not Veo's `:predictLongRunning` flow. Pricing is per second of
 * generated video ($0.10/sec). 360p / 720p (default) / 1080p / 4k at
 * 24 FPS, 3–10 second clips (default 10s).
 *
 * @deprecated Google keeps this id until 2026-12-03, then routes it to
 * `gemini-omni-1.2-flash` and bills at 1.2 rates. Use
 * {@link GEMINI_OMNI_1_2_FLASH}.
 * @see https://ai.google.dev/gemini-api/docs/models/gemini-omni-flash
 */
const GEMINI_OMNI_1_1_FLASH = {
  name: 'gemini-omni-1.1-flash',
  max_input_tokens: 1_048_576,
  max_output_tokens: 1,
  supports: {
    input: ['text', 'image', 'video'],
    output: ['video', 'audio'],
  },
  pricing: {
    input: {
      normal: 0,
    },
    output: {
      normal: 0.1,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

/**
 * Gemini Omni 1.2 Flash. Same Interactions API path as Omni 1.1.
 * Pricing is per second of generated video ($0.07/sec at 720p, $12 per
 * 1M video output tokens). 3–15 second clips (default 10s).
 * `generation_config.video_config.task: 'extend'` appends 3–10 seconds
 * per turn, up to 30 seconds total.
 * @see https://ai.google.dev/gemini-api/docs/omni
 */
const GEMINI_OMNI_1_2_FLASH = {
  name: 'gemini-omni-1.2-flash',
  max_input_tokens: 1_048_576,
  max_output_tokens: 1,
  supports: {
    input: ['text', 'image', 'video'],
    output: ['video', 'audio'],
  },
  pricing: {
    input: {
      normal: 0,
    },
    output: {
      normal: 0.07,
    },
  },
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions
>

const GEMINI_3_8_FLASH = {
  name: 'gemini-3.8-flash',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2026-03-01',
  supports: {
    input: ['text', 'image', 'video', 'audio', 'document'],
    output: ['text'],
    capabilities: [
      'agentic_video',
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
      'computer_use',
    ],
  },
  pricing: {
    input: {
      normal: 0.75,
      cached: 0.075,
    },
    output: {
      normal: 3.75,
    },
  },
  reasoning: EFFORT_LOW_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_3_7_FLASH = {
  name: 'gemini-3.7-flash',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2026-03-01',
  supports: {
    input: ['text', 'image', 'video', 'audio', 'document'],
    output: ['text'],
    capabilities: [
      'agentic_video',
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
      'computer_use',
    ],
  },
  // Currently 50% off through the end of 2026.
  // https://ai.google.dev/gemini-api/docs/pricing#gemini-3.7-flash
  pricing: {
    input: {
      normal: 0.75,
      cached: 0.075,
    },
    output: {
      normal: 3.75,
    },
  },
  reasoning: EFFORT_LOW_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_3_6_FLASH = {
  name: 'gemini-3.6-flash',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2026-03-01',
  supports: {
    input: ['text', 'image', 'video', 'audio', 'document'],
    output: ['text'],
    capabilities: [
      'agentic_video',
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
      'computer_use',
    ],
  },
  pricing: {
    input: {
      normal: 1.5,
      cached: 0.15,
    },
    output: {
      normal: 7.5,
    },
  },
  reasoning: EFFORT_MINIMAL_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_3_5_FLASH = {
  name: 'gemini-3.5-flash',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  supports: {
    input: ['text', 'image', 'video', 'document', 'audio'],
    output: ['text'],
    capabilities: [
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
      'computer_use',
    ],
  },
  pricing: {
    input: {
      normal: 1.5,
      cached: 0.15,
    },
    output: {
      normal: 9,
    },
  },
  reasoning: EFFORT_MINIMAL_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

const GEMINI_3_5_FLASH_LITE = {
  name: 'gemini-3.5-flash-lite',
  max_input_tokens: 1_048_576,
  max_output_tokens: 65_536,
  knowledge_cutoff: '2025-01-01',
  supports: {
    input: ['text', 'image', 'video', 'audio', 'document'],
    output: ['text'],
    capabilities: [
      'agentic_video',
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
    ],
  },
  pricing: {
    input: {
      normal: 0.3,
      cached: 0.03,
    },
    output: {
      normal: 2.5,
    },
  },
  reasoning: EFFORT_MINIMAL_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-neon
const GEMINI_4_NEON = {
  name: 'gemini-4-neon',
  max_input_tokens: 1_048_576,
  max_output_tokens: 943_718,
  knowledge_cutoff: '2026-03-01',
  supports: {
    input: ['text', 'image', 'video', 'audio', 'document'],
    output: ['text'],
    capabilities: [
      'agentic_video',
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
      'computer_use',
    ],
  },
  pricing: {
    input: {
      normal: 3,
      cached: 0.15,
    },
    output: {
      normal: 15,
    },
  },
  reasoning: EFFORT_LOW_TO_XHIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-hydrogen
const GEMINI_4_HYDROGEN = {
  name: 'gemini-4-hydrogen',
  max_input_tokens: 1_048_576,
  max_output_tokens: 943_718,
  knowledge_cutoff: '2026-03-01',
  supports: {
    input: ['text', 'image', 'video', 'audio', 'document'],
    output: ['text'],
    capabilities: [
      'agentic_video',
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
      'computer_use',
    ],
  },
  pricing: {
    input: {
      normal: 1.5,
      cached: 0.075,
    },
    output: {
      normal: 7.5,
    },
  },
  reasoning: EFFORT_LOW_TO_XHIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-carbon
const GEMINI_4_CARBON = {
  name: 'gemini-4-carbon',
  max_input_tokens: 1_048_576,
  max_output_tokens: 943_718,
  knowledge_cutoff: '2026-03-01',
  supports: {
    input: ['text', 'image', 'video', 'audio', 'document'],
    output: ['text'],
    capabilities: [
      'agentic_video',
      'batch_api',
      'caching',
      'function_calling',
      'structured_output',
      'thinking',
    ],
    tools: [
      'code_execution',
      'file_search',
      'google_search',
      'google_maps',
      'url_context',
      'computer_use',
    ],
  },
  pricing: {
    input: {
      normal: 4,
      cached: 0.2,
    },
    output: {
      normal: 20,
    },
  },
  reasoning: EFFORT_LOW_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-argon
const GEMINI_4_ARGON = {
  name: 'gemini-4-argon',
  max_input_tokens: 1_048_576,
  max_output_tokens: 943_718,
  supports: {
    input: ['audio', 'document', 'image', 'text', 'video'],
    output: ['text'],
    capabilities: ['function_calling', 'structured_output', 'thinking'],
    tools: ['code_execution', 'file_search', 'google_search', 'url_context'],
  },
  pricing: {
    input: {
      normal: 4,
      cached: 0.2,
    },
    output: {
      normal: 20,
    },
  },
  reasoning: EFFORT_LOW_TO_HIGH,
} as const satisfies ModelMeta<
  GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
>

export const GEMINI_MODELS = [
  GEMINI_4_NEON.name,
  GEMINI_4_HYDROGEN.name,
  GEMINI_4_CARBON.name,
  GEMINI_4_ARGON.name,
  GEMINI_3_8_FLASH.name,
  GEMINI_3_7_FLASH.name,
  GEMINI_3_6_FLASH.name,
  GEMINI_3_5_FLASH.name,
  GEMINI_3_5_FLASH_LITE.name,
  GEMINI_3_1_PRO.name,
  GEMINI_3_1_PRO_CUSTOMTOOLS.name,
  GEMINI_3_FLASH.name,
  GEMINI_3_1_FLASH_LITE.name,
  GEMINI_3_1_FLASH_LITE_PREVIEW.name,
  GEMINI_2_5_PRO.name,
  GEMINI_2_5_FLASH.name,
  GEMINI_2_5_FLASH_LITE.name,
] as const

/**
 * Gemini models that support combining `tools` + `responseSchema` in a
 * single streaming `generateContent` call (per issue #605). Per the
 * provider matrix, Gemini 3.x and Gemini 4 natively interleave the schema-constrained
 * answer with function-calling on one pass; Gemini 2.x is unsupported /
 * brittle and keeps the engine's legacy finalization fallback.
 */
export const GEMINI_COMBINED_TOOLS_AND_SCHEMA_MODELS = new Set<string>([
  GEMINI_4_NEON.name,
  GEMINI_4_HYDROGEN.name,
  GEMINI_4_CARBON.name,
  GEMINI_4_ARGON.name,
  GEMINI_3_8_FLASH.name,
  GEMINI_3_7_FLASH.name,
  GEMINI_3_6_FLASH.name,
  GEMINI_3_5_FLASH.name,
  GEMINI_3_5_FLASH_LITE.name,
  GEMINI_3_1_PRO.name,
  GEMINI_3_1_PRO_CUSTOMTOOLS.name,
  GEMINI_3_FLASH.name,
  GEMINI_3_1_FLASH_LITE.name,
  GEMINI_3_1_FLASH_LITE_PREVIEW.name,
])

export type GeminiModels = (typeof GEMINI_MODELS)[number]

export type GeminiImageModels = (typeof GEMINI_IMAGE_MODELS)[number]

/**
 * Image generation models.
 */
export const GEMINI_IMAGE_MODELS = [
  GEMINI_NANO_BANANA_3.name,
  GEMINI_NANO_BANANA_2_1.name,
  GEMINI_3_1_FLASH_IMAGE.name,
  GEMINI_3_1_FLASH_LITE_IMAGE.name,
  GEMINI_3_PRO_IMAGE.name,
] as const

/**
 * TTS models that want one part per dialogue turn and reject
 * `systemInstruction`.
 * ponytail: these models take one voice until the adapter builds turn parts.
 */
export const GEMINI_SINGLE_VOICE_TTS_MODELS = [
  GEMINI_3_8_FLASH_TTS.name,
  GEMINI_3_8_FLASH_LITE_TTS.name,
] as const

/**
 * Text-to-speech models
 * @experimental Gemini TTS is an experimental feature and may change.
 */
export const GEMINI_TTS_MODELS = [
  ...GEMINI_SINGLE_VOICE_TTS_MODELS,
  GEMINI_3_1_FLASH_TTS.name,
  GEMINI_2_5_FLASH_TTS.name,
  GEMINI_2_5_PRO_TTS.name,
] as const

/**
 * Audio generation models (Lyria music generation).
 * @experimental Lyria music generation is an experimental feature and may change.
 */
export const GEMINI_AUDIO_MODELS = [
  LYRIA_3_PRO.name,
  LYRIA_3_CLIP.name,
] as const

/**
 * Available voice names for Gemini TTS
 * @see https://ai.google.dev/gemini-api/docs/speech-generation
 */
export const GEMINI_TTS_VOICES = [
  'Zephyr',
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Leda',
  'Orus',
  'Aoede',
  'Callirrhoe',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat',
] as const

export type GeminiTTSVoice = (typeof GEMINI_TTS_VOICES)[number]

/**
 * Video generation models. Veo models run on the long-running
 * `:predictLongRunning` flow; Gemini Omni Flash runs on the Interactions
 * API — the video adapter routes by model.
 */
export const GEMINI_VIDEO_MODELS = [
  VEO_3_1_PREVIEW.name,
  VEO_3_1_FAST_PREVIEW.name,
  VEO_3_1_LITE_PREVIEW.name,
  GEMINI_OMNI_1_2_FLASH.name,
  GEMINI_OMNI_1_1_FLASH.name,
] as const

/**
 * Video models served by the Interactions API rather than Veo's
 * `:predictLongRunning` operations flow.
 */
export const GEMINI_INTERACTIONS_VIDEO_MODELS = [
  GEMINI_OMNI_1_2_FLASH.name,
  GEMINI_OMNI_1_1_FLASH.name,
] as const

/**
 * Embedding models
 */
export const GEMINI_EMBEDDING_MODELS = ['gemini-embedding-001'] as const

export type GeminiEmbeddingModel = (typeof GEMINI_EMBEDDING_MODELS)[number]

/**
 * Type-only map from embedding model name to its provider options type.
 */
export type GeminiEmbeddingModelProviderOptionsByName = {
  'gemini-embedding-001': GeminiEmbeddingProviderOptions
}

/**
 * Per-model input modalities for embedding models. Gemini embedding models
 * are text-only, so image inputs fail at compile time.
 */
export type GeminiEmbeddingModelInputModalitiesByName = {
  'gemini-embedding-001': readonly ['text']
}

// Manual type map for per-model provider options
export type GeminiChatModelProviderOptionsByName = {
  // Models with thinking and structured output support
  [GEMINI_3_8_FLASH.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_7_FLASH.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_6_FLASH.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_5_FLASH.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_5_FLASH_LITE.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_1_PRO.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_FLASH.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_1_FLASH_LITE.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_1_FLASH_LITE_PREVIEW.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_2_5_PRO.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_2_5_FLASH.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_2_5_FLASH_LITE.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_4_NEON.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_4_HYDROGEN.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_4_CARBON.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_4_ARGON.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
  [GEMINI_3_1_PRO_CUSTOMTOOLS.name]: GeminiToolConfigOptions &
    GeminiSafetyOptions &
    GeminiCommonConfigOptions &
    GeminiCachedContentOptions &
    GeminiStructuredOutputOptions
}

/**
 * Type-only map from chat model name to its supported tool capabilities.
 * Based on the 'supports.tools' arrays defined for each model.
 */
export type GeminiChatModelToolCapabilitiesByName = {
  [GEMINI_3_8_FLASH.name]: typeof GEMINI_3_8_FLASH.supports.tools
  [GEMINI_3_7_FLASH.name]: typeof GEMINI_3_7_FLASH.supports.tools
  [GEMINI_3_6_FLASH.name]: typeof GEMINI_3_6_FLASH.supports.tools
  [GEMINI_3_5_FLASH.name]: typeof GEMINI_3_5_FLASH.supports.tools
  [GEMINI_3_5_FLASH_LITE.name]: typeof GEMINI_3_5_FLASH_LITE.supports.tools
  [GEMINI_3_1_PRO.name]: typeof GEMINI_3_1_PRO.supports.tools
  [GEMINI_3_FLASH.name]: typeof GEMINI_3_FLASH.supports.tools
  [GEMINI_3_1_FLASH_LITE.name]: typeof GEMINI_3_1_FLASH_LITE.supports.tools
  [GEMINI_3_1_FLASH_LITE_PREVIEW.name]: typeof GEMINI_3_1_FLASH_LITE_PREVIEW.supports.tools
  [GEMINI_2_5_PRO.name]: typeof GEMINI_2_5_PRO.supports.tools
  [GEMINI_2_5_FLASH.name]: typeof GEMINI_2_5_FLASH.supports.tools
  [GEMINI_2_5_FLASH_LITE.name]: typeof GEMINI_2_5_FLASH_LITE.supports.tools
  [GEMINI_4_NEON.name]: typeof GEMINI_4_NEON.supports.tools
  [GEMINI_4_HYDROGEN.name]: typeof GEMINI_4_HYDROGEN.supports.tools
  [GEMINI_4_CARBON.name]: typeof GEMINI_4_CARBON.supports.tools
  [GEMINI_4_ARGON.name]: typeof GEMINI_4_ARGON.supports.tools
  [GEMINI_3_1_PRO_CUSTOMTOOLS.name]: typeof GEMINI_3_1_PRO_CUSTOMTOOLS.supports.tools
}

/**
 * Type-only map from chat model name to its supported input modalities.
 * Based on the 'supports.input' arrays defined for each model.
 * Note: 'document' in the model meta is mapped to 'document' modality.
 * Used by the core AI types to constrain ContentPart types based on the selected model.
 * Note: These must be inlined as readonly arrays (not typeof) because the model
 * constants are not exported and typeof references don't work in .d.ts files
 * when consumed by external packages.
 *
 * @see https://ai.google.dev/gemini-api/docs/vision
 * @see https://ai.google.dev/gemini-api/docs/audio
 * @see https://ai.google.dev/gemini-api/docs/document-processing
 */
export type GeminiModelInputModalitiesByName = {
  // Models with full multimodal support (text, image, audio, video, document)
  [GEMINI_3_8_FLASH.name]: typeof GEMINI_3_8_FLASH.supports.input
  [GEMINI_3_7_FLASH.name]: typeof GEMINI_3_7_FLASH.supports.input
  [GEMINI_3_6_FLASH.name]: typeof GEMINI_3_6_FLASH.supports.input
  [GEMINI_3_5_FLASH.name]: typeof GEMINI_3_5_FLASH.supports.input
  [GEMINI_3_5_FLASH_LITE.name]: typeof GEMINI_3_5_FLASH_LITE.supports.input
  [GEMINI_3_1_PRO.name]: typeof GEMINI_3_1_PRO.supports.input
  [GEMINI_3_FLASH.name]: typeof GEMINI_3_FLASH.supports.input
  [GEMINI_3_1_FLASH_LITE.name]: typeof GEMINI_3_1_FLASH_LITE.supports.input
  [GEMINI_3_1_FLASH_LITE_PREVIEW.name]: typeof GEMINI_3_1_FLASH_LITE_PREVIEW.supports.input
  [GEMINI_2_5_PRO.name]: typeof GEMINI_2_5_PRO.supports.input
  [GEMINI_2_5_FLASH_LITE.name]: typeof GEMINI_2_5_FLASH_LITE.supports.input

  // Models with text, image, audio, video (no document)
  [GEMINI_2_5_FLASH.name]: typeof GEMINI_2_5_FLASH.supports.input
  [GEMINI_4_NEON.name]: typeof GEMINI_4_NEON.supports.input
  [GEMINI_4_HYDROGEN.name]: typeof GEMINI_4_HYDROGEN.supports.input
  [GEMINI_4_CARBON.name]: typeof GEMINI_4_CARBON.supports.input
  [GEMINI_4_ARGON.name]: typeof GEMINI_4_ARGON.supports.input
  [GEMINI_3_1_PRO_CUSTOMTOOLS.name]: typeof GEMINI_3_1_PRO_CUSTOMTOOLS.supports.input
}

/**
 * Runtime map from chat model name to its supported input modalities, for the
 * text adapter's `inputModalities`. `satisfies` keeps it equal to
 * {@link GeminiModelInputModalitiesByName}. An unknown name gives `undefined`.
 */
export const GEMINI_MODEL_INPUT_MODALITIES: Readonly<
  Record<string, ReadonlyArray<Modality>>
> = {
  [GEMINI_3_8_FLASH.name]: GEMINI_3_8_FLASH.supports.input,
  [GEMINI_3_7_FLASH.name]: GEMINI_3_7_FLASH.supports.input,
  [GEMINI_3_6_FLASH.name]: GEMINI_3_6_FLASH.supports.input,
  [GEMINI_3_5_FLASH.name]: GEMINI_3_5_FLASH.supports.input,
  [GEMINI_3_5_FLASH_LITE.name]: GEMINI_3_5_FLASH_LITE.supports.input,
  [GEMINI_3_1_PRO.name]: GEMINI_3_1_PRO.supports.input,
  [GEMINI_3_FLASH.name]: GEMINI_3_FLASH.supports.input,
  [GEMINI_3_1_FLASH_LITE.name]: GEMINI_3_1_FLASH_LITE.supports.input,
  [GEMINI_3_1_FLASH_LITE_PREVIEW.name]:
    GEMINI_3_1_FLASH_LITE_PREVIEW.supports.input,
  [GEMINI_2_5_PRO.name]: GEMINI_2_5_PRO.supports.input,
  [GEMINI_2_5_FLASH_LITE.name]: GEMINI_2_5_FLASH_LITE.supports.input,
  [GEMINI_2_5_FLASH.name]: GEMINI_2_5_FLASH.supports.input,
  [GEMINI_4_NEON.name]: GEMINI_4_NEON.supports.input,
  [GEMINI_4_HYDROGEN.name]: GEMINI_4_HYDROGEN.supports.input,
  [GEMINI_4_CARBON.name]: GEMINI_4_CARBON.supports.input,
  [GEMINI_4_ARGON.name]: GEMINI_4_ARGON.supports.input,
  [GEMINI_3_1_PRO_CUSTOMTOOLS.name]: GEMINI_3_1_PRO_CUSTOMTOOLS.supports.input,
} satisfies GeminiModelInputModalitiesByName

// Reasoning
//
// Each model's `reasoning` field holds its data for `chat({ reasoning })`: the
// levels it has, with the provider value for each, and whether it takes a
// thinking token budget. The data comes from models.dev. The generator that
// writes it comes with the model catalog later. Until then, the sync scripts
// keep these fields as they are.

const GEMINI_REASONING = {
  [GEMINI_4_NEON.name]: GEMINI_4_NEON.reasoning,
  [GEMINI_4_HYDROGEN.name]: GEMINI_4_HYDROGEN.reasoning,
  [GEMINI_4_CARBON.name]: GEMINI_4_CARBON.reasoning,
  [GEMINI_4_ARGON.name]: GEMINI_4_ARGON.reasoning,
  [GEMINI_3_8_FLASH.name]: GEMINI_3_8_FLASH.reasoning,
  [GEMINI_3_7_FLASH.name]: GEMINI_3_7_FLASH.reasoning,
  [GEMINI_3_6_FLASH.name]: GEMINI_3_6_FLASH.reasoning,
  [GEMINI_3_5_FLASH.name]: GEMINI_3_5_FLASH.reasoning,
  [GEMINI_3_5_FLASH_LITE.name]: GEMINI_3_5_FLASH_LITE.reasoning,
  [GEMINI_3_1_PRO.name]: GEMINI_3_1_PRO.reasoning,
  [GEMINI_3_1_PRO_CUSTOMTOOLS.name]: GEMINI_3_1_PRO_CUSTOMTOOLS.reasoning,
  [GEMINI_3_FLASH.name]: GEMINI_3_FLASH.reasoning,
  [GEMINI_3_1_FLASH_LITE.name]: GEMINI_3_1_FLASH_LITE.reasoning,
  [GEMINI_3_1_FLASH_LITE_PREVIEW.name]: GEMINI_3_1_FLASH_LITE_PREVIEW.reasoning,
  [GEMINI_2_5_PRO.name]: GEMINI_2_5_PRO.reasoning,
  [GEMINI_2_5_FLASH_LITE.name]: GEMINI_2_5_FLASH_LITE.reasoning,
  [GEMINI_2_5_FLASH.name]: GEMINI_2_5_FLASH.reasoning,
}

/**
 * Each chat model's reasoning levels, and whether it takes a token budget,
 * for `chat({ reasoning })`. Derived from the `reasoning` field. A model
 * that is not here does not reason.
 */
export type GeminiModelReasoningByName = {
  [K in keyof typeof GEMINI_REASONING]: ModelReasoningCapability<
    (typeof GEMINI_REASONING)[K]
  >
}

/**
 * Runtime map from chat model name to its reasoning data, for the text adapter.
 * An unknown name gives `undefined`: the adapter sends no reasoning field.
 */
export const GEMINI_MODEL_REASONING: Readonly<Record<string, ModelReasoning>> =
  GEMINI_REASONING
