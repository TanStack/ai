import { FinishReason, FunctionCallingConfigMode } from '../client/enums'
import {
  CONTEXT_OVERFLOW_CODE,
  EventType,
  fileReferenceFor,
  isFileSource,
  normalizeSystemPrompts,
} from '@tanstack/ai'
import {
  hashToolCallId,
  orderedAssistantBlocks,
  tanstackMetadata,
  toRunErrorDetails,
  toRunErrorRawEvent,
  transformMessagesForReplay,
} from '@tanstack/ai/adapter-internals'
import { BaseTextAdapter } from '@tanstack/ai/adapters'
import {
  GeminiComputerBlocked,
  portableComputer,
  computerArgs,
  computerReplay,
  needsConfirmation,
} from '../tools/portable-computer'
import { convertToolsToProviderFormat } from '../tools/tool-converter'
import { getGeminiProviderToolKind } from '../tools/gemini-provider-tool'
import { buildGeminiInteractionsUsage, buildGeminiUsage } from '../usage'
import { geminiThinkingConfig } from '../text/reasoning'
import {
  createGeminiClient,
  generateId,
  getGeminiApiKeyFromEnv,
  isGeminiContextOverflow,
} from '../utils'
import {
  GEMINI_COMBINED_TOOLS_AND_SCHEMA_MODELS,
  GEMINI_MODEL_INPUT_MODALITIES,
  GEMINI_MODEL_REASONING,
} from '../model-meta'
import type {
  GEMINI_MODELS,
  GeminiChatModelProviderOptionsByName,
  GeminiChatModelToolCapabilitiesByName,
  GeminiModelInputModalitiesByName,
  GeminiModelReasoningByName,
} from '../model-meta'
import type {
  StructuredOutputOptions,
  StructuredOutputResult,
} from '@tanstack/ai/adapters'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type {
  Content,
  FunctionCallingConfig,
  GenerateContentParameters,
  GenerateContentResponseUsageMetadata,
  GroundingMetadata,
  Part,
  VideoMetadata,
} from '@google/genai'
import type { GeminiClient, GeminiContentResponse } from '../client/index'
import type {
  ContentPart,
  Modality,
  ModelReasoning,
  ModelMessage,
  MessageSource,
  ToolCall,
  AdapterYieldChunk,
  ProviderExecutedToolSource,
  TextOptions,
  TokenUsage,
  ToolChoice,
} from '@tanstack/ai'
import type { ExternalTextProviderOptions } from '../text/text-provider-options'
import type {
  GeminiMessageMetadataByModality,
  GeminiToolCallMetadata,
  GeminiVideoMetadata,
  GeminiVideoProcessing,
} from '../message-types'
import type { GeminiClientConfig } from '../utils/client'

/**
 * Fallback MIME types for URL-sourced media parts that don't specify one.
 */
/**
 * Replay for the selected Google API, for this request only. Gemini 3, Claude,
 * and gpt-oss models need a tool call ID, so another model's IDs are rewritten.
 */
export function prepareGeminiMessagesForReplay(
  messages: Array<ModelMessage>,
  target: MessageSource,
): Array<ModelMessage> {
  const model = target.model.toLowerCase()
  const major = model.match(/^gemini(?:-live)?-(\d+)/)?.[1]
  const requiresId =
    model.startsWith('claude-') ||
    model.startsWith('gpt-oss-') ||
    (major !== undefined && Number(major) >= 3)
  return transformMessagesForReplay(
    messages,
    target,
    requiresId
      ? (id, { attempt }) => {
          const normalized = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
          if (attempt === 0) return normalized
          const suffix = `_${hashToolCallId(`${id}:${attempt}`)}`
          return `${normalized.slice(0, 64 - suffix.length)}${suffix}`
        }
      : undefined,
  ).messages
}

/** Add the source of this call to a chunk, errors included. */
export function withGeminiSource(
  chunk: AdapterYieldChunk,
  source: MessageSource,
): AdapterYieldChunk {
  return {
    ...chunk,
    metadata: {
      ...chunk.metadata,
      tanstack: { ...tanstackMetadata(chunk), source },
    },
  }
}

// Finish reasons where Gemini withheld or cut the answer for a content filter.
// A filtered stop is a normal finish with `content_filter`; only MAX_TOKENS
// ends the run as an error.
const CONTENT_FILTER_REASONS = new Set<FinishReason>([
  FinishReason.SAFETY,
  FinishReason.RECITATION,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
  FinishReason.IMAGE_SAFETY,
  FinishReason.IMAGE_PROHIBITED_CONTENT,
  FinishReason.IMAGE_RECITATION,
])

// Finish reasons where Gemini ended the turn without a usable answer (a
// function call it could not form, or an unsupported language). Ending these
// as a normal `stop` would make an agent loop stop silently with no output or
// tool call, so they end the run with a RUN_ERROR. OTHER stays a normal stop.
const ABNORMAL_FINISH_REASONS = new Map<FinishReason, [string, string]>([
  [
    FinishReason.MALFORMED_FUNCTION_CALL,
    [
      'malformed_function_call',
      'The model produced a malformed function call (finishReason MALFORMED_FUNCTION_CALL).',
    ],
  ],
  [
    FinishReason.LANGUAGE,
    [
      'language',
      'The model stopped because the response used an unsupported language (finishReason LANGUAGE).',
    ],
  ],
])

const DEFAULT_MEDIA_MIME_TYPES = {
  image: 'image/jpeg',
  audio: 'audio/mp3',
  video: 'video/mp4',
  document: 'application/pdf',
} as const

function getGroundingSources(
  metadata: GroundingMetadata,
): Array<ProviderExecutedToolSource> {
  const sources = new Map<string, ProviderExecutedToolSource>()
  for (const chunk of metadata.groundingChunks ?? []) {
    const url = chunk.web?.uri
    if (!url) continue
    const existing = sources.get(url)
    if (existing) {
      if (!existing.title && chunk.web?.title) existing.title = chunk.web.title
      continue
    }
    sources.set(url, {
      url,
      ...(chunk.web?.title ? { title: chunk.web.title } : {}),
    })
  }
  return [...sources.values()]
}

/** A part of a built-in tool run, which Gemini needs back unchanged. */
function isServerPart(part: Part): boolean {
  return Boolean(
    part.toolCall ||
    part.toolResponse ||
    part.executableCode ||
    part.codeExecutionResult,
  )
}

/** The tool name of a built-in tool part, when the part names its tool. */
function serverToolName(part: Part): string | undefined {
  if (part.executableCode || part.codeExecutionResult) return 'code_execution'
  const type = (part.toolCall ?? part.toolResponse)?.toolType
  if (!type || type === 'TOOL_TYPE_UNSPECIFIED') return undefined
  return type.startsWith('GOOGLE_SEARCH') ? 'google_search' : type.toLowerCase()
}

/** Maps `chat({ toolChoice })` to the Gemini function calling config. */
function toGeminiFunctionCallingConfig(
  choice: ToolChoice,
): FunctionCallingConfig {
  if (choice === 'auto') return { mode: FunctionCallingConfigMode.AUTO }
  if (choice === 'none') return { mode: FunctionCallingConfigMode.NONE }
  if (choice === 'required') return { mode: FunctionCallingConfigMode.ANY }
  return {
    mode: FunctionCallingConfigMode.ANY,
    allowedFunctionNames: [choice.name],
  }
}

/**
 * Content block shape for an Interactions API `input` step. The installed
 * @google/genai types predate the video `processing` field, so we model the
 * subset we emit and cast at the call site.
 */
type InteractionContent =
  | { type: 'text'; text: string }
  | {
      type: 'video'
      uri?: string
      data?: string
      mime_type?: string
      processing?: GeminiVideoProcessing
    }
  | {
      type: 'image' | 'audio' | 'document'
      uri?: string
      data?: string
      mime_type?: string
    }

