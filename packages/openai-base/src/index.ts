export {
  makeStructuredOutputCompatible,
  makeStructuredOutputCompatibleWithMap,
  warnStrictFallback,
} from './utils/schema-converter'
export type {
  OpenAIBaseTextAdapterOptions,
  StrictRecordMap,
  StrictSchemaOptions,
  StructuredOutputCompatibility,
} from './utils/schema-converter'
export {
  buildChatCompletionsUsage,
  buildResponsesUsage,
  buildImagesUsage,
} from './usage'
export * from './tools/index'
export { OpenAIBaseChatCompletionsTextAdapter } from './adapters/chat-completions-text'
export {
  convertFunctionToolToChatCompletionsFormat,
  convertToolsToChatCompletionsFormat,
  type ChatCompletionFunctionTool,
} from './adapters/chat-completions-tool-converter'
export {
  OpenAIBaseResponsesTextAdapter,
  type OpenAIResponsesToolCallMetadata,
} from './adapters/responses-text'
export {
  convertFunctionToolToResponsesFormat,
  convertToolsToResponsesFormat,
  type ResponsesFunctionTool,
} from './adapters/responses-tool-converter'
export {
  createAzureOpenAIClient,
  createOpenAIClient,
  type ClientOptions,
  type OpenAIClientLike,
} from './client/index'
export { clientFor } from './utils/request-options'
