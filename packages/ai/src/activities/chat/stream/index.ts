/**
 * Stream Processing Module
 *
 * Unified stream processing for both server and client.
 */

// Core processor
export { StreamProcessor, createReplayStream } from './processor'
export { copyThinkingStepOf } from './message-updaters'
export type { StreamProcessorEvents, StreamProcessorOptions } from './processor'

// Strategies
export {
  ImmediateStrategy,
  PunctuationStrategy,
  BatchStrategy,
  WordBoundaryStrategy,
  SmoothStrategy,
  CompositeStrategy,
} from './strategies'
export type { SmoothStrategyOptions, TextSegmenter } from './strategies'

// JSON parser
export {
  PartialJSONParser,
  defaultJSONParser,
  parsePartialJSON,
} from './json-parser'
export type { JSONParser } from './json-parser'

// Types
export type {
  ChunkStrategy,
  ChunkRecording,
  InternalToolCallState,
  ProcessorResult,
  ProcessorState,
  ToolCallState,
  ToolResultState,
} from './types'