export type InteractionStep =
  | {
      type: 'user_input' | 'model_output'
      content: Array<InteractionContent>
    }
  | {
      type: 'thought'
      signature?: string
      summary: Array<{ type: 'text'; text: string }>
    }
  | {
      type: 'function_call'
      id: string
      name: string
      arguments: Record<string, unknown>
    }
  | {
      type: 'function_result'
      call_id: string
      name?: string
      is_error?: boolean
      result: string | Array<InteractionContent>
    }

/** True when any message carries a video part requesting agentic processing. */
function hasAgenticVideo(messages: Array<ModelMessage>): boolean {
  return messages.some(
    (msg) =>
      Array.isArray(msg.content) &&
      msg.content.some(
        (part) =>
          part.type === 'video' &&
          (part.metadata as GeminiVideoMetadata | undefined)?.processing ===
            'agentic',
      ),
  )
}

/** Convert a single content part to an Interactions API content block. */
function contentPartToInteraction(part: ContentPart): InteractionContent {
  if (part.type === 'text') {
    return { type: 'text', text: part.content }
  }

  const source = part.source
  const mimeType =
    source.type === 'data'
      ? source.mimeType
      : (source.mimeType ?? DEFAULT_MEDIA_MIME_TYPES[part.type])
  // A Gemini Files API handle maps to the `uri` field, same as a public URL;
  // `fileReferenceFor` throws when another provider issued it.
  const base = isFileSource(source)
    ? { uri: fileReferenceFor(source, 'gemini'), mime_type: mimeType }
    : source.type === 'data'
      ? { data: source.value, mime_type: mimeType }
      : { uri: source.value, mime_type: mimeType }

  if (part.type === 'video') {
    const processing = (part.metadata as GeminiVideoMetadata | undefined)
      ?.processing
    return { type: 'video', ...base, ...(processing && { processing }) }
  }
  return { type: part.type, ...base }
}

/**
 * Build the Interactions API `input` from chat messages. Each user/assistant
 * message becomes a `user_input` / `model_output` step wrapping its content
 * blocks — the wrapping the Python SDK performs implicitly but the JS SDK
 * does not. Calls and results use the SDK's matching function steps.
 */
export function buildInteractionsInput(
  messages: Array<ModelMessage>,
): Array<InteractionStep> {
  const steps: Array<InteractionStep> = []
  const names = new Map(
    messages.flatMap((message) =>
      (message.toolCalls ?? []).map(
        (call) => [call.id, call.function.name] as const,
      ),
    ),
  )
  for (const msg of messages) {
    if (msg.role === 'tool') {
      if (!msg.toolCallId) continue
      const result = Array.isArray(msg.content)
        ? msg.content.map((part) => {
            if (part.type !== 'text' && part.type !== 'image')
              throw new Error(
                `Gemini Interactions function results do not support ${part.type} content`,
              )
            return contentPartToInteraction(part)
          })
        : (msg.content ?? '')
      const name = names.get(msg.toolCallId)
      steps.push({
        type: 'function_result',
        call_id: msg.toolCallId,
        ...(name && { name }),
        ...(msg.error !== undefined && { is_error: true }),
        result,
      })
      continue
    }
    const stepType = msg.role === 'assistant' ? 'model_output' : 'user_input'
    const content: Array<InteractionContent> = []
    const flush = () => {
      if (content.length)
        steps.push({ type: stepType, content: content.splice(0) })
    }
    const thought = (
      thinking: NonNullable<ModelMessage['thinking']>[number],
    ) => {
      flush()
      steps.push({
        type: 'thought',
        ...(thinking.signature && { signature: thinking.signature }),
        summary: thinking.content
          ? [{ type: 'text', text: thinking.content }]
          : [],
      })
    }
    const call = (toolCall: ToolCall) => {
      const metadata = toolCall.metadata as GeminiToolCallMetadata | undefined
      if (metadata?.providerExecuted) return
      flush()
      const signature = metadata?.thoughtSignature
      if (typeof signature === 'string' && signature)
        steps.push({ type: 'thought', signature, summary: [] })
      // Malformed JSON stays in the history next to its tool error, so it
      // goes out as `{}`.
      let args: unknown = {}
      try {
        args = JSON.parse(toolCall.function.arguments || '{}')
      } catch {}
      if (typeof args !== 'object' || args === null || Array.isArray(args))
        throw new Error(
          `Gemini Interactions function ${toolCall.function.name} requires object arguments`,
        )
      steps.push({
        type: 'function_call',
        id: toolCall.id,
        name: toolCall.function.name,
        arguments: { ...args },
      })
    }
    const ordered =
      msg.role === 'assistant' ? orderedAssistantBlocks(msg) : undefined
    if (ordered) {
      for (const block of ordered) {
        if (block.type === 'thinking') thought(block.thinking)
        else if (block.type === 'text')
          content.push({ type: 'text', text: block.text })
        else call(block.toolCall)
      }
      flush()
      continue
    }
    for (const thinking of msg.thinking ?? []) {
      if (thinking.content || thinking.signature) thought(thinking)
    }
    if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        content.push(contentPartToInteraction(part))
      }
    } else if (msg.content) {
      content.push({ type: 'text', text: msg.content })
    }
    flush()
    for (const toolCall of msg.toolCalls ?? []) call(toolCall)
  }
  return steps
}

/**
 * Configuration for Gemini text adapter
 */
export interface GeminiTextConfig<
  TModel extends string = string,
> extends GeminiClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: ResolveProviderOptions<TModel>
}

/**
 * Gemini-specific provider options for text/chat
 */
export type GeminiTextProviderOptions = ExternalTextProviderOptions

// ===========================
// Type Resolution Helpers
// ===========================

/**
 * Resolve provider options for a specific model.
 * If the model has explicit options in the map, use those; otherwise use base options.
 */
type ResolveProviderOptions<TModel extends string> =
  TModel extends keyof GeminiChatModelProviderOptionsByName
    ? GeminiChatModelProviderOptionsByName[TModel]
    : GeminiTextProviderOptions

/**
 * Resolve input modalities for a specific model.
 * If the model has explicit modalities in the map, use those; otherwise use all modalities.
 */
type ResolveInputModalities<TModel extends string> =
  TModel extends keyof GeminiModelInputModalitiesByName
    ? GeminiModelInputModalitiesByName[TModel]
    : readonly ['text', 'image', 'audio', 'video', 'document']

/**
 * Resolve tool capabilities for a specific model.
 * If the model has explicit tools in the map, use those; otherwise use empty tuple.
 */
/** The reasoning levels of a model, for `chat({ reasoning })`. `never`: none. */
type ResolveReasoning<TModel extends string> =
  TModel extends keyof GeminiModelReasoningByName
    ? GeminiModelReasoningByName[TModel]
    : never

type ResolveToolCapabilities<TModel extends string> =
  TModel extends keyof GeminiChatModelToolCapabilitiesByName
    ? 'computer_use' extends GeminiChatModelToolCapabilitiesByName[TModel][number]
      ? ReadonlyArray<
          GeminiChatModelToolCapabilitiesByName[TModel][number] | 'computer'
        >
      : GeminiChatModelToolCapabilitiesByName[TModel]
    : readonly []

// ===========================
// Adapter Implementation
// ===========================

/**
 * Gemini Text (Chat) Adapter
 *
 * Tree-shakeable adapter for Gemini chat/text completion functionality.
 * Import only what you need for smaller bundle sizes.
 */
export class GeminiTextAdapter<
  TModel extends (typeof GEMINI_MODELS)[number],
  TProviderOptions extends Record<string, any> = ResolveProviderOptions<TModel>,
  TInputModalities extends ReadonlyArray<Modality> =
    ResolveInputModalities<TModel>,
  TToolCapabilities extends ReadonlyArray<string> =
    ResolveToolCapabilities<TModel>,
> extends BaseTextAdapter<
  TModel,
  TProviderOptions,
  TInputModalities,
  GeminiMessageMetadataByModality,
  TToolCapabilities,
  GeminiToolCallMetadata,
  never,
  ResolveReasoning<TModel>
