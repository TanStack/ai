/**
 * Activities Index
 *
 * Central hub for all AI activities. This module exports:
 * - All activity implementations and their types
 * - All adapter interfaces and base classes
 * - Unified type definitions
 *
 * To add a new activity:
 * 1. Create a new directory under activities/ with index.ts and adapter.ts
 * 2. Export the activity and adapter from this file
 */

// Import the activity functions

// Import adapter types for type definitions
import type { AnyTextAdapter } from './chat/adapter'
import type { AnySummarizeAdapter } from './summarize/adapter'
import type { AnyImageAdapter } from './generateImage/adapter'
import type { AnyAudioAdapter } from './generateAudio/adapter'
import type { AnyVideoAdapter } from './generateVideo/adapter'
import type { AnyModel3dAdapter } from './generate3dModel/adapter'
import type { AnyTTSAdapter } from './generateSpeech/adapter'
import type { AnyVoiceAdapter } from './generateVoice/adapter'
import type { AnyTranscriptionAdapter } from './generateTranscription/adapter'
import type { AnyEmbeddingAdapter } from './embed/adapter'
import type { AnyRerankAdapter } from './rerank/adapter'
import type { AnyEvaluateAdapter } from './evaluate/adapter'
import type { AnyWorldAdapter } from './generateWorld/adapter'
import type { AnyMotion3dAdapter } from './generate3dMotion/adapter'
import type { AnyLiveVideoAdapter } from './generateLiveVideo/adapter'

import type { AnyFilesAdapter } from './files/adapter'
import type { AnyLiveTranscriptionAdapter } from './transcriptionSession/adapter'

export type { DefaultModelOptionsConfig } from './default-model-options'

// ===========================
// Chat Activity
// ===========================

export {
  kind as textKind,
  chat,
  type TextActivityOptions,
  type TextActivityResult,
} from './chat/index'

export {
  defineAgent,
  type DefinedAgent,
  type SubagentChoiceOptions,
  type SubagentRunContext,
  type SubagentRunInput,
  type AgentProduces,
} from './chat/agents/define-agent'
export type {
  BoundActivities,
  SubagentBinding,
  SubagentForward,
} from './chat/agents/bound'
export { SubagentBudget, type SubagentLimits } from './chat/agents/limits'
export { subagentRoute, type SubagentRouteOptions } from './chat/agents/route'
export type {
  SubagentOrder,
  SubagentPick,
  SubagentRouterPick,
  SubagentRouterPlan,
  SubagentStep,
  SubagentStepsPlan,
} from './chat/agents/spawn'

export {
  BaseTextAdapter,
  type AnyTextAdapter,
  type TextAdapter,
  type TextAdapterConfig,
  type StructuredOutputOptions,
  type StructuredOutputResult,
} from './chat/adapter'

// ===========================
// Summarize Activity
// ===========================

export {
  kind as summarizeKind,
  summarize,
  type SummarizeActivityOptions,
  type SummarizeActivityResult,
  type SummarizeProviderOptions,
} from './summarize/index'

export {
  BaseSummarizeAdapter,
  type SummarizeAdapter,
  type SummarizeAdapterConfig,
  type AnySummarizeAdapter,
} from './summarize/adapter'
export {
  ChatStreamSummarizeAdapter,
  type ChatStreamCapable,
  type InferTextProviderOptions,
} from './summarize/chat-stream-summarize'

// ===========================
// Rerank Activity
// ===========================

export {
  kind as rerankKind,
  rerank,
  createRerankOptions,
  type RerankActivityOptions,
  type RerankProviderOptions,
} from './rerank/index'

export {
  BaseRerankAdapter,
  type RerankAdapter,
  type RerankAdapterConfig,
  type AnyRerankAdapter,
} from './rerank/adapter'

// ===========================
// Evaluate Activity
// ===========================

export {
  kind as evaluateKind,
  decide,
  choice,
  score,
  boolean,
  type EvaluateActivityOptions,
  type EvaluateResult,
  type EvaluateResultMeta,
  type EvaluateProviderOptions,
  type ChoiceAnswer,
  type ScoreAnswer,
  type BooleanAnswer,
  type InferEvaluateAnswer,
} from './evaluate/index'

