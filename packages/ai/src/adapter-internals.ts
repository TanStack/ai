// NOTE: This module is exposed ONLY via the `@tanstack/ai/adapter-internals`
// subpath export. It gives provider adapter packages access to the internal
// logger plumbing without leaking those symbols to end users.

export type { ResolvedCategories } from './logger/internal-logger'
export {
  DEFAULT_REASONING_BUDGETS,
  reasoningBudget,
  resolveReasoning,
} from './reasoning'
export type { ModelReasoningCapability, ResolvedReasoning } from './reasoning'
export { InternalLogger } from './logger/internal-logger'
export type { Logger } from './logger/types'
export { resolveDebugOption } from './logger/resolve'
export {
  toRunErrorPayload,
  toRunErrorRawEvent,
  toRunErrorDetails,
  toRetryAfterMs,
} from './activities/error-payload'
export {
  getSandboxRuntime,
  provideSandboxRuntime,
  SandboxRuntimeCapability,
} from './activities/chat/middleware/sandbox-runtime'
export {
  getRunDisconnect,
  provideRunDisconnect,
  RunDisconnectCapability,
} from './activities/chat/middleware/run-disconnect'
export {
  getPendingTurn,
  PendingTurnCapability,
  providePendingTurn,
} from './activities/chat/middleware/pending-turn'
export {
  getGenericInterruptDefinitionRegistry,
  GenericInterruptDefinitionRegistryCapability,
  provideGenericInterruptDefinitionRegistry,
} from './activities/chat/middleware/generic-interrupts'
export type { GenericInterruptDefinitionRegistry } from './activities/chat/middleware/generic-interrupts'
export {
  createInterruptBinding,
  getInterruptRequestInput,
  rehydrateInterruptRequest,
} from './interrupt-definition'
export type {
  GenericInterruptRequest,
  InterruptDefinition,
} from './interrupt-definition'
export {
  applyActivityDeltaToRecords,
  applyActivitySnapshotToRecords,
  isActivityChunk,
  mergeActivityRecords,
} from './activities/chat/activity-records'
export {
  readInterruptBinding,
  validateInterruptResumeBatch,
} from './interrupt-resume'
export type { PendingInterruptResumeRecord } from './interrupt-resume'
export {
  assertUniqueToolNames,
  DuplicateToolNameError,
} from './activities/chat/tools/unique-tool-names'
export {
  appendOutputSchemaInstruction,
  parseJsonFromAssistantText,
} from './utilities/structured-output-text'
export {
  structuredOutputCompleteChunk,
  structuredOutputStartChunk,
} from './utilities/structured-output-events'
export {
  appMetadata,
  tanstackMetadata,
  tanstackOnlyMetadata,
} from './utilities/merge-metadata'
export { isSpecTopLevelKey } from './utilities/spec-event-keys'
export { REDACTED_THINKING_ID_PREFIX } from './utilities/reasoning-encrypted-value'
export {
  planMidConversationChanges,
  promptHash,
  splitMidConversationChanges,
} from './utilities/mid-conversation'
export {
  buildBlockOrder,
  orderedAssistantBlocks,
} from './utilities/block-order'
export type {
  BlockOrderEntry,
  OrderedAssistantBlock,
} from './utilities/block-order'
export { getComputerUseToolMetadata } from './tools/computer-use'
export type { ComputerUseToolMetadata } from './tools/computer-use'
export {
  transformMessagesForReplay,
  hashToolCallId,
} from './utilities/replay-messages'
export { toAnthropicOutputSchema } from './utilities/anthropic-output-schema'
export type {
  ReplayMessages,
  ReplayToolIdRule,
} from './utilities/replay-messages'
export { isApprovalReply } from './utilities/tool-result'
export { asStoredReplay, isStoredReplayChunk } from './utilities/stored-replay'
export {
  createRunRecord,
  updateRunRecord,
} from './activities/chat/middleware/run-store'
export {
  openLiveSocket,
  bytesToBase64,
} from './activities/transcriptionSession/socket'
export type {
  LiveSocket,
  LiveSocketOptions,
  WebSocketConstructor,
} from './activities/transcriptionSession/socket'