> {
  override readonly kind = 'text' as const
  readonly name = 'gemini' as const
  override readonly provider: string
  override readonly api: string
  // Consumes Gemini Files API references (geminiFiles()) as fileData.fileUri.
  override readonly supportsFileSources = true
  override readonly inputModalities = GEMINI_MODEL_INPUT_MODALITIES[this.model]
  // Only unlisted models can supply their own reasoning levels.
  '~customReasoning': ModelReasoning | undefined = this.inputModalities
    ? false
    : undefined

  private readonly client: GeminiClient

  constructor(
    { defaultModelOptions, ...config }: GeminiTextConfig<TModel>,
    model: TModel,
  ) {
    // ponytail: the factories pin TProviderOptions to the per-model options,
    // so the defaults have that type. TS cannot see it for a free generic.
    super(
      {
        defaultModelOptions: defaultModelOptions as
          | TProviderOptions
          | undefined,
      },
      model,
    )
    this.provider =
      config.vertexai === true || config.enterprise === true
        ? 'google-vertex'
        : 'google'
    this.api =
      this.provider === 'google-vertex'
        ? 'google-vertex'
        : 'google-generative-ai'
    this.client = createGeminiClient(config)
  }

  async *chatStream(
    options: TextOptions<GeminiTextProviderOptions>,
  ): AsyncIterable<AdapterYieldChunk> {
    const source = {
      provider: this.provider,
      api: hasAgenticVideo(options.messages) ? 'google-interactions' : this.api,
      model: options.model,
    }
    for await (const chunk of this.chatStreamRequest(options))
      yield withGeminiSource(chunk, source)
  }

  private async *chatStreamRequest(
    options: TextOptions<GeminiTextProviderOptions>,
  ): AsyncIterable<AdapterYieldChunk> {
    // Agentic video understanding is only exposed through the Interactions API,
    // not generateContent. Detect it and take that path instead.
    if (hasAgenticVideo(options.messages)) {
      yield* this.interactionsStream(options)
      return
    }

    const mappedOptions = this.mapCommonOptionsToGemini(options)
    const { logger } = options
    const seen: StreamUsageSeen = {}

    try {
      logger.request(
        `activity=chat provider=gemini model=${this.model} messages=${options.messages.length} tools=${options.tools?.length ?? 0} stream=true`,
        { provider: 'gemini', model: this.model },
      )
      const result =
        await this.client.models.generateContentStream(mappedOptions)

      yield* this.processStreamChunks(result, options, logger, seen)
    } catch (error) {
      const overflow = isGeminiContextOverflow(error)
      const rawEvent = toRunErrorRawEvent(error)
      // A RUN_FINISHED that was already sent reported this usage.
      const usage = seen.reported
        ? undefined
        : buildGeminiUsage(seen.usageMetadata)
      logger.errors('gemini.chatStream fatal', {
        error,
        source: 'gemini.chatStream',
      })
      yield {
        type: EventType.RUN_ERROR,
        model: options.model,
        timestamp: Date.now(),
        message:
          error instanceof Error
            ? error.message
            : 'An unknown error occurred during the chat stream.',
        ...(overflow && { code: CONTEXT_OVERFLOW_CODE }),
        // Forward the provider's structured error body when present (see
        // toRunErrorRawEvent); omitted otherwise.
        ...(rawEvent !== undefined && { rawEvent }),
        ...(usage && { usage }),
        ...toRunErrorDetails(error),
        error: {
          message:
            error instanceof Error
              ? error.message
              : 'An unknown error occurred during the chat stream.',
          ...(overflow && { code: CONTEXT_OVERFLOW_CODE }),
        },
      }
    }
  }

  /**
   * Agentic video-understanding path via the Interactions API.
   *
   * The Interactions API (unlike `generateContent`) requires message parts to
   * be wrapped in `user_input` / `model_output` steps, and it accepts the
   * `processing: 'agentic'` video flag. This is a non-streaming call whose
   * single text result is re-emitted as AG-UI stream chunks.
   */
  private async *interactionsStream(
    options: TextOptions<GeminiTextProviderOptions>,
  ): AsyncIterable<AdapterYieldChunk> {
    const model = options.model
    const { logger } = options
    const runId = options.runId ?? generateId(this.name)
    const threadId = options.threadId
    const messageId = generateId(this.name)

    try {
      logger.request(
        `activity=chat provider=gemini model=${model} messages=${options.messages.length} mode=interactions-agentic-video`,
        { provider: 'gemini', model },
      )

      const normalizedPrompts = normalizeSystemPrompts(options.systemPrompts)
      const systemInstruction =
        normalizedPrompts.length > 0
          ? normalizedPrompts.map((p) => p.content).join('\n')
          : undefined

      const input = buildInteractionsInput(
        prepareGeminiMessagesForReplay(options.messages, {
          provider: this.provider,
          api: 'google-interactions',
          model,
        }),
      )

      // The installed @google/genai (2.10.0) Interactions `VideoContent` type
      // predates the `processing` field, so the structurally-built input is
      // cast at the call boundary. The SDK forwards it to the wire unchanged.
      const interaction = await this.client.interactions.create(
        {
          model,
          ...(systemInstruction !== undefined && {
            system_instruction: systemInstruction,
          }),
          input: input as never,
        },
        { signal: options.request?.signal },
      )

      const usage = buildGeminiInteractionsUsage(interaction.usage)

      // Only `completed` and `incomplete` (truncated) carry a result. Report
      // every other status as an error, not as a successful `stop`.
      if (
        interaction.status !== 'completed' &&
        interaction.status !== 'incomplete'
      ) {
        const message = `Gemini Interactions ${interaction.status}: the interaction ended without a usable response.`
        logger.errors('gemini.interactionsStream non-success status', {
          source: 'gemini.interactionsStream',
          status: interaction.status,
          interactionId: interaction.id,
          usage,
        })
        yield structuredStreamError(options, message, interaction.status, usage)
        return
      }

      const text = interaction.output_text ?? ''
      const responseMetadata = {
        tanstack: {
          ...(interaction.id && { responseId: interaction.id }),
          ...(interaction.model && { model: interaction.model }),
        },
      }

      yield {
        type: EventType.RUN_STARTED,
        metadata: responseMetadata,
        runId,
        threadId,
        model,
        timestamp: Date.now(),
        parentRunId: options.parentRunId,
      }
      yield {
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        model,
        timestamp: Date.now(),
        role: 'assistant',
      }
      if (text) {
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          model,
          timestamp: Date.now(),
          delta: text,
          content: text,
        }
      }
      yield {
        type: EventType.TEXT_MESSAGE_END,
        messageId,
        model,
        timestamp: Date.now(),
      }
      yield {
        type: EventType.RUN_FINISHED,
        metadata: responseMetadata,
        runId,
        threadId,
        model,
        timestamp: Date.now(),
        finishReason: interaction.status === 'incomplete' ? 'length' : 'stop',
        ...(usage && { usage }),
      }
    } catch (error) {
      const overflow = isGeminiContextOverflow(error)
      const rawEvent = toRunErrorRawEvent(error)
      logger.errors('gemini.interactionsStream fatal', {
        error,
        source: 'gemini.interactionsStream',
      })
      yield {
        type: EventType.RUN_ERROR,
        model,
        timestamp: Date.now(),
        message:
          error instanceof Error
            ? error.message
            : 'An unknown error occurred during the chat stream.',
        ...(overflow && { code: CONTEXT_OVERFLOW_CODE }),
        ...(rawEvent !== undefined && { rawEvent }),
        ...toRunErrorDetails(error),
        error: {
          message:
            error instanceof Error
              ? error.message
              : 'An unknown error occurred during the chat stream.',
          ...(overflow && { code: CONTEXT_OVERFLOW_CODE }),
        },
      }
    }
  }

  /**
   * Generate structured output using Gemini's native JSON response format.
   * Uses responseMimeType: 'application/json' and responseSchema for structured output.
   * The outputSchema is already JSON Schema (converted in the ai layer).
   */
  async structuredOutput(
    options: StructuredOutputOptions<GeminiTextProviderOptions>,
  ): Promise<StructuredOutputResult<unknown>> {
    const { chatOptions, outputSchema } = options
    const { logger } = chatOptions

    const mappedOptions = this.mapCommonOptionsToGemini(chatOptions)
    let usage: TokenUsage | undefined

    try {
      logger.request(
        `activity=chat provider=gemini model=${this.model} messages=${chatOptions.messages.length} tools=${chatOptions.tools?.length ?? 0} stream=false`,
        { provider: 'gemini', model: this.model },
      )
      // Add structured output configuration
      const result = await this.client.models.generateContent({
        ...mappedOptions,
        config: {
          ...mappedOptions.config,
          responseMimeType: 'application/json',
          responseSchema: outputSchema,
        },
      })
      usage = buildGeminiUsage(result.usageMetadata)

      // A response cut off at the output cap is a truncated JSON document;
      // report it before the parse error (issue #1426).
      const finishReason = result.candidates?.[0]?.finishReason
      if (finishReason === FinishReason.MAX_TOKENS) {
        throw new Error(
          'gemini.structuredOutput: the response was cut off because the maximum token limit was reached (finishReason=MAX_TOKENS); raise modelOptions.maxOutputTokens',
        )
      }
      // A filtered candidate has no usable JSON; report the filter before
      // the parse error.
      if (finishReason && CONTENT_FILTER_REASONS.has(finishReason)) {
        throw new Error(
          `gemini.structuredOutput: the response was stopped by a content filter (finishReason=${finishReason})`,
        )
      }

      // Extract text content from the response
      const rawText = this.extractTextFromResponse(result)

      // Parse the JSON response
      let parsed: unknown
      try {
        parsed = JSON.parse(rawText)
      } catch {
        throw new Error(jsonContentParseError(rawText, 'structured output'))
      }

      return {
        data: parsed,
        rawText,
        ...(result.responseId && { responseId: result.responseId }),
        ...(result.modelVersion && { model: result.modelVersion }),
        usage,
      }
    } catch (error) {
      logger.errors('gemini.structuredOutput fatal', {
        error,
        source: 'gemini.structuredOutput',
      })
      // The provider already billed the tokens, so the caller still gets them.
      const failure =
        error instanceof Error
          ? error
          : new Error(
              'An unknown error occurred during structured output generation.',
              { cause: error },
            )
      throw usage ? Object.assign(failure, { usage }) : failure
    }
  }

  /**
   * Stream schema-constrained JSON from Gemini natively.
   *
   * `chat({ outputSchema, stream: true })` calls this when the adapter
   * implements it. Without it, the engine buffers `structuredOutput()` and
   * emits one synthetic delta.
   */
  async *structuredOutputStream(
    options: StructuredOutputOptions<GeminiTextProviderOptions>,
  ): AsyncIterable<AdapterYieldChunk> {
    const source = {
      provider: this.provider,
      api: this.api,
      model: options.chatOptions.model,
    }
    for await (const chunk of this.structuredOutputRequestStream(options))
      yield withGeminiSource(chunk, source)
  }

  private async *structuredOutputRequestStream(
    options: StructuredOutputOptions<GeminiTextProviderOptions>,
  ): AsyncIterable<AdapterYieldChunk> {
    const { chatOptions: requestedChatOptions, outputSchema } = options
    const chatOptions = {
      ...requestedChatOptions,
      runId: requestedChatOptions.runId ?? generateId(this.name),
    }
    const mappedOptions = this.mapCommonOptionsToGemini(chatOptions)
    const seen: StreamUsageSeen = {}
    // Set once a RUN_ERROR went out. It carried the usage already.
    let failed = false

    try {
      chatOptions.logger.request(
        `activity=structuredOutputStream provider=gemini model=${this.model} messages=${chatOptions.messages.length}`,
        { provider: 'gemini', model: this.model },
      )
      const result = await this.client.models.generateContentStream({
        ...mappedOptions,
        config: {
          ...mappedOptions.config,
          responseMimeType: 'application/json',
          responseSchema: outputSchema,
        },
      })

      let rawText = ''
      let finished:
        | Extract<AdapterYieldChunk, { type: typeof EventType.RUN_FINISHED }>
        | undefined
      for await (const chunk of this.processStreamChunks(
        result,
        chatOptions,
        chatOptions.logger,
        seen,
      )) {
        if (chunk.type === EventType.TEXT_MESSAGE_CONTENT) {
          rawText += chunk.delta
        }
        if (chunk.type === EventType.RUN_ERROR) failed = true
        if (chunk.type === EventType.RUN_FINISHED) {
          finished = chunk
        } else {
          yield chunk
        }
      }

      if (failed) return
      if (!finished) {
        yield structuredStreamError(
          chatOptions,
          'Gemini structured-output stream ended without a terminal event',
          'truncated-stream',
          buildGeminiUsage(seen.usageMetadata),
        )
        return
      }
      if (finished.finishReason === 'content_filter') {
        yield {
          ...structuredStreamError(
            chatOptions,
            'Gemini structured-output stream was stopped by a content filter',
            'content_filter',
            finished.usage,
          ),
          metadata: finished.metadata,
        }
        return
      }
      if (!rawText) {
        yield structuredStreamError(
          chatOptions,
          'Gemini structured-output stream contained no content',
          'empty-response',
          finished.usage,
        )
        return
      }

      let object: unknown
      try {
        object = JSON.parse(rawText)
      } catch {
        yield structuredStreamError(
          chatOptions,
          jsonContentParseError(rawText, 'Gemini structured-output stream'),
          'parse-error',
          finished.usage,
        )
        return
      }

      yield {
        type: EventType.CUSTOM,
        name: 'structured-output.complete',
        value: { object, raw: rawText },
        model: chatOptions.model,
        timestamp: Date.now(),
      }
      yield { ...finished, timestamp: Date.now() }
    } catch (error) {
      const rawEvent = toRunErrorRawEvent(error)
      const message =
        error instanceof Error
          ? error.message
          : 'An unknown error occurred during structured output streaming.'
      chatOptions.logger.errors('gemini.structuredOutputStream fatal', {
        error,
        source: 'gemini.structuredOutputStream',
      })
      yield {
        ...structuredStreamError(
          chatOptions,
          message,
          'provider-error',
          failed ? undefined : buildGeminiUsage(seen.usageMetadata),
        ),
        ...(rawEvent !== undefined && { rawEvent }),
        ...toRunErrorDetails(error),
      }
    }
  }

  /**
   * Extract text content from a non-streaming response
   */
  private extractTextFromResponse(response: GeminiContentResponse): string {
    let textContent = ''

    if (response.candidates?.[0]?.content?.parts) {
      for (const part of response.candidates[0].content.parts) {
        if (part.text) {
          textContent += part.text
        }
      }
    }

    return textContent
  }

  private async *processStreamChunks(
    result: AsyncGenerator<GeminiContentResponse, unknown, unknown>,
    options: TextOptions<GeminiTextProviderOptions>,
    logger: InternalLogger,
    seen: StreamUsageSeen = {},
  ): AsyncIterable<AdapterYieldChunk> {
    const model = options.model
    let responseId: string | undefined
    let blockReason: string | undefined
    let sawFinishReason = false
    let reportedModel: string | undefined
    let accumulatedContent = ''
    const computer = portableComputer(options.tools)
    const toolCallMap = new Map<
      string,
      {
        name: string
        args: string
        index: number
        started: boolean
        computerAction?: string
        thoughtSignature?: string
        /** Set once a blocked computer call has emitted its error end. */
        blocked?: string
      }
    >()
    let nextToolIndex = 0

    function* blockedComputerEnd(
      toolCallId: string,
      toolCallData: { name: string; args: string; blocked?: string },
      message: string,
    ): Generator<AdapterYieldChunk> {
      if (toolCallData.blocked) return
      toolCallData.blocked = message
      yield {
        type: EventType.TOOL_CALL_END,
        toolCallId,
        toolCallName: toolCallData.name,
        model,
        timestamp: Date.now(),
        args: toolCallData.args,
        result: JSON.stringify({ error: message }),
        state: 'output-error',
      }
    }

    const emitToolCallEnds = function* (): Generator<AdapterYieldChunk> {
      for (const [toolCallId, toolCallData] of toolCallMap.entries()) {
        // Malformed JSON sends no `input`, so core reports the error from
        // the raw `args`.
        if (toolCallData.blocked) continue
        let args: string
        try {
          args = computerArgs(toolCallData.computerAction, toolCallData.args)
        } catch (error) {
          if (!(error instanceof GeminiComputerBlocked)) throw error
          yield* blockedComputerEnd(toolCallId, toolCallData, error.message)
          continue
        }
        let parsedInput: unknown
        try {
          const parsed = JSON.parse(args)
          parsedInput = parsed && typeof parsed === 'object' ? parsed : {}
        } catch {
          // Keep `parsedInput` undefined for the tool error.
        }

        yield {
          type: EventType.TOOL_CALL_END,
          toolCallId,
          toolCallName: toolCallData.name,
          model,
          timestamp: Date.now(),
          args,
          ...(parsedInput !== undefined && { input: parsedInput }),
        }
      }
    }

    // AG-UI lifecycle tracking
    const runId = options.runId ?? generateId(this.name)
    const threadId = options.threadId
    const messageId = generateId(this.name)
    let reasoningMessageId: string | null = null
    let hasEmittedRunStarted = false
    let hasEmittedTextMessageStart = false
    let hasTextInSegment = false
    let groundingMetadata: GroundingMetadata | undefined
    let groundingCallEmitted = false
    // Gemini needs a step's built-in tool parts back only when the step can
    // also call a function tool.
    const keepServerParts =
      options.tools?.some(
        (tool) => getGeminiProviderToolKind(tool) === undefined,
      ) ?? false
    const serverParts: Array<{
      part: Part
      afterCallId?: string
      afterText?: true
    }> = []
    let lastCallId: string | undefined
    let textSinceCall = false
    const adapterName = this.name

    const closeReasoning = function* (): Generator<AdapterYieldChunk> {
      if (!reasoningMessageId) return
      const id = reasoningMessageId
      reasoningMessageId = null
      yield {
        type: EventType.REASONING_MESSAGE_END,
        messageId: id,
        model,
        timestamp: Date.now(),
      }
      yield {
        type: EventType.REASONING_END,
        messageId: id,
        model,
        timestamp: Date.now(),
      }
    }

    const closeOpenMessages = function* (): Generator<AdapterYieldChunk> {
      yield* closeReasoning()
      hasTextInSegment = false
      if (hasEmittedTextMessageStart) {
        hasEmittedTextMessageStart = false
        yield {
          type: EventType.TEXT_MESSAGE_END,
          messageId,
          model,
          timestamp: Date.now(),
        }
      }
    }

    const emitGroundingToolCall = function* (): Generator<AdapterYieldChunk> {
      if (groundingCallEmitted) return
      const sources = groundingMetadata
        ? getGroundingSources(groundingMetadata)
        : []
      const hasGoogleSearchEvidence =
        sources.length > 0 ||
        (groundingMetadata?.webSearchQueries?.length ?? 0) > 0 ||
        groundingMetadata?.searchEntryPoint !== undefined
      if (!hasGoogleSearchEvidence && serverParts.length === 0) return

      groundingCallEmitted = true
      const toolCallId = generateId(adapterName)
      const toolCallName =
        (!hasGoogleSearchEvidence &&
          (serverParts
            .map(({ part }) => serverToolName(part))
            .find((name) => name !== undefined) ??
            options.tools?.find(
              (tool) => getGeminiProviderToolKind(tool) !== undefined,
            )?.name)) ||
        'google_search'
      const metadata: GeminiToolCallMetadata = {
        providerExecuted: true,
        sources,
        gemini: {
          ...(groundingMetadata && { groundingMetadata }),
          ...(serverParts.length > 0 && { serverParts }),
        },
      }
      yield {
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName,
        parentMessageId: messageId,
        model,
        timestamp: Date.now(),
        index: toolCallMap.size,
        metadata,
      }
      yield {
        type: EventType.TOOL_CALL_END,
        toolCallId,
        toolCallName,
        model,
        timestamp: Date.now(),
        input: {
          ...(groundingMetadata?.webSearchQueries && {
            queries: groundingMetadata.webSearchQueries,
          }),
        },
      }
    }

    for await (const chunk of result) {
      if (chunk.responseId) responseId = chunk.responseId
      if (chunk.modelVersion) reportedModel = chunk.modelVersion
      // usageMetadata is cumulative, so the last one is the billed total.
      if (chunk.usageMetadata) seen.usageMetadata = chunk.usageMetadata
      if (chunk.promptFeedback?.blockReason) {
        blockReason = chunk.promptFeedback.blockReason
      }
      logger.provider(`provider=gemini`, { chunk })
      // Emit RUN_STARTED on first chunk
      if (!hasEmittedRunStarted) {
        hasEmittedRunStarted = true
        yield {
          type: EventType.RUN_STARTED,
          metadata: {
            tanstack: {
              ...(responseId && { responseId }),
              ...(reportedModel && { model: reportedModel }),
            },
          },
          runId,
          threadId,
          model,
          timestamp: Date.now(),
          parentRunId: options.parentRunId,
        }
      }

      if (chunk.candidates?.[0]?.groundingMetadata) {
        groundingMetadata = chunk.candidates[0].groundingMetadata
      }

      if (chunk.candidates?.[0]?.content?.parts) {
        const parts = chunk.candidates[0].content.parts

        for (const part of parts) {
          if (isServerPart(part)) {
            hasTextInSegment = false
            if (keepServerParts) {
              serverParts.push({
                part,
                ...(lastCallId !== undefined && { afterCallId: lastCallId }),
                ...(textSinceCall && { afterText: true }),
              })
            }
          }
          if (part.text?.trim() && !part.thought) textSinceCall = true

          if (part.text) {
            if (part.thought) {
              // Emit REASONING start events on first thinking content
              if (!reasoningMessageId) {
                reasoningMessageId = generateId(this.name)

                // Spec REASONING events
                yield {
                  type: EventType.REASONING_START,
                  messageId: reasoningMessageId,
                  model,
                  timestamp: Date.now(),
                }
                yield {
                  type: EventType.REASONING_MESSAGE_START,
                  messageId: reasoningMessageId,
                  role: 'reasoning' as const,
                  model,
                  timestamp: Date.now(),
                }
              }

              // Spec REASONING content event
              yield {
                type: EventType.REASONING_MESSAGE_CONTENT,
                messageId: reasoningMessageId,
                delta: part.text,
                model,
                timestamp: Date.now(),
              }
            } else if (hasTextInSegment || part.text.trim()) {
              hasTextInSegment = true
              // Close reasoning before text starts
              yield* closeReasoning()

              // Leading whitespace-only parts (e.g. "\n" during auto-continuation) are skipped above
              // Emit TEXT_MESSAGE_START on first text content
              if (!hasEmittedTextMessageStart) {
                hasEmittedTextMessageStart = true
                yield {
                  type: EventType.TEXT_MESSAGE_START,
                  messageId,
                  model,
                  timestamp: Date.now(),
                  role: 'assistant',
                }
              }

              accumulatedContent += part.text
              yield {
                type: EventType.TEXT_MESSAGE_CONTENT,
                messageId,
                model,
                timestamp: Date.now(),
                delta: part.text,
                content: accumulatedContent,
              }
            }
          }

          const functionCall = part.functionCall
          if (functionCall) {
            const toolCallId =
              functionCall.id ||
              `${functionCall.name}_${Date.now()}_${nextToolIndex}`
            const functionArgs = functionCall.args || {}
            lastCallId = toolCallId
            textSinceCall = false
            hasTextInSegment = false

            // Gemini emits thoughtSignature as a Part-level sibling of
            // functionCall (per @google/genai Part type), not nested inside
            // functionCall itself.
            const partThoughtSignature = part.thoughtSignature || undefined

            let toolCallData = toolCallMap.get(toolCallId)
            if (!toolCallData) {
              const name = functionCall.name || ''
              if (computer && name === computer.tool.name)
                throw new Error('Gemini must call a named computer action.')
              toolCallData = {
                ...(computer?.names.has(name)
                  ? { name: computer.tool.name, computerAction: name }
                  : { name }),
                args:
                  typeof functionArgs === 'string'
                    ? functionArgs
                    : JSON.stringify(functionArgs),
                index: nextToolIndex++,
                started: false,
                // Only set thoughtSignature when present — under EOPT, the
                // optional field cannot accept an explicit `undefined`.
                ...(partThoughtSignature !== undefined && {
                  thoughtSignature: partThoughtSignature,
                }),
              }
              toolCallMap.set(toolCallId, toolCallData)
            } else {
              if (!toolCallData.thoughtSignature && partThoughtSignature) {
                toolCallData.thoughtSignature = partThoughtSignature
              }
              try {
                const existingArgs = JSON.parse(toolCallData.args)
                const newArgs =
                  typeof functionArgs === 'string'
                    ? JSON.parse(functionArgs)
                    : functionArgs
                const mergedArgs = { ...existingArgs, ...newArgs }
                toolCallData.args = JSON.stringify(mergedArgs)
              } catch {
                toolCallData.args =
                  typeof functionArgs === 'string'
                    ? functionArgs
                    : JSON.stringify(functionArgs)
              }
            }

            // Emit TOOL_CALL_START if not already started
            if (!toolCallData.started) {
              toolCallData.started = true
              yield {
                type: EventType.TOOL_CALL_START,
                toolCallId,
                toolCallName: toolCallData.name,
                parentMessageId: messageId,
                model,
                timestamp: Date.now(),
                index: toolCallData.index,
                ...(toolCallData.thoughtSignature && {
                  metadata: {
                    thoughtSignature: toolCallData.thoughtSignature,
                  } satisfies GeminiToolCallMetadata,
                }),
              }
            }

            let args: string
            try {
              args = computerArgs(
                toolCallData.computerAction,
                toolCallData.args,
              )
            } catch (error) {
              if (!(error instanceof GeminiComputerBlocked)) throw error
              yield* blockedComputerEnd(toolCallId, toolCallData, error.message)
              continue
            }
            yield {
              type: EventType.TOOL_CALL_ARGS,
              toolCallId,
              model,
              timestamp: Date.now(),
              delta: args,
              args,
            }
          }
        }
      }

      if (chunk.candidates?.[0]?.finishReason) {
        sawFinishReason = true
        yield* emitGroundingToolCall()
        const finishReason = chunk.candidates[0].finishReason

        // Emit TOOL_CALL_END for all tracked tool calls. functionCall parts on
        // this chunk (including UNEXPECTED_TOOL_CALL finishes) were already
        // registered and started by the per-part loop above.
        yield* emitToolCallEnds()

        // Close reasoning, and text if we had text content
        yield* closeOpenMessages()

        // Reset so a new TEXT_MESSAGE_START is emitted if text follows tool calls
        if (toolCallMap.size > 0) {
          hasEmittedTextMessageStart = false
        }

        const abnormal =
          finishReason === FinishReason.MAX_TOKENS
            ? ([
                'max_tokens',
                'The response was cut off because the maximum token limit was reached.',
              ] as [string, string])
            : finishReason && ABNORMAL_FINISH_REASONS.get(finishReason)
        if (abnormal) {
          const [errorCode, errorMessage] = abnormal
          // RUN_ERROR ends the run (as in the Anthropic adapter), so it
          // carries the usage and no RUN_FINISHED follows.
          const usage = buildGeminiUsage(seen.usageMetadata)
          seen.reported = true
          yield {
            type: EventType.RUN_ERROR,
            runId,
            model,
            timestamp: Date.now(),
            message: errorMessage,
            code: errorCode,
            metadata: { providerStopReason: finishReason },
            error: { message: errorMessage, code: errorCode },
            ...(usage && { usage }),
          }
          continue
        }

        // The last usageMetadata seen, in case the finish chunk has none.
        const usage = buildGeminiUsage(seen.usageMetadata)
        seen.reported = true
        yield {
          type: EventType.RUN_FINISHED,
          metadata: {
            providerStopReason: finishReason,
            tanstack: {
              ...(responseId && { responseId }),
              ...(reportedModel && { model: reportedModel }),
            },
          },
          runId,
          threadId,
          model,
          timestamp: Date.now(),
          finishReason: CONTENT_FILTER_REASONS.has(finishReason)
            ? 'content_filter'
            : toolCallMap.size > 0
              ? 'tool_calls'
              : 'stop',
          ...(usage && { usage }),
        }
      }
    }

    yield* emitGroundingToolCall()

    // The body ended with no finishReason and no blockReason, so the answer
    // is cut off. An abort also ends the body, but that is not an error.
    if (!sawFinishReason && !blockReason && !options.request?.signal?.aborted) {
      // Close the open blocks first, as openai-base does (#1604).
      yield* emitToolCallEnds()
      yield* closeOpenMessages()
      const message = 'Gemini stream ended without a finishReason'
      const usage = buildGeminiUsage(seen.usageMetadata)
      seen.reported = true
      yield {
        type: EventType.RUN_ERROR,
        runId,
        model,
        timestamp: Date.now(),
        message,
        code: 'truncated-stream',
        error: { message, code: 'truncated-stream' },
        ...(usage && { usage }),
      }
    }

    // A blocked prompt gets no candidates, so no finishReason ends the run.
    if (blockReason && !sawFinishReason) {
      const message = `Gemini blocked the prompt (blockReason=${blockReason}).`
      const usage = buildGeminiUsage(seen.usageMetadata)
      yield {
        type: EventType.RUN_ERROR,
        runId,
        model,
        timestamp: Date.now(),
        message,
        code: blockReason,
        error: { message, code: blockReason },
        ...(usage && { usage }),
      }
    }
  }

  private convertContentPartToGemini(part: ContentPart): Part {
    switch (part.type) {
      case 'text':
        return { text: part.content }
      case 'image':
      case 'audio':
      case 'video':
      case 'document': {
        // File references (Gemini Files API) and public URLs both pass
        // through as `fileData`; Gemini fetches the URI server-side. A
        // file source's handle is the file URI (throws when another provider
        // issued it).
        const fileUri = isFileSource(part.source)
          ? fileReferenceFor(part.source, this.name)
          : part.source.value
        const geminiPart: Part =
          part.source.type === 'data'
            ? {
                inlineData: {
                  data: part.source.value,
                  mimeType: part.source.mimeType,
                },
              }
            : {
                fileData: {
                  fileUri,
                  // For URL sources, use provided mimeType or fall back to
                  // reasonable defaults.
                  mimeType:
                    part.source.mimeType ?? DEFAULT_MEDIA_MIME_TYPES[part.type],
                },
              }

        // Apply single-pass video sampling controls (fps / clip offsets) from
        // the part metadata. `processing: 'agentic'` is handled separately via
        // the Interactions API and never reaches this generateContent path.
        if (part.type === 'video') {
          const meta = part.metadata as GeminiVideoMetadata | undefined
          const videoMetadata: VideoMetadata = {
            ...(meta?.fps !== undefined && { fps: meta.fps }),
            ...(meta?.startOffset !== undefined && {
              startOffset: meta.startOffset,
            }),
            ...(meta?.endOffset !== undefined && { endOffset: meta.endOffset }),
          }
          if (Object.keys(videoMetadata).length > 0) {
            geminiPart.videoMetadata = videoMetadata
          }
        }

        return geminiPart
      }
      default: {
        const _exhaustiveCheck: never = part
        throw new Error(
          `Unsupported content part type: ${(_exhaustiveCheck as ContentPart).type}`,
        )
      }
    }
  }

  private formatMessages(
    messages: Array<ModelMessage>,
  ): GenerateContentParameters['contents'] {
    // Build a lookup from toolCallId → function name so functionResponse uses the
    // correct name instead of the raw call ID.
    const toolCallIdToName = new Map<string, string>()
    const checked = new Set<string>()
    for (const msg of messages) {
      if (msg.role === 'assistant' && msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          toolCallIdToName.set(tc.id, tc.function.name)
        }
      }
    }

    const formatted = messages.map((msg) => {
      const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user'
      const parts: Array<Part> = []

      // A tool message's content goes only in its functionResponse, below.
      if (msg.role !== 'tool') {
        if (Array.isArray(msg.content)) {
          for (const contentPart of msg.content) {
            parts.push(this.convertContentPartToGemini(contentPart))
          }
        } else if (msg.content) {
          parts.push({ text: msg.content })
        }
      }

      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        for (const toolCall of msg.toolCalls) {
          const metadata = toolCall.metadata as
            | GeminiToolCallMetadata
            | undefined
          if (metadata?.providerExecuted) continue

          let parsedArgs: Record<string, unknown> = {}
          try {
            parsedArgs = toolCall.function.arguments
              ? (JSON.parse(toolCall.function.arguments) as Record<
                  string,
                  unknown
                >)
              : {}
          } catch {
            parsedArgs = {}
          }

          const native =
            toolCall.function.name === 'computer'
              ? (computerReplay(parsedArgs) ?? metadata?.gemini?.computerAction)
              : undefined
          if (native) {
            toolCallIdToName.set(toolCall.id, native.name)
            if (needsConfirmation(native.args)) checked.add(toolCall.id)
          }
          const thoughtSignature = metadata?.thoughtSignature
          // Gemini requires thoughtSignature at the Part level (sibling of
          // functionCall), not nested inside functionCall. Nesting it causes
          // the API to reject the next turn with
          // "Function call is missing a thought_signature".
          const part: Part = {
            functionCall: {
              id: toolCall.id,
              name: native?.name ?? toolCall.function.name,
              args: native?.args ?? parsedArgs,
            },
          }
          if (thoughtSignature) {
            part.thoughtSignature = thoughtSignature
          }
          parts.push(part)
        }
      }

      if (msg.role === 'tool' && msg.toolCallId) {
        const functionName =
          toolCallIdToName.get(msg.toolCallId) || msg.toolCallId
        const toolContent = msg.content
        if (Array.isArray(toolContent)) {
          const textChunks: Array<string> = []
          const mediaParts: Array<Part> = []
          for (const part of toolContent) {
            if (part.type === 'text') {
              textChunks.push(part.content)
            } else if (part.source.type === 'data') {
              mediaParts.push({
                inlineData: {
                  data: part.source.value,
                  mimeType: part.source.mimeType,
                },
              })
            } else {
              const fileUri = isFileSource(part.source)
                ? fileReferenceFor(part.source, this.name)
                : part.source.value
              const defaultMimeType = {
                image: 'image/jpeg',
                audio: 'audio/mp3',
                video: 'video/mp4',
                document: 'application/pdf',
              }[part.type]
              mediaParts.push({
                fileData: {
                  fileUri,
                  mimeType: part.source.mimeType ?? defaultMimeType,
                },
              })
            }
          }
          parts.push({
            functionResponse: {
              id: msg.toolCallId,
              name: functionName,
              response: {
                content: textChunks.join('\n'),
                ...(checked.has(msg.toolCallId) &&
                  !msg.error &&
                  mediaParts.length > 0 && { safety_acknowledgement: true }),
              },
              ...(mediaParts.length > 0 && { parts: mediaParts }),
            },
          })
        } else {
          parts.push({
            functionResponse: {
              id: msg.toolCallId,
              name: functionName,
              response: { content: toolContent || '' },
            },
          })
        }
      }

      // Thinking goes back as thought parts with their signatures, in the
      // order the model sent them when the message has an order map.
      if (msg.role === 'assistant') {
        const thoughtPart = (
          thinking: NonNullable<ModelMessage['thinking']>[number],
        ): Part => ({
          thought: true,
          text: thinking.content,
          ...(thinking.signature && { thoughtSignature: thinking.signature }),
        })
        const ordered = orderedAssistantBlocks(msg)
        if (ordered) {
          const calls = new Map(
            parts.flatMap((part) =>
              part.functionCall?.id
                ? [[part.functionCall.id, part] as const]
                : [],
            ),
          )
          parts.length = 0
          for (const block of ordered) {
            if (block.type === 'text') parts.push({ text: block.text })
            else if (block.type === 'thinking')
              parts.push(thoughtPart(block.thinking))
            else {
              const call = calls.get(block.toolCall.id)
              if (call) parts.push(call)
            }
          }
        } else {
          parts.unshift(
            ...(msg.thinking ?? [])
              .filter((thinking) => thinking.content || thinking.signature)
              .map(thoughtPart),
          )
        }

        // Built-in tool parts go back after the function call they followed,
        // or after the text that came between. Gemini rejects a step that
        // drops them. Vertex AI rejects toolCall and toolResponse parts, so
        // those throw here instead of going out missing.
        const storedServerParts = (msg.toolCalls ?? []).flatMap(
          (toolCall) =>
            (toolCall.metadata as GeminiToolCallMetadata | undefined)?.gemini
              ?.serverParts ?? [],
        )
        if (
          this.client.vertexai &&
          storedServerParts.some(
            ({ part }) => part.toolCall || part.toolResponse,
          )
        ) {
          throw new Error(
            'Vertex AI cannot send built-in toolCall or toolResponse parts. Use the Gemini API to mix those tools with function tools.',
          )
        }
        const serverParts = storedServerParts
        if (serverParts.length > 0) {
          const lastText = new Map<string | undefined, number>()
          let segment: string | undefined
          parts.forEach((part, index) => {
            if (part.functionCall) segment = part.functionCall.id
            else if (part.text && !part.thought) lastText.set(segment, index)
          })
          const after = (id: string | undefined, text: boolean) =>
            serverParts
              .filter(
                ({ afterCallId, afterText }) =>
                  afterCallId === id &&
                  (afterText === true && lastText.has(id)) === text,
              )
              .map(({ part }) => part)
          const callIds = new Set(
            parts.flatMap((part) => part.functionCall?.id ?? []),
          )
          const first = parts.findIndex((part) => !part.thought)
          segment = undefined
          const withServerParts = parts.flatMap((part, index) => {
            if (part.functionCall) segment = part.functionCall.id
            return [
              ...(index === first ? after(undefined, false) : []),
              part,
              ...(part.functionCall?.id !== undefined
                ? after(part.functionCall.id, false)
                : []),
              ...(lastText.get(segment) === index ? after(segment, true) : []),
            ]
          })
          if (first === -1) withServerParts.push(...after(undefined, false))
          // A part whose call is not in this message goes last, not lost.
          withServerParts.push(
            ...serverParts
              .filter(
                ({ afterCallId }) =>
                  afterCallId !== undefined && !callIds.has(afterCallId),
              )
              .map(({ part }) => part),
          )
          parts.splice(0, parts.length, ...withServerParts)
        }
      }
      return {
        role,
        parts: parts.length > 0 ? parts : [{ text: '' }],
      }
    })

    // Merge consecutive same-role turns (tool results map to role:'user');
    // see mergeConsecutiveSameRoleMessages for the Vertex AI exception.
    return this.mergeConsecutiveSameRoleMessages(formatted)
  }

  /**
   * Merge consecutive messages of the same role into a single message.
   * On the Gemini Developer API, consecutive same-role messages are always
   * merged so user/model roles strictly alternate.
   *
   * On Vertex AI, a user turn never mixes `functionResponse` parts with other
   * parts, in either order. Vertex reads a turn holding a `functionResponse` as
   * the model turn going on, and rejects a mixed turn with `400
   * INVALID_ARGUMENT: Requests ending with a model turn are not supported`.
   * Consecutive `functionResponse` turns still merge, so parallel results stay
   * grouped.
   *
   * Also filters out empty model messages (e.g., from a previous failed request)
   * and deduplicates functionResponse parts with the same id (tool call ID).
   */
  private mergeConsecutiveSameRoleMessages(
    messages: Array<Content>,
  ): Array<Content> {
    const merged: Array<Content> = []
    const hasFunctionResponse = (contentParts: Array<Part>) =>
      contentParts.some((part) => Boolean(part.functionResponse))

    for (const msg of messages) {
      const parts = msg.parts || []

      // Skip model rows with no parts or only unsigned empty text.
      if (msg.role === 'model') {
        const hasContent =
          parts.length > 0 &&
          !parts.every((p) => p.text === '' && !p.thoughtSignature)
        if (!hasContent) {
          continue
        }
      }

      const prev = merged[merged.length - 1]
      const canMerge =
        prev !== undefined &&
        prev.role === msg.role &&
        (!this.client.vertexai ||
          hasFunctionResponse(prev.parts || []) === hasFunctionResponse(parts))
      if (canMerge) {
        // Merge parts arrays
        prev.parts = [...(prev.parts || []), ...parts]
      } else {
        merged.push({ ...msg, parts: [...parts] })
      }
    }

    // Deduplicate functionResponse parts with the same id (tool call ID).
    // Two parallel calls to the *same* tool share a `name` but have distinct
    // `id`s — keying on `name` dropped every response but the first for
    // same-tool parallel calls, leaving Gemini with fewer response parts
    // than call parts and a 400 on the next request.
    for (const msg of merged) {
      if (!msg.parts) continue
      const seenFunctionResponseIds = new Set<string>()
      msg.parts = msg.parts.filter((part) => {
        if ('functionResponse' in part && part.functionResponse?.id) {
          if (seenFunctionResponseIds.has(part.functionResponse.id)) {
            return false
          }
          seenFunctionResponseIds.add(part.functionResponse.id)
        }
        return true
      })
    }

    return merged
  }

  private mapCommonOptionsToGemini(
    options: TextOptions<GeminiTextProviderOptions>,
  ) {
    const modelOpts = options.modelOptions ?? {}
    // `chat({ reasoning })`, as this model's thinking config.
    const mappedThinkingConfig = geminiThinkingConfig(
      options.model,
      options.reasoning,
      GEMINI_MODEL_REASONING[options.model] ?? this['~customReasoning'],
    )

    const normalizedPrompts = normalizeSystemPrompts(options.systemPrompts)
    const systemInstruction =
      normalizedPrompts.length > 0
        ? normalizedPrompts.map((p) => p.content).join('\n')
        : undefined

    // Native combined mode (issue #605): when the engine threads
    // `outputSchema` through TextOptions, the adapter declared
    // `supportsCombinedToolsAndSchema` (Gemini 3.x and Gemini 4). The schema is
    // already JSON Schema (pre-converted at the activity boundary). Wire
    // it into `config.responseSchema` + `responseMimeType: 'application/json'`
    // alongside any `tools` — the model emits function calls during the
    // agent loop and the schema-constrained JSON on its natural final
    // turn, so the engine can harvest it without the separate
    // `structuredOutput` finalization round-trip.
    const combinedSchema = options.outputSchema as
      | Record<string, unknown>
      | undefined
    const combinedSchemaConfig = combinedSchema
      ? {
          responseMimeType: 'application/json' as const,
          responseSchema: combinedSchema,
        }
      : undefined

    // `chat({ toolChoice })` is sent only when the request has function
    // declarations, because Gemini rejects a function calling config without
    // them. A `toolConfig` in modelOptions wins key by key, so its own
    // `functionCallingConfig` wins, and a `retrievalConfig` alone keeps this one.
    const tools = convertToolsToProviderFormat(options.tools)
    const hasFunctions = tools.some((tool) => 'functionDeclarations' in tool)
    // The Gemini API needs this flag to mix built-in tools with function
    // declarations, and rejects AUTO mode with it. The SDK throws on it for
    // Vertex AI.
    const includeServerSideToolInvocations =
      !this.client.vertexai &&
      hasFunctions &&
      tools.some((tool) => !('functionDeclarations' in tool))
    const functionCallingConfig =
      options.toolChoice === 'auto' && includeServerSideToolInvocations
        ? { mode: FunctionCallingConfigMode.VALIDATED }
        : options.toolChoice !== undefined && hasFunctions
          ? toGeminiFunctionCallingConfig(options.toolChoice)
          : undefined

    // Vendor `GenerateContentConfig` fields are `field?: T` (no `| undefined`)
    // under EOPT, so spread each common option only when present rather than
    // emitting `field: undefined`s into the wire payload.
    const requestOptions: GenerateContentParameters = {
      model: options.model,
      contents: this.formatMessages(
        prepareGeminiMessagesForReplay(options.messages, {
          provider: this.provider,
          api: this.api,
          model: options.model,
        }),
      ),
      config: {
        ...modelOpts,
        ...((functionCallingConfig !== undefined ||
          includeServerSideToolInvocations) && {
          toolConfig: {
            ...(functionCallingConfig !== undefined && {
              functionCallingConfig,
            }),
            ...(includeServerSideToolInvocations && {
              includeServerSideToolInvocations,
            }),
            ...options.modelOptions?.toolConfig,
          },
        }),
        ...(mappedThinkingConfig !== undefined && {
          thinkingConfig: mappedThinkingConfig,
        }),
        ...(systemInstruction !== undefined && { systemInstruction }),
        tools,
        ...(combinedSchemaConfig ?? {}),
        // Forward the caller's abort signal so cancellation reaches the SDK
        // request, matching the OpenAI-compatible adapters (issue #1374).
        ...(options.request?.signal != null && {
          abortSignal: options.request.signal,
        }),
      },
    }

    return requestOptions
  }

  /**
   * Gemini 3.x and Gemini 4 natively combine `tools` + `responseSchema` in a single
   * streaming `generateContentStream` call (issue #605). Gemini 2.x is
   * documented as brittle for the combination and keeps the engine's
   * legacy finalization path.
   */
  supportsCombinedToolsAndSchema(): boolean {
    return GEMINI_COMBINED_TOOLS_AND_SCHEMA_MODELS.has(this.model)
  }
}

