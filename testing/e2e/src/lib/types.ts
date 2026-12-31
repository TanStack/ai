export type Mode = 'sse' | 'http-stream' | 'fetcher'

export type Provider =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'vertex'
  | 'vertex-grok'
  | 'vertex-mistral'
  | 'ollama'
  | 'grok'
  | 'groq'
  | 'bedrock'
  | 'bedrock-responses'
  | 'bedrock-converse'
  | 'openrouter'
  | 'openrouter-responses'
  | 'vercel-gateway'
  | 'vercel-gateway-responses'
  | 'lovable'
  | 'lovable-responses'
  | 'openai-compatible'
  | 'openai-compatible-legacy'
  | 'mistral'
  | 'byteplus'
  | 'elevenlabs'
  | 'cartesia'
  | 'cohere'
  | 'llmgateway'
  | 'cloudflare'
  | 'neon'
  | 'neon-anthropic'
  | 'neon-responses'
  | 'muse'
  | 'zai'

export type Feature =
  | 'chat'
  | 'one-shot-text'
  | 'reasoning'
  | 'multi-turn'
  | 'multi-turn-reasoning'
  | 'tool-calling'
  | 'tool-choice'
  | 'parallel-tool-calls'
  | 'tool-approval'
  | 'text-tool-text'
  | 'structured-output'
  | 'structured-output-stream'
  | 'multi-turn-structured'
  | 'agentic-structured'
  | 'agentic-structured-stream'
  | 'multimodal-image'
  | 'multimodal-document'
  | 'multimodal-structured'
  | 'summarize'
  | 'summarize-stream'
  | 'embedding'
  | 'image-gen'
  | 'image-to-image'
  | 'audio-gen'
  | 'sound-effects'
  | 'tts'
  | 'voice-design'
  | 'transcription'
  | 'transcription-diarization'
  | 'video-gen'
  | 'image-to-video'
  | 'interactions-video'
  | 'stateful-interactions'
  | 'video-understanding'

export const ALL_PROVIDERS: Array<Provider> = [
  'openai',
  'anthropic',
  'gemini',
  'vertex',
  'vertex-grok',
  'vertex-mistral',
  'ollama',
  'grok',
  'groq',
  'bedrock',
  'bedrock-responses',
  'bedrock-converse',
  'openrouter',
  'openrouter-responses',
  'vercel-gateway',
  'vercel-gateway-responses',
  'lovable',
  'lovable-responses',
  'openai-compatible',
  'openai-compatible-legacy',
  'mistral',
  'byteplus',
  'elevenlabs',
  'cartesia',
  'cohere',
  'llmgateway',
  'cloudflare',
  'neon',
  'neon-anthropic',
  'neon-responses',
  'muse',
  'zai',
]

export const ALL_FEATURES: Array<Feature> = [
  'chat',
  'one-shot-text',
  'reasoning',
  'multi-turn',
  'multi-turn-reasoning',
  'tool-calling',
  'tool-choice',
  'parallel-tool-calls',
  'tool-approval',
  'text-tool-text',
  'structured-output',
  'structured-output-stream',
  'multi-turn-structured',
  'agentic-structured',
  'agentic-structured-stream',
  'multimodal-image',
  'multimodal-document',
  'multimodal-structured',
  'summarize',
  'summarize-stream',
  'embedding',
  'image-gen',
  'image-to-image',
  'audio-gen',
  'sound-effects',
  'tts',
  'voice-design',
  'transcription',
  'transcription-diarization',
  'video-gen',
  'image-to-video',
  'interactions-video',
  'stateful-interactions',
  'video-understanding',
]