export {
  BaseEvaluateAdapter,
  EvaluateError,
  EVALUATE_REFUSAL_CODE,
  isEvaluateError,
  type EvaluateErrorInit,
  type EvaluateAdapter,
  type EvaluateAdapterConfig,
  type AnyEvaluateAdapter,
  type EvaluateOptions,
  type EvaluateAdapterResult,
  type EvaluateState,
  type EvaluateInstructions,
  type EvaluateJsonValue,
  type WireQuestion,
  type WireAnswer,
  type WireChoiceQuestion,
  type WireScoreQuestion,
  type WireNoulQuestion,
  type WireChoiceAnswer,
  type WireScoreAnswer,
  type WireNoulAnswer,
} from './evaluate/adapter'

// ===========================
// Image Activity
// ===========================

export {
  kind as imageKind,
  generateImage,
  type ImageActivityOptions,
  type ImageActivityResult,
  type ImageProviderOptionsForModel,
  type ImageSizeForModel,
} from './generateImage/index'

export {
  BaseImageAdapter,
  type ImageAdapter,
  type ImageAdapterConfig,
  type AnyImageAdapter,
} from './generateImage/adapter'

// ===========================
// Audio Activity
// ===========================

export {
  kind as audioKind,
  generateAudio,
  type AudioActivityOptions,
  type AudioActivityResult,
  type AudioProviderOptions,
} from './generateAudio/index'

export {
  BaseAudioAdapter,
  type AudioAdapter,
  type AudioAdapterConfig,
  type AnyAudioAdapter,
} from './generateAudio/adapter'

// ===========================
// Video Activity (Experimental)
// ===========================

export {
  kind as videoKind,
  generateVideo,
  getVideoJobStatus,
  type VideoActivityOptions,
  type VideoActivityResult,
  type VideoProviderOptions,
  type VideoCreateOptions,
  type VideoStatusOptions,
  type VideoUrlOptions,
  type VideoDurationForAdapter,
} from './generateVideo/index'

export {
  BaseVideoAdapter,
  type VideoAdapter,
  type VideoAdapterConfig,
  type AnyVideoAdapter,
  type DurationOptions,
  type VideoDurationSpell,
} from './generateVideo/adapter'

export { durationToSeconds, snapToDurationOption } from './generateVideo/snap'

// ===========================
// 3D Model Activity (Experimental)
// ===========================

export {
  kind as model3dKind,
  generate3dModel,
  get3dModelJobStatus,
  create3dModelOptions,
  type Model3dActivityOptions,
  type Model3dActivityResult,
  type Model3dProviderOptions,
  type Model3dPromptForAdapter,
  type Model3dJobStatusOptions,
  type Model3dJobStatusResult,
} from './generate3dModel/index'

export {
  BaseModel3dAdapter,
  type Model3dAdapter,
  type Model3dAdapterConfig,
  type AnyModel3dAdapter,
} from './generate3dModel/adapter'

// ===========================
// TTS Activity
// ===========================

export {
  kind as ttsKind,
  generateSpeech,
  listVoices,
  type ListVoicesActivityOptions,
  type TTSActivityOptions,
  type TTSActivityResult,
  type TTSProviderOptions,
} from './generateSpeech/index'

export {
  BaseTTSAdapter,
  type TTSAdapter,
  type TTSAdapterConfig,
  type TTSCapabilities,
  type AnyTTSAdapter,
} from './generateSpeech/adapter'

// ===========================
// Voice Activity
// ===========================

export {
  kind as voiceKind,
  generateVoice,
  createVoiceOptions,
  type VoiceActivityOptions,
  type VoiceActivityResult,
  type VoiceProviderOptions,
} from './generateVoice/index'

export {
  BaseVoiceAdapter,
  type VoiceAdapter,
  type VoiceAdapterConfig,
  type AnyVoiceAdapter,
} from './generateVoice/adapter'

// ===========================
// Transcription Activity
// ===========================

export {
  kind as transcriptionKind,
  generateTranscription,
  type TranscriptionActivityOptions,
  type TranscriptionActivityResult,
  type TranscriptionProviderOptions,
} from './generateTranscription/index'

export {
  BaseTranscriptionAdapter,
  type TranscriptionAdapter,
  type TranscriptionAdapterConfig,
  type AnyTranscriptionAdapter,
} from './generateTranscription/adapter'