function jsonContentParseError(rawText: string, label: string) {
  const snippet = rawText.slice(0, 200)
  const ellipsis = rawText.length > 200 ? '...' : ''
  return `Failed to parse ${label} as JSON. Content: ${snippet}${ellipsis}`
}

/** The last usageMetadata a stream reported, read by the error paths. */
interface StreamUsageSeen {
  usageMetadata?: GenerateContentResponseUsageMetadata
  /** A terminal event already carried the usage. */
  reported?: boolean
}

function structuredStreamError(
  options: TextOptions<GeminiTextProviderOptions>,
  message: string,
  code: string,
  usage?: Extract<
    AdapterYieldChunk,
    { type: typeof EventType.RUN_ERROR }
  >['usage'],
): Extract<AdapterYieldChunk, { type: typeof EventType.RUN_ERROR }> {
  return {
    type: EventType.RUN_ERROR,
    runId: options.runId,
    model: options.model,
    timestamp: Date.now(),
    message,
    code,
    error: { message, code },
    ...(usage && { usage }),
  }
}

/**
 * Creates a Gemini text adapter with explicit API key.
 * Type resolution happens here at the call site.
 */
export function createGeminiChat<TModel extends (typeof GEMINI_MODELS)[number]>(
  model: TModel,
  apiKey: string,
  config?: Omit<GeminiTextConfig<TModel>, 'apiKey'>,
): GeminiTextAdapter<
  TModel,
  ResolveProviderOptions<TModel>,
  ResolveInputModalities<TModel>,
  ResolveToolCapabilities<TModel>
> {
  return new GeminiTextAdapter({ apiKey, ...config }, model)
}

/**
 * Creates a Gemini text adapter with automatic API key detection.
 * Type resolution happens here at the call site.
 */
export function geminiText<TModel extends (typeof GEMINI_MODELS)[number]>(
  model: TModel,
  config?: Omit<GeminiTextConfig<TModel>, 'apiKey'>,
): GeminiTextAdapter<
  TModel,
  ResolveProviderOptions<TModel>,
  ResolveInputModalities<TModel>,
  ResolveToolCapabilities<TModel>
> {
  const apiKey = getGeminiApiKeyFromEnv()
  return createGeminiChat(model, apiKey, config)
}
