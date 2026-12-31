import type { Provider, Feature } from '@/lib/types'

/**
 * Single source of truth for provider × feature support.
 *
 * This matrix is imported by `tests/test-matrix.ts` (Playwright specs) and
 * by the dev routes under `src/routes/` to decide which provider/feature
 * combinations to render and test. Update this file only — do not fork.
 */
export const matrix: Record<Feature, Set<Provider>> = {
  chat: new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  'one-shot-text': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  // BytePlus, LLM Gateway and Neon all stream their reasoning trace as
  // `delta.reasoning_content`, which is exactly the field aimock's
  // OpenAI-compatible chunk builder emits for a fixture's `reasoning` channel —
  // so each adapter's `extractReasoning` override is exercised end-to-end
  // against the shared fixture.
  // `neon-anthropic` is the Anthropic adapter on Neon's Messages route, so it
  // gets the same Anthropic thinking stream as `anthropic`.
  // `openai-compatible-legacy` re-keys aimock's reasoning frames to the
  // pre-July-2025 `response.reasoning.delta` event name that OpenAI-compatible
  // endpoints frozen on the older spec still emit (see providers.ts), pinning
  // openai-base's legacy-event mapping end-to-end. Reasoning-only on purpose.
  // `vercel-gateway` (Chat Completions) streams thinking on `delta.reasoning`,
  // so its factory re-keys aimock's `delta.reasoning_content` to that field
  // (see providers.ts) and the adapter's `extractReasoning` runs end-to-end.
  reasoning: new Set([
    'openai',
    'anthropic',
    'bedrock-converse',
    'gemini',
    'vertex',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'openai-compatible-legacy',
    'vercel-gateway',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  'multi-turn-reasoning': new Set(['anthropic', 'bedrock-converse']),
  'multi-turn': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  'tool-calling': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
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
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'neon-responses',
    'zai',
  ]),
  // OpenAI only: aimock's journal keeps `tool_choice` for Responses requests,
  // but stores Anthropic requests in OpenAI shape without it. Anthropic is
  // covered by `/api/tool-choice-wire`, which captures the request body.
  'tool-choice': new Set(['openai']),
  'parallel-tool-calls': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
    'ollama',
  ]),
  // Gemini excluded: approval flow timing issues with Gemini's streaming format
  // Vertex uses the same Gemini stream, so it is excluded for the same reason.
  'tool-approval': new Set([
    'openai',
    'anthropic',
    'ollama',
    'groq',
    'grok',
    'vertex-grok',
    'vertex-mistral',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  // Ollama excluded: aimock doesn't support content+toolCalls for /api/chat format
  'text-tool-text': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  'structured-output': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  // Streaming structured output: only providers with native streaming JSON
  // schema support are listed here. Other providers fall back to the
  // activity-layer `fallbackStructuredOutputStream` (which wraps the
  // non-streaming `structuredOutput`) but aren't exercised by E2E yet.
  'structured-output-stream': new Set([
    'openai',
    'gemini',
    'groq',
    'grok',
    'vertex-grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'zai',
  ]),
  // Multi-turn structured output: every turn produces its own typed
  // `structured-output` part on the assistant message, and historical
  // turns stay renderable. Works for every provider that supports both
  // multi-turn and structured-output — non-native-streaming adapters
  // (gemini, ollama) fall back to a single `structured-output.complete`
  // event per turn, but the per-message typed part still lands and the
  // round-trip is identical.
  // Anthropic is the one provider that breaks visibly when the structured
  // part stops round-tripping into assistant content (#613), so it stays in
  // this set; `tests/anthropic-multi-turn-structured-wire.spec.ts` pins the
  // wire shape behind it.
  'multi-turn-structured': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  'agentic-structured': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'bedrock-converse',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'openai-compatible',
    'muse',
    'mistral',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  // Native-combined-mode adapters only. Each provider's default test model
  // (or per-feature override in `features.ts`) must opt into combined mode
  // — otherwise the engine takes the legacy finalization path, which makes
  // an extra request that this feature's fixture doesn't model.
  // openrouter and openrouter-responses both default to openai/gpt-4o,
  // which is in OPENROUTER_COMBINED_TOOLS_AND_SCHEMA_MODELS.
  'agentic-structured-stream': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'grok',
    'vertex-grok',
    'openrouter',
    'openrouter-responses',
    'byteplus',
  ]),
  // Bedrock Converse uses Haiku with vision. The two OpenAI-compatible
  // Bedrock entries use the text-only openai.gpt-oss-120b.
  // Mistral API default e2e model (mistral-large-latest) is text-only.
  // vertex-mistral uses mistral-medium-3, which accepts image input.
  'multimodal-image': new Set([
    'openai',
    'anthropic',
    'bedrock-converse',
    'gemini',
    'vertex',
    'grok',
    'vertex-grok',
    'vertex-mistral',
    'openrouter',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  // OpenAI only: this feature exercises the Responses adapter's PDF
  // `input_file` conversion (base64 `file_data` + filename).
  'multimodal-document': new Set(['openai']),
  // Same Bedrock models as multimodal-image above.
  'multimodal-structured': new Set([
    'openai',
    'anthropic',
    'bedrock-converse',
    'gemini',
    'vertex',
    'grok',
    'vertex-grok',
    'vertex-mistral',
    'openrouter',
    'byteplus',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'zai',
  ]),
  // byteplus excluded: @tanstack/ai-byteplus ships no summarize adapter —
  // Ark has no summarization endpoint, and api.summarize.ts builds a
  // dedicated `create*Summarize` adapter per provider rather than reusing the
  // chat adapter. Add both entries here if a Seed summarize adapter lands.
  summarize: new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'mistral',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'neon-responses',
    'zai',
  ]),
  'summarize-stream': new Set([
    'openai',
    'anthropic',
    'gemini',
    'vertex',
    'vertex-grok',
    'vertex-mistral',
    'ollama',
    'groq',
    'grok',
    'bedrock',
    'bedrock-responses',
    'openrouter',
    'vercel-gateway',
    'lovable',
    'mistral',
    'llmgateway',
    'cloudflare',
    'neon',
    'neon-anthropic',
    'neon-responses',
    'zai',
  ]),
  // Embedding (Promise-based `embed()` activity, no streaming). aimock 1.34
  // natively mocks OpenAI's /v1/embeddings (JSON fixture in
  // fixtures/embedding/). The other providers run through custom mounts in
  // global-setup.ts: Gemini because @google/genai posts to
  // `:batchEmbedContents` (aimock only handles `:embedContent`); Ollama
  // because aimock's /api/embed handler returns the legacy singular
  // `embedding` field, not the `embeddings: number[][]` shape the ollama SDK
  // `embed()` expects; Mistral because its SDK Zod-validates the response and
  // requires an `id` field aimock's OpenAI-format builder omits.
  // Vertex excluded: aimock's Vertex handler only covers
  // generateContent / streamGenerateContent. Vertex embed uses a
  // different path (`:predict` / `:batchEmbedContents` under
  // /v1/projects/…), so it cannot reuse the Gemini /v1beta mount.
  embedding: new Set([
    'openrouter',
    'openai',
    'openai-compatible',
    'gemini',
    'ollama',
    'mistral',
    'vercel-gateway',
    'lovable',
    'neon',
  ]),
  // Gemini excluded: its image adapter uses the Interactions API, which aimock
  // doesn't mock. gemini-native-image-wire and gemini-image-ga-models cover it.
  // vercel-gateway uses POST /v1/images/generations, the same path aimock
  // already mocks for openai. Drop this entry if the first run has no fixture.
  'image-gen': new Set([
    'openai',
    'openai-compatible',
    'grok',
    'byteplus',
    'vercel-gateway',
    'lovable',
  ]),
  // image-to-image (image parts in the generateImage prompt). aimock 1.29
  // mocks OpenAI's multipart `/v1/images/edits` (matches on the `prompt` form
  // field, ignores the binary image/mask fields), so the OpenAI route runs
  // end-to-end. Other providers route to endpoints aimock doesn't mock yet
  // (Gemini multimodal `generateContent`, xAI's JSON `/v1/images/edits`,
  // OpenRouter multimodal chat content parts, fal endpoint-specific input
  // fields) — their mapping is covered by unit tests. Add them here when
  // aimock support lands.
  // byteplus excluded: Seedream edits through the same /images/generations
  // endpoint (reference images ride an `image` array in the JSON body), so
  // there is no `/v1/images/edits` request for this spec's journal assertion
  // to find. The reference-image mapping is unit-tested instead.
  'image-to-image': new Set(['openai', 'lovable']),
  // Vertex excluded for the same media-path reason as embedding: the
  // Gemini TTS / Veo / Lyria / Interactions mounts live under /v1beta.
  // Vertex posts those activities to /v1/projects/… instead.
  'audio-gen': new Set(['gemini', 'elevenlabs', 'byteplus']),
  // byteplus excluded: it has no sound-effects endpoint of its own. Seed
  // Audio 1.5 is one endpoint, covered by audio-gen.
  'sound-effects': new Set(['elevenlabs']),
  tts: new Set([
    'openai',
    'gemini',
    'grok',
    'elevenlabs',
    'cartesia',
    'byteplus',
    'vercel-gateway',
    'lovable',
  ]),
  // ElevenLabs is the only adapted provider with a voice-creation API.
  // xAI's POST /v1/custom-voices and fal's clone endpoints are the obvious
  // next two — add them here when their adapters implement generateVoice.
  // aimock has no /v1/text-to-voice routes, so this runs against
  // `elevenlabsVoiceMount` in global-setup.ts.
  'voice-design': new Set(['elevenlabs']),
  transcription: new Set([
    'cohere',
    'openrouter',
    'openai',
    'openai-compatible',
    'grok',
    'groq',
    'elevenlabs',
    'cartesia',
    'byteplus',
    'vercel-gateway',
    'lovable',
  ]),
  // byteplus excluded: this spec asserts named-speaker segments
  // (`agent`/`customer`), which is OpenAI's `diarized_json` shape. Seed ASR's
  // nearest equivalent is `enable_speaker_info`, whose response shape is
  // unverified — it couldn't be probed live without the Seed Speech voice key
  // — and the adapter reads speaker labels defensively out of an utterance's
  // `additions` for that reason. Revisit once the shape is confirmed.
  'transcription-diarization': new Set(['openai']),
  // Gemini Veo runs through a custom aimock mount (see geminiVeoMount in
  // global-setup.ts) — aimock 1.29 doesn't model the long-running
  // `:predictLongRunning` + operations-polling pair natively.
  // BytePlus Seedance uses its own create→poll task API
  // (POST/GET /api/v3/contents/generations/tasks), mounted as
  // byteplusSeedanceMount in global-setup.ts for the same reason.
  // OpenRouter excluded: aimock mocks its async video API since 1.38, but
  // answers `POST /api/v1/videos` with 200 and the official SDK accepts
  // only 202, so job creation fails
  // (https://github.com/CopilotKit/aimock/issues/491). The adapter's
  // submit/poll/download lifecycle is covered by unit tests
  // (packages/ai-openrouter/tests/video-adapter.test.ts). When that is
  // fixed, bump aimock and add it here.
  // vercel-gateway runs its start/status pair through
  // vercelGatewayVideoMount in global-setup.ts.
  'video-gen': new Set([
    'openai',
    'gemini',
    'byteplus',
    'vercel-gateway',
    'lovable',
  ]),
  // image-to-video (image parts in the generateVideo prompt). aimock 1.29's
  // `/v1/videos` handler parses Sora's multipart upload (the SDK switches to
  // multipart when `input_reference` carries a File) and matches on the
  // `prompt` form field, so the OpenAI/Sora route runs end-to-end. fal's
  // endpoint-specific fields, Gemini Veo's image/lastFrame/referenceImages
  // routing, and OpenRouter's `frame_images` / `input_references` mapping
  // remain unit-test-only (the spec's journal assertion is tied to aimock's
  // /v1/videos pipeline, which custom mounts bypass).
  // byteplus excluded: Seedance takes its opening frame as a `first_frame`
  // role inside the task body's `content[]`, so the spec's assertion that a
  // multipart POST /v1/videos carried the prompt can't hold. The role mapping
  // is unit-tested instead.
  // vercel-gateway excluded for the same reason: its start body carries the
  // image as JSON on /v4/ai/video-model/start, not a multipart /v1/videos.
  'image-to-video': new Set(['openai', 'lovable']),
  // Gemini Omni Flash video generation over the Interactions API. Runs
  // through a dedicated aimock mount (see geminiOmniVideoMount in
  // global-setup.ts) — aimock handles synchronous text interactions natively
  // but not background video jobs (create → poll → inline base64 mp4).
  // byteplus excluded: Ark has no Interactions-style API — Seedance video is
  // the task API covered by video-gen above.
  'interactions-video': new Set(['gemini']),
  // Only Gemini currently surfaces a first-class stateful conversation API via
  // the adapter (geminiTextInteractions, behind @tanstack/ai-gemini/experimental).
  // byteplus excluded for the same reason: Ark's chat endpoint is stateless.
  'stateful-interactions': new Set(['gemini']),
  // Gemini-only. Agentic video understanding: a video content part with
  // metadata.processing: 'agentic' makes geminiText route through the
  // Interactions API (aimock serves synchronous text interactions natively;
  // it extracts the text prompt and ignores the video block when matching).
  'video-understanding': new Set(['gemini']),
}

export function isSupported(provider: Provider, feature: Feature): boolean {
  return matrix[feature]?.has(provider) ?? false
}

export function getSupportedFeatures(provider: Provider): Array<Feature> {
  return (Object.entries(matrix) as Array<[Feature, Set<Provider>]>)
    .filter(([_, providers]) => providers.has(provider))
    .map(([feature]) => feature)
}