// ===========================
// Embed Activity
// ===========================

export {
  kind as embeddingKind,
  embed,
  type EmbedOptions,
  type EmbedProviderOptionsForModel,
  type EmbeddingInputForModel,
} from './embed/index'

export {
  BaseEmbeddingAdapter,
  type EmbeddingAdapter,
  type EmbeddingAdapterConfig,
  type AnyEmbeddingAdapter,
} from './embed/adapter'

// ===========================
// World Activity (Experimental)
// ===========================

export {
  kind as worldKind,
  generateWorld,
  type WorldActivityOptions,
  type WorldActivityResult,
  type WorldProviderOptions,
} from './generateWorld/index'

export {
  BaseWorldAdapter,
  type WorldAdapter,
  type WorldAdapterConfig,
  type AnyWorldAdapter,
} from './generateWorld/adapter'

// ===========================
// Motion Activity (Experimental)
// ===========================

export {
  kind as motionKind,
  generate3dMotion,
  get3dMotionJobStatus,
  cancel3dMotionJob,
  MOTION3D_EVENTS,
  type Motion3dActivityOptions,
  type Motion3dActivityResult,
  type Motion3dProviderOptions,
  type Motion3dJobStatusOptions,
  type Motion3dJobStatusResult,
  type CancelMotion3dJobOptions,
} from './generate3dMotion/index'

export {
  BaseMotion3dAdapter,
  type Motion3dAdapter,
  type AnyMotion3dAdapter,
} from './generate3dMotion/adapter'

// ===========================
// Live Activity (Experimental)
// ===========================

export {
  kind as liveVideoKind,
  generateLiveVideo,
  type LiveVideoActivityOptions,
  type LiveVideoActivityResult,
  type LiveVideoProviderOptions,
} from './generateLiveVideo/index'

export {
  BaseLiveVideoAdapter,
  type LiveVideoAdapter,
  type LiveVideoAdapterConfig,
  type AnyLiveVideoAdapter,
} from './generateLiveVideo/adapter'

// ===========================
// Live Transcription Session Activity
// ===========================

export {
  kind as liveTranscriptionKind,
  transcriptionSession,
  createAudioConverter,
  pickAudioFormat,
  type TranscriptionSession,
  type TranscriptionSessionHandlers,
  type TranscriptionSessionOptions,
  type LiveTranscriptionProviderOptions,
  type LiveAudioEncoding,
  type LiveAudioFormat,
  type LiveAudioInput,
  type LiveTranscriptionAdapter,
  type LiveTranscriptionConnectOptions,
  type LiveTranscriptionConnection,
  type LiveTranscriptionEvent,
  type AnyLiveTranscriptionAdapter,
} from './transcriptionSession/index'

// ===========================
// Files Activity
// ===========================

export {
  kind as filesKind,
  uploadFile,
  getFile,
  deleteFile,
  fileSourceFromHandle,
} from './files/index'

export {
  BaseFilesAdapter,
  normalizeFileUploadInput,
  type FilesAdapter,
  type AnyFilesAdapter,
  type FileHandle,
  type FileUploadInput,
} from './files/adapter'

// ===========================
// Adapter Union Types
// ===========================

/** Union of all adapter types across every activity kind */
export type AIAdapter =
  | AnyTextAdapter
  | AnySummarizeAdapter
  | AnyImageAdapter
  | AnyAudioAdapter
  | AnyVideoAdapter
  | AnyModel3dAdapter
  | AnyTTSAdapter
  | AnyVoiceAdapter
  | AnyTranscriptionAdapter
  | AnyEmbeddingAdapter
  | AnyRerankAdapter
  | AnyEvaluateAdapter
  | AnyWorldAdapter
  | AnyMotion3dAdapter
  | AnyLiveVideoAdapter
  | AnyLiveTranscriptionAdapter
  | AnyFilesAdapter

/** Union type of all adapter kinds */
export type AdapterKind =
  | 'text'
  | 'summarize'
  | 'image'
  | 'audio'
  | 'video'
  | '3dModel'
  | 'tts'
  | 'voice'
  | 'transcription'
  | 'embedding'
  | 'rerank'
  | 'evaluate'
  | 'world'
  | 'motion3d'
  | 'liveVideo'
  | 'liveTranscription'
  | 'files'
