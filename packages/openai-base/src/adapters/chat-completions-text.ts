import {
  CONTEXT_OVERFLOW_CODE,
  EventType,
  isFileSource,
  normalizeSystemPrompts,
  unsupportedFileSourceError,
} from '@tanstack/ai'
import { BaseTextAdapter } from '@tanstack/ai/adapters'
import {
  getComputerUseToolMetadata,
  hashToolCallId,
  resolveReasoning,
  toRunErrorPayload,
  toRetryAfterMs,
  toRunErrorDetails,
  toRunErrorRawEvent,
  transformMessagesForReplay,
} from '@tanstack/ai/adapter-internals'
import { generateId } from '@tanstack/ai-utils'
import { APIUserAbortError } from 'openai/core/error'
import { clientFor, extractRequestOptions } from '../utils/request-options'
import type { Fetch } from '../utils/request-options'
import {
  makeStructuredOutputCompatibleWithMap,
  structuredOutputSchemaOptions,
  warnStrictFallback,
} from '../utils/schema-converter'
import {
  createToolInputNormalizer,
  restoreStrictValue,
} from '../utils/tool-input-normalizer'
import type {
  OpenAICompatibleTextAdapterOptions,
  StrictSchemaOptions,
  StructuredOutputCompatibility,
} from '../utils/schema-converter'
import { buildChatCompletionsUsage } from '../usage'
import {
  explicitJsonObject,
  withJsonModePrompt,
} from '../utils/json-object-mode'
import {
  chatCompletionsModelToolChoice,
  toChatCompletionsToolChoice,
} from '../tools/tool-choice'
import { convertToolsToChatCompletionsFormat } from './chat-completions-tool-converter'
import type OpenAI from 'openai'
import type { OpenAIClientLike } from '../client/index'
import type { OpenaiPostChatCompletionsBody } from '../generated/client/types'
import type {
  StructuredOutputOptions,
  StructuredOutputResult,
} from '@tanstack/ai/adapters'
import type {
  ChatCompletionChunk,
  ChatCompletionContentPart,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions/completions'
import type {
  AnyTool,
  ContentPart,
  DefaultMessageMetadataByModality,
  Modality,
  ModelMessage,
  AdapterYieldChunk,
  ModelReasoning,
  ReasoningCapability,
  TextOptions,
  TokenUsage,
} from '@tanstack/ai'

/** Rewrites a Responses-shaped `modelOptions.tool_choice` before the spread. */
function chatCompletionsModelOptions(
  modelOptions: TextOptions['modelOptions'],
): TextOptions['modelOptions'] {
  if (
    !modelOptions ||
    typeof modelOptions !== 'object' ||
    !('tool_choice' in modelOptions)
  ) {
    return modelOptions
  }
  return {
    ...modelOptions,
    tool_choice: chatCompletionsModelToolChoice(modelOptions.tool_choice),
  }
}

type ChatStreamState = {
  runId: string
  threadId: string
  messageId: string
  hasEmittedRunStarted: boolean
}

/**
 * Shared implementation of the OpenAI Chat Completions API. Holds the
 * stream-accumulator + AG-UI lifecycle logic and calls the OpenAI SDK
 * directly. Subclasses (ai-openai, ai-grok, ai-groq) construct an OpenAI
 * client with their provider-specific `baseURL` / headers and pass it in.
 */
export abstract class OpenAIBaseChatCompletionsTextAdapter<
  TModel extends string,
  TProviderOptions extends Record<string, unknown> = Record<string, unknown>,
  TInputModalities extends ReadonlyArray<Modality> = ReadonlyArray<Modality>,
  TMessageMetadata extends DefaultMessageMetadataByModality =
    DefaultMessageMetadataByModality,
  TToolCapabilities extends ReadonlyArray<string> = ReadonlyArray<string>,
  TReasoning extends ReasoningCapability = never,
> extends BaseTextAdapter<
  TModel,
  TProviderOptions,
  TInputModalities,
  TMessageMetadata,
  TToolCapabilities,
  unknown,
  never,
  TReasoning
> {
  override readonly kind = 'text' as const
  override readonly api: string = 'openai-completions'
  readonly name: string
  protected client: OpenAIClientLike

  private sourceMetadata(
    model: string,
    stopReason?: 'error' | 'aborted',
  ): Record<string, unknown> {
    return {
      tanstack: {
        source: { provider: this.provider ?? this.name, api: this.api, model },
        ...(stopReason ? { stopReason } : {}),
      },
    }
  }

  /**
   * Token usage for a Chat Completions response. `source` is the response or
   * chunk that carried `usage`, so a subclass can read sibling fields.
   */
  protected chatCompletionsTokenUsage(
    usage:
      | OpenAI.Chat.Completions.ChatCompletion['usage']
      | OpenAI.Chat.Completions.ChatCompletionChunk['usage']
      | undefined
      | null,
    _source?: unknown,
  ): TokenUsage | undefined {
    return buildChatCompletionsUsage(usage)
  }

  /** See {@link OpenAICompatibleTextAdapterOptions.strictFallbackWarning}. */
  protected readonly strictFallbackWarning: boolean
  private readonly strictTools: boolean

  /** The fetch that the adapter gave the client. */
  private readonly baseFetch: Fetch | undefined

  /**
   * Default `modelOptions` for every call. `chat()` merges them under the
   * call's `modelOptions`. A key the call sets replaces the default key in
   * full.
   */

  /**
   * `options.fetch` must be the fetch that the client uses. A `wrapFetch`
   * call wraps it.
   */
  constructor(
    model: TModel,
    name: string,
    client: OpenAIClientLike,
    options: OpenAICompatibleTextAdapterOptions & {
      fetch?: Fetch | undefined
      defaultModelOptions?: TProviderOptions | undefined
    } = {},
  ) {
    super({ defaultModelOptions: options.defaultModelOptions }, model)
    this.name = name
    this.client = client
    this.strictTools = options.strictTools ?? true
    this.strictFallbackWarning =
      this.strictTools && (options.strictFallbackWarning ?? true)
    this.baseFetch = options.fetch
  }

  async *chatStream(
    options: TextOptions<TProviderOptions>,
  ): AsyncIterable<AdapterYieldChunk> {
    // AG-UI lifecycle tracking (mutable state object for ESLint compatibility)
    const aguiState = {
      runId: options.runId ?? generateId(this.name),
      threadId: options.threadId,
      messageId: generateId(this.name),
      hasEmittedRunStarted: false,
    }

    try {
      // mapOptionsToRequest can throw (e.g. fail-loud guards in convertMessage
      // for empty content or unsupported parts). Keep it inside the try so
      // those failures surface as a single RUN_ERROR event, matching every
      // other failure mode here — callers iterating chatStream then only need
      // one error-handling path instead of both a try/catch around iteration
      // and a RUN_ERROR handler.
      const hasComputerTool = options.tools?.some(
        (tool) => getComputerUseToolMetadata(tool) !== undefined,
      )
      if (hasComputerTool) {
        throw new Error(
          'Computer use needs the Responses API. The Chat Completions API has no computer tool.',
        )
      }
      const requestParams = this.mapOptionsToRequest(options)
      options.logger.request(
        `activity=chat provider=${this.name} model=${this.model} messages=${options.messages.length} tools=${options.tools?.length ?? 0} stream=true`,
        { provider: this.name, model: this.model },
      )
      const streamOptions = this.streamOptions(options.model)
      // @ts-expect-error public type mismatch: ChatCompletionCreateParamsStreaming vs OpenaiPostChatCompletionsBody, top_logprobs (null)
      const body: OpenaiPostChatCompletionsBody & { stream: true } = {
        ...requestParams,
        stream: true,
        ...(streamOptions && { stream_options: streamOptions }),
      }
      const stream = await clientFor(
        this.client,
        options,
        this.baseFetch,
      ).chat.completions.create(body, extractRequestOptions(options.request))

      yield* this.processStreamChunks(stream, options, aguiState)
    } catch (error: unknown) {
      yield* this.handleChatStreamError(error, options, aguiState, 'chatStream')
    }
  }

  private async *handleChatStreamError(
    error: unknown,
    options: TextOptions,
    aguiState: ChatStreamState,
    source: 'chatStream' | 'processStreamChunks',
    usage?: TokenUsage,
  ): AsyncIterable<AdapterYieldChunk> {
    // Narrow before logging: raw SDK errors can carry request metadata
    // (including auth headers) which we must never surface to user loggers.
    const errorPayload = this.runErrorPayload(
      error,
      `${this.name}.${source} failed`,
    )
    const rawEvent = toRunErrorRawEvent(error)
    const retryAfterMs = toRetryAfterMs(error)

    if (!aguiState.hasEmittedRunStarted) {
      aguiState.hasEmittedRunStarted = true
      yield {
        type: EventType.RUN_STARTED,
        metadata: this.sourceMetadata(options.model),
        runId: aguiState.runId,
        threadId: aguiState.threadId,
        model: options.model,
        timestamp: Date.now(),
        parentRunId: options.parentRunId,
      }
    }

    const rejectedToolCall = this.extractRejectedToolCall(
      rawEvent,
      errorPayload.message,
    )
    if (rejectedToolCall) {
      const toolCallId = generateId(this.name)
      yield {
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName: rejectedToolCall.toolName,
        parentMessageId: aguiState.messageId,
        model: options.model,
        timestamp: Date.now(),
      }
      yield {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId,
        delta: rejectedToolCall.arguments,
        args: rejectedToolCall.arguments,
        model: options.model,
        timestamp: Date.now(),
      }
      yield {
        type: EventType.TOOL_CALL_END,
        toolCallId,
        toolCallName: rejectedToolCall.toolName,
        args: rejectedToolCall.arguments,
        ...(rejectedToolCall.input !== undefined && {
          input: rejectedToolCall.input,
        }),
        result: JSON.stringify({ error: rejectedToolCall.error }),
        state: 'output-error',
        model: options.model,
        timestamp: Date.now(),
      }
      yield {
        type: EventType.RUN_FINISHED,
        runId: aguiState.runId,
        threadId: aguiState.threadId,
        model: options.model,
        timestamp: Date.now(),
        finishReason: 'tool_calls',
      }
      return
    }

    // A caller abort is not a failure, so it stays off the errors channel.
    if (!this.isAbortError(error)) {
      options.logger.errors(`${this.name}.${source} fatal`, {
        error: errorPayload,
        source: `${this.name}.${source}`,
      })
    }

    yield {
      type: EventType.RUN_ERROR,
      metadata: this.sourceMetadata(
        options.model,
        this.isAbortError(error) ? 'aborted' : 'error',
      ),
      runId: aguiState.runId,
      threadId: aguiState.threadId,
      model: options.model,
      timestamp: Date.now(),
      message: errorPayload.message,
      ...(errorPayload.code !== undefined && { code: errorPayload.code }),
      ...(rawEvent !== undefined && { rawEvent }),
      ...(retryAfterMs !== undefined && { retryAfterMs }),
      ...toRunErrorDetails(error),
      error: {
        message: errorPayload.message,
        ...(errorPayload.code !== undefined && { code: errorPayload.code }),
      },
      ...(usage && { usage }),
    }
  }

  /**
   * Extracts a rejected tool call from a provider error. Returned calls are
   * emitted as non-executable `output-error` results so the model can repair them.
   */
  protected extractRejectedToolCall(
    _rawEvent: unknown,
    _fallbackMessage: string,
  ):
    | {
        toolName: string
        arguments: string
        input?: unknown
        error: string
      }
    | undefined {
    return undefined
  }

  /**
   * Generate structured output using the provider's JSON Schema response format.
   * Uses stream: false to get the complete response in one call.
   *
   * OpenAI-compatible APIs have strict requirements for structured output:
   * - All properties must be in the `required` array
   * - Optional fields should have null added to their type union
   * - additionalProperties must be false for all objects
   *
   * The outputSchema is already JSON Schema (converted in the ai layer).
   * We apply provider-specific transformations for structured output compatibility.
   */
  async structuredOutput(
    options: StructuredOutputOptions<TProviderOptions>,
  ): Promise<StructuredOutputResult<unknown>> {
    const { chatOptions, outputSchema } = options
    const jsonMode = this.usesJsonObject(chatOptions)
    const requestParams = this.mapOptionsToRequest(
      jsonMode ? withJsonModePrompt(chatOptions, outputSchema) : chatOptions,
    )
    const responseFormat = this.chatCompletionsResponseFormat(
      jsonMode,
      outputSchema,
      structuredOutputSchemaOptions(outputSchema),
    )

    try {
      // Strip stream_options which is only valid for streaming calls
      const { stream_options: _, stream: __, ...cleanParams } = requestParams
      chatOptions.logger.request(
        `activity=structuredOutput provider=${this.name} model=${this.model} messages=${chatOptions.messages.length}`,
        { provider: this.name, model: this.model },
      )
      // @ts-expect-error public type mismatch: ChatCompletionCreateParamsStreaming vs OpenaiPostChatCompletionsBody, top_logprobs (null)
      const body: OpenaiPostChatCompletionsBody & { stream: false } = {
        ...cleanParams,
        stream: false,
        response_format: responseFormat,
      }
      const response = await clientFor(
        this.client,
        chatOptions,
        this.baseFetch,
      ).chat.completions.create(
        body,
        extractRequestOptions(chatOptions.request),
      )

      // Extract text content from the response. Fail loud on empty content
      // rather than letting it cascade into a JSON-parse error on '' — the
      // root cause (the model returned no content for the structured request)
      // is then visible in logs.
      const choice = response.choices[0]
      // Attached to the thrown errors below, so a failed call still reports
      // the tokens it used.
      const usage = this.chatCompletionsTokenUsage(response.usage, response)

      if (choice?.message.refusal) {
        throw Object.assign(
          new Error(`Model refused to respond: ${choice.message.refusal}`),
          { code: 'refusal', usage },
        )
      }

      // A response cut off at the output cap is a truncated JSON document —
      // or, for reasoning models, no content at all once the budget went to
      // reasoning. Report it as truncation before the empty-content and
      // parse errors, which would read like a schema failure (issue #1426).
      if (choice?.finish_reason === 'length') {
        throw Object.assign(
          new Error(
            `${this.name}.structuredOutput: the response was cut off because the maximum token limit was reached (finish_reason=length); raise the output token limit (max_completion_tokens or max_tokens, depending on the provider)`,
          ),
          { usage },
        )
      }

      const rawText = choice?.message.content
      if (typeof rawText !== 'string' || rawText.length === 0) {
        throw Object.assign(
          new Error(
            `${this.name}.structuredOutput: response contained no content`,
          ),
          { usage },
        )
      }

      // Parse the JSON response
      let parsed: unknown
      try {
        parsed = JSON.parse(rawText)
      } catch {
        throw Object.assign(
          new Error(
            `Failed to parse structured output as JSON. Content: ${rawText.slice(0, 200)}${rawText.length > 200 ? '...' : ''}`,
          ),
          { usage },
        )
      }

      // Final provider-specific shaping pass (default passthrough). Null-widening
      // from strict mode is undone by the engine, not here. Record lists are
      // restored there too, through `normalizeStructuredOutput`.
      const transformed = this.transformStructuredOutput(parsed)

      // Surface usage so non-stream structured paths (and
      // fallbackStructuredOutputStream) can forward tokens to middleware.
      return {
        data: transformed,
        rawText,
        ...(response.id ? { responseId: response.id } : {}),
        ...(response.model ? { model: response.model } : {}),
        ...(usage && { usage }),
      }
    } catch (error: unknown) {
      // Narrow before logging: raw SDK errors can carry request metadata
      // (including auth headers) which we must never surface to user loggers.
      if (!this.isAbortError(error)) {
        chatOptions.logger.errors(`${this.name}.structuredOutput fatal`, {
          error: toRunErrorPayload(
            error,
            `${this.name}.structuredOutput failed`,
          ),
          source: `${this.name}.structuredOutput`,
        })
      }
      throw error
    }
  }

  /**
   * Stream structured output. Single Chat Completions request with
   * `response_format: json_schema` + `stream: true`. Emits the standard
   * AG-UI lifecycle (`RUN_STARTED` → `REASONING_*?` → `TEXT_MESSAGE_*`
   * carrying raw JSON deltas → terminal `CUSTOM 'structured-output.complete'`
   * → `RUN_FINISHED`). Subclasses use the same SDK-call / reasoning /
   * structured-output-transform hooks as `chatStream` / `structuredOutput` —
   * no per-subclass override should be needed.
   */
  async *structuredOutputStream(
    options: StructuredOutputOptions<TProviderOptions>,
  ): AsyncIterable<AdapterYieldChunk> {
    const { chatOptions, outputSchema } = options
    const jsonMode = this.usesJsonObject(chatOptions)
    const requestParams = this.mapOptionsToRequest(
      jsonMode ? withJsonModePrompt(chatOptions, outputSchema) : chatOptions,
    )
    const responseFormat = this.chatCompletionsResponseFormat(
      jsonMode,
      outputSchema,
      structuredOutputSchemaOptions(outputSchema),
    )

    const aguiState = {
      runId: chatOptions.runId ?? generateId(this.name),
      threadId: chatOptions.threadId,
      messageId: generateId(this.name),
      hasEmittedRunStarted: false,
    }

    let accumulatedContent = ''
    let refusal = ''
    let accumulatedReasoning = ''
    let hasEmittedTextMessageStart = false
    let reasoningMessageId: string | undefined
    let hasClosedReasoning = false
    let lastModel: string | undefined
    let lastResponseId: string | undefined
    let finishReason: string | null = null
    let lastUsage: TokenUsage | undefined

    const refusalError = (): AdapterYieldChunk => {
      const message = `Model refused: ${refusal}`
      return {
        type: EventType.RUN_ERROR,
        metadata: this.sourceMetadata(chatOptions.model),
        runId: aguiState.runId,
        model: lastModel || chatOptions.model,
        timestamp: Date.now(),
        message,
        code: 'refusal',
        error: { message, code: 'refusal' },
        ...(lastUsage && { usage: lastUsage }),
      }
    }

    const closeReasoningLifecycle = function* (this: {
      name: string
    }): Generator<AdapterYieldChunk> {
      if (reasoningMessageId && !hasClosedReasoning) {
        hasClosedReasoning = true
        yield {
          type: EventType.REASONING_MESSAGE_END,
          messageId: reasoningMessageId,
          model: lastModel || chatOptions.model,
          timestamp: Date.now(),
        }
        yield {
          type: EventType.REASONING_END,
          messageId: reasoningMessageId,
          model: lastModel || chatOptions.model,
          timestamp: Date.now(),
        }
        reasoningMessageId = undefined
        hasClosedReasoning = false
      }
    }.bind(this)

    try {
      // Strip stream_options + tools from the base request. Structured output
      // sends `response_format: json_schema` and doesn't carry tools — keeping
      // them in the request can confuse strict-mode validation upstream.
      const {
        stream_options: _so,
        stream: _s,
        tools: _t,
        ...cleanParams
      } = requestParams

      chatOptions.logger.request(
        `activity=structuredOutputStream provider=${this.name} model=${this.model} messages=${chatOptions.messages.length}`,
        { provider: this.name, model: this.model },
      )

      const streamOptions = this.streamOptions(chatOptions.model)
      // @ts-expect-error public type mismatch: ChatCompletionCreateParamsStreaming vs OpenaiPostChatCompletionsBody, top_logprobs (null)
      const body: OpenaiPostChatCompletionsBody & { stream: true } = {
        ...cleanParams,
        stream: true,
        ...(streamOptions && { stream_options: streamOptions }),
        response_format: responseFormat,
      }
      const stream = await clientFor(
        this.client,
        chatOptions,
        this.baseFetch,
      ).chat.completions.create(
        body,
        extractRequestOptions(chatOptions.request),
      )

      for await (const chunk of stream) {
        const choiceForLog = chunk.choices?.[0]
        chatOptions.logger.provider(
          `provider=${this.name} finish_reason=${choiceForLog?.finish_reason ?? 'none'} hasContent=${!!choiceForLog?.delta.content} hasUsage=${!!chunk.usage}`,
          { provider: this.name, model: chunk.model },
        )

        if (chunk.id) lastResponseId = chunk.id
        if (chunk.model) lastModel = chunk.model

        // Usage may arrive on a chunk with empty `choices` (OpenAI's
        // include_usage terminal chunk) or piggybacked on a finish chunk
        // (`x_groq.usage` on Groq). Capture from either independent of
        // choices[0].
        const usage =
          chunk.usage ??
          (chunk as { x_groq?: { usage?: typeof chunk.usage } }).x_groq?.usage
        if (usage) {
          lastUsage = this.chatCompletionsTokenUsage(usage, chunk)
        }

        if (!aguiState.hasEmittedRunStarted) {
          aguiState.hasEmittedRunStarted = true
          yield {
            type: EventType.RUN_STARTED,
            metadata: this.sourceMetadata(chatOptions.model),
            runId: aguiState.runId,
            threadId: aguiState.threadId,
            model: chunk.model || chatOptions.model,
            timestamp: Date.now(),
            parentRunId: chatOptions.parentRunId,
          }
        }

        // Reasoning (via the extractReasoning hook — same hook as chatStream).
        const reasoning = this.extractReasoning(chunk)
        if (reasoning && reasoning.text) {
          if (!reasoningMessageId) {
            reasoningMessageId = generateId(this.name)
            yield {
              type: EventType.REASONING_START,
              messageId: reasoningMessageId,
              model: chunk.model || chatOptions.model,
              timestamp: Date.now(),
            }
            yield {
              type: EventType.REASONING_MESSAGE_START,
              messageId: reasoningMessageId,
              role: 'reasoning' as const,
              model: chunk.model || chatOptions.model,
              timestamp: Date.now(),
            }
          }
          accumulatedReasoning += reasoning.text
          yield {
            type: EventType.REASONING_MESSAGE_CONTENT,
            messageId: reasoningMessageId,
            delta: reasoning.text,
            model: chunk.model || chatOptions.model,
            timestamp: Date.now(),
          }
        }

        const choice = chunk.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finishReason = choice.finish_reason

        if (choice.delta.refusal) refusal += choice.delta.refusal

        const deltaContent = choice.delta.content
        if (deltaContent) {
          yield* closeReasoningLifecycle()

          if (!hasEmittedTextMessageStart) {
            hasEmittedTextMessageStart = true
            yield {
              type: EventType.TEXT_MESSAGE_START,
              messageId: aguiState.messageId,
              model: chunk.model || chatOptions.model,
              timestamp: Date.now(),
              role: 'assistant',
            }
          }

          accumulatedContent += deltaContent

          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: aguiState.messageId,
            model: chunk.model || chatOptions.model,
            timestamp: Date.now(),
            delta: deltaContent,
            content: accumulatedContent,
          }
        }
      }

      // Finalisation: close any open lifecycle, parse + validate, emit
      // terminal events. This block always runs unless the loop threw — abort
      // and SDK errors land in the catch block below.
      yield* closeReasoningLifecycle()

      if (hasEmittedTextMessageStart) {
        yield {
          type: EventType.TEXT_MESSAGE_END,
          messageId: aguiState.messageId,
          model: lastModel || chatOptions.model,
          timestamp: Date.now(),
        }
      }

      if (refusal) {
        yield refusalError()
        return
      }

      // Same truncation check as `structuredOutput()`: report the token limit
      // before the empty-content and parse errors (issue #1426).
      if (finishReason === 'length') {
        const message = `${this.name}.structuredOutputStream: the response was cut off because the maximum token limit was reached (finish_reason=length); raise the output token limit (max_completion_tokens or max_tokens, depending on the provider)`
        yield {
          type: EventType.RUN_ERROR,
          metadata: this.sourceMetadata(chatOptions.model),
          runId: aguiState.runId,
          model: lastModel || chatOptions.model,
          timestamp: Date.now(),
          message,
          code: 'max_tokens',
          error: { message, code: 'max_tokens' },
          ...(lastUsage && { usage: lastUsage }),
        }
        return
      }

      if (accumulatedContent.length === 0) {
        yield {
          type: EventType.RUN_ERROR,
          metadata: this.sourceMetadata(chatOptions.model),
          runId: aguiState.runId,
          model: lastModel || chatOptions.model,
          timestamp: Date.now(),
          message: `${this.name}.structuredOutputStream: response contained no content`,
          code: 'empty-response',
          error: {
            message: `${this.name}.structuredOutputStream: response contained no content`,
            code: 'empty-response',
          },
          ...(lastUsage && { usage: lastUsage }),
        }
        return
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(accumulatedContent)
      } catch {
        yield {
          type: EventType.RUN_ERROR,
          metadata: this.sourceMetadata(chatOptions.model),
          runId: aguiState.runId,
          model: lastModel || chatOptions.model,
          timestamp: Date.now(),
          message: `Failed to parse structured output as JSON. Content: ${accumulatedContent.slice(0, 200)}${accumulatedContent.length > 200 ? '...' : ''}`,
          code: 'parse-error',
          error: {
            message: 'Failed to parse structured output as JSON',
            code: 'parse-error',
          },
          ...(lastUsage && { usage: lastUsage }),
        }
        return
      }

      const transformed = this.transformStructuredOutput(parsed)

      yield {
        type: EventType.CUSTOM,
        name: 'structured-output.complete',
        value: {
          object: transformed,
          raw: accumulatedContent,
          ...(accumulatedReasoning ? { reasoning: accumulatedReasoning } : {}),
        },
        model: lastModel || chatOptions.model,
        timestamp: Date.now(),
      }

      yield {
        type: EventType.RUN_FINISHED,
        ...(lastResponseId ? { responseId: lastResponseId } : {}),
        runId: aguiState.runId,
        threadId: aguiState.threadId,
        model: lastModel || chatOptions.model,
        timestamp: Date.now(),
        finishReason: 'stop',
        ...(lastUsage && { usage: lastUsage }),
      }
    } catch (error: unknown) {
      if (!aguiState.hasEmittedRunStarted) {
        aguiState.hasEmittedRunStarted = true
        yield {
          type: EventType.RUN_STARTED,
          metadata: this.sourceMetadata(chatOptions.model),
          runId: aguiState.runId,
          threadId: aguiState.threadId,
          model: chatOptions.model,
          timestamp: Date.now(),
          parentRunId: chatOptions.parentRunId,
        }
      }

      const isAbort = this.isAbortError(error)
      const errorPayload = this.runErrorPayload(
        error,
        `${this.name}.structuredOutputStream failed`,
      )

      // The model refused before the stream failed: report the refusal.
      // A caller abort stays an abort.
      if (refusal && !isAbort) {
        chatOptions.logger.errors(
          `${this.name}.structuredOutputStream failed after a refusal`,
          {
            error: errorPayload,
            source: `${this.name}.structuredOutputStream`,
          },
        )
        yield refusalError()
        return
      }

      // Conditional `code` spread keeps the wire shape spec-compliant under
      // `exactOptionalPropertyTypes`: AG-UI's `RunErrorEvent.code` is `string?`
      // (absent vs explicit `undefined` matter).
      const resolvedCode = isAbort ? 'aborted' : errorPayload.code
      const rawEvent = isAbort ? undefined : toRunErrorRawEvent(error)
      const retryAfterMs = isAbort ? undefined : toRetryAfterMs(error)
      // Log before RUN_ERROR: chat() closes this generator at that yield.
      if (!isAbort) {
        chatOptions.logger.errors(`${this.name}.structuredOutputStream fatal`, {
          error: errorPayload,
          source: `${this.name}.structuredOutputStream`,
        })
      }
      yield {
        type: EventType.RUN_ERROR,
        metadata: this.sourceMetadata(
          chatOptions.model,
          isAbort ? 'aborted' : 'error',
        ),
        runId: aguiState.runId,
        model: lastModel || chatOptions.model,
        timestamp: Date.now(),
        message: errorPayload.message,
        ...(resolvedCode !== undefined && { code: resolvedCode }),
        ...(rawEvent !== undefined && { rawEvent }),
        ...(retryAfterMs !== undefined && { retryAfterMs }),
        ...(!isAbort && toRunErrorDetails(error)),
        error: {
          message: errorPayload.message,
          ...(resolvedCode !== undefined && { code: resolvedCode }),
        },
        ...(lastUsage && { usage: lastUsage }),
      }
    }
  }

  /**
   * `toRunErrorPayload`, with `code` set to `CONTEXT_OVERFLOW_CODE` when the
   * provider says the input does not fit in the model's context window.
   */
  protected runErrorPayload(
    error: unknown,
    fallbackMessage: string,
  ): { message: string; code: string | undefined } {
    if (this.isAbortError(error)) {
      return { message: 'Request aborted', code: 'aborted' }
    }
    const payload = toRunErrorPayload(error, fallbackMessage)
    return this.isContextOverflow(payload)
      ? { ...payload, code: CONTEXT_OVERFLOW_CODE }
      : payload
  }

  /**
   * True when a provider error says the input does not fit in the context
   * window. OpenAI sends `code: 'context_length_exceeded'`. Override this for
   * a provider that reports it another way.
   */
  protected isContextOverflow(error: {
    message: string
    code: string | undefined
  }): boolean {
    return error.code === 'context_length_exceeded'
  }

  /**
   * Cross-SDK abort detection for `structuredOutputStream`. Default duck-types
   * on `name === 'APIUserAbortError'` (OpenAI SDK), `code === 'ERR_CANCELED'`,
   * and standard `AbortError`s. Subclasses with proprietary error types (e.g.
   * `@openrouter/sdk`'s `RequestAbortedError`) override to extend the check.
   */
  protected isAbortError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const e = error as {
      name?: unknown
      code?: unknown
      constructor?: { name?: unknown }
    }
    return (
      // The openai client's APIUserAbortError leaves `name` as 'Error'.
      error instanceof APIUserAbortError ||
      // An injected client from another copy of `openai` has its own class.
      e.constructor?.name === 'APIUserAbortError' ||
      e.name === 'APIUserAbortError' ||
      e.name === 'AbortError' ||
      e.code === 'ERR_CANCELED'
    )
  }

  /**
   * Strict conversion plus the inverse null-widening map for this request.
   * Override this when schema conversion changes, so tool-input undo matches
   * the wire schema.
   */
  protected makeStructuredOutputCompatibleWithMap(
    schema: Record<string, any>,
    originalRequired?: Array<string>,
    options?: StrictSchemaOptions,
  ): StructuredOutputCompatibility {
    return makeStructuredOutputCompatibleWithMap(
      schema,
      originalRequired,
      options,
    )
  }

  /** Undo strict-mode nulls before the engine checks recorded arguments. */
  normalizeToolInput(
    toolName: string,
    input: unknown,
    tools: ReadonlyArray<AnyTool> | undefined,
  ): unknown {
    if (!this.strictTools) return input
    return createToolInputNormalizer(tools, (schema, required, options) =>
      this.makeStructuredOutputCompatibleWithMap(schema, required, options),
    )(toolName, input)
  }

  /**
   * Applies provider-specific transformations for structured output compatibility.
   * Override `makeStructuredOutputCompatibleWithMap` when you need the inverse map
   * to match the wire schema.
   */
  protected makeStructuredOutputCompatible(
    schema: Record<string, any>,
    originalRequired?: Array<string>,
    options?: StrictSchemaOptions,
  ): Record<string, any> {
    return this.makeStructuredOutputCompatibleWithMap(
      schema,
      originalRequired,
      options,
    ).schema
  }

  /**
   * Undo the strict response format's rewrites: synthesized nulls and records
   * sent as key/value lists.
   * Uses the same conversion options as the request, so a schema that stayed
   * non-strict on the wire is left alone.
   */
  protected restoreStructuredRecords(
    value: unknown,
    schema: Record<string, any>,
  ): unknown {
    const options = structuredOutputSchemaOptions(schema)
    if (!options) return value
    return restoreStrictValue(
      value,
      this.makeStructuredOutputCompatibleWithMap(
        schema,
        Array.isArray(schema.required)
          ? (schema.required as Array<string>)
          : undefined,
        options,
      ),
    )
  }

  /**
   * Undo structured-output wire rewrites before the engine validates the
   * result. The engine calls this for every structured-output path, so it
   * is the only place a record list is restored.
   */
  normalizeStructuredOutput(
    data: unknown,
    schema: Record<string, any>,
  ): unknown {
    return this.restoreStructuredRecords(data, schema)
  }

  /**
   * `true` when this model takes `json_object` and rejects strict
   * `json_schema`. Subclasses answer from their model catalog. Default `false`.
   */
  protected modelPrefersJsonObject(_model: string): boolean {
    return false
  }

  /** JSON mode when `modelOptions` sets it or the model catalog needs it. */
  protected usesJsonObject(options: {
    model: string
    modelOptions?: unknown
  }): boolean {
    return (
      explicitJsonObject(options.modelOptions) ||
      this.modelPrefersJsonObject(options.model)
    )
  }

  protected chatCompletionsResponseFormat(
    jsonMode: boolean,
    schema: Record<string, any>,
    options?: StrictSchemaOptions,
  ):
    | { type: 'json_object' }
    | {
        type: 'json_schema'
        json_schema: {
          name: string
          schema: Record<string, any>
          strict: true
        }
      } {
    if (jsonMode) {
      return { type: 'json_object' }
    }
    return {
      type: 'json_schema',
      json_schema: {
        name: 'structured_output',
        schema: this.makeStructuredOutputCompatible(
          schema,
          Array.isArray(schema.required)
            ? (schema.required as Array<string>)
            : undefined,
          options,
        ),
        strict: true,
      },
    }
  }

  /**
   * Extract reasoning content from a stream chunk. Default returns
   * `undefined` because the OpenAI Chat Completions chunk shape doesn't
   * carry reasoning. The chunk param is typed `unknown` so an override can
   * narrow to its own SDK chunk type without an `as` dance — the base only
   * passes through `processStreamChunks`'s structurally-iterated chunk.
   */
  protected extractReasoning(_chunk: unknown): { text: string } | undefined {
    return undefined
  }

  /**
   * Final shaping pass applied to parsed structured-output JSON before it is
   * returned to the caller. Default is a passthrough.
   *
   * Provider `null`s are no longer stripped here: strict-mode null-widening is
   * now undone precisely by the engine (`undoNullWidening`, driven by the
   * schema's null-widening map) the moment the result is captured, so a blind
   * `transformNullsToUndefined` at the adapter would only destroy genuine
   * `.nullable()` nulls. Subclasses may still override to remap or reshape the
   * provider's structured output.
   */
  protected transformStructuredOutput(parsed: unknown): unknown {
    return parsed
  }

  /**
   * Processes streamed chunks from the Chat Completions API and yields AG-UI events.
   * Override this in subclasses to handle provider-specific stream behavior.
   */
  protected async *processStreamChunks(
    stream: AsyncIterable<ChatCompletionChunk>,
    options: TextOptions,
    aguiState: ChatStreamState,
  ): AsyncIterable<AdapterYieldChunk> {
    const normalizeToolInput = createToolInputNormalizer(
      this.strictTools ? options.tools : undefined,
      (schema, required, recordOptions) =>
        this.makeStructuredOutputCompatibleWithMap(
          schema,
          required,
          recordOptions,
        ),
    )
    let accumulatedContent = ''
    let refusal = ''
    let hasEmittedTextMessageStart = false
    let lastModel: string | undefined
    let lastResponseId: string | undefined
    // Track usage from any chunk that carries it. With
    // `stream_options: { include_usage: true }` OpenAI emits a terminal chunk
    // whose `choices` is `[]` and only the `usage` field is populated; the
    // earlier `finish_reason` chunk does NOT include token counts. We must
    // therefore defer RUN_FINISHED until the iterator is exhausted so we can
    // pick up usage from the trailing chunk regardless of arrival order.
    let lastUsage: TokenUsage | undefined
    const refusalError = (): AdapterYieldChunk => ({
      type: EventType.RUN_ERROR,
      metadata: this.sourceMetadata(options.model),
      runId: aguiState.runId,
      model: lastModel || options.model,
      timestamp: Date.now(),
      message: refusal,
      code: 'refusal',
      error: { message: refusal, code: 'refusal' },
      ...(lastUsage && { usage: lastUsage }),
    })
    let endsWithUsageOnlyChunk = false
    let pendingFinishReason:
      | ChatCompletionChunk['choices'][number]['finish_reason']
      | undefined

    // Track tool calls being streamed (arguments come in chunks)
    const toolCallsInProgress = new Map<
      number,
      {
        id: string
        name: string
        arguments: string
        started: boolean // Track if TOOL_CALL_START has been emitted
      }
    >()
    // Resolved index plus accumulated id and name. Used when a later delta omits index.
    let latestToolCall: { index: number; id: string; name: string } | undefined

    // Reasoning lifecycle (driven by extractReasoning() hook — see method
    // docs). The base wire format (OpenAI Chat Completions) has no reasoning,
    // so these stay unused for openai/grok/groq. OpenRouter etc. opt in.
    let reasoningMessageId: string | undefined
    // Track whether ANY tool call lifecycle was actually completed across the
    // entire stream. Lets us downgrade a `tool_calls` finish_reason to `stop`
    // when the upstream signalled tool calls but never produced a complete
    // start/end pair — emitting RUN_FINISHED { finishReason: 'tool_calls' }
    // with no matching TOOL_CALL_END would leave consumers waiting for tool
    // results that never arrive.
    let emittedAnyToolCallEnd = false

    try {
      for await (const chunk of stream) {
        endsWithUsageOnlyChunk = !chunk.choices?.length && chunk.usage != null
        const choiceForLog = chunk.choices?.[0]
        options.logger.provider(
          `provider=${this.name} finish_reason=${choiceForLog?.finish_reason ?? 'none'} hasContent=${!!choiceForLog?.delta.content} hasToolCalls=${!!choiceForLog?.delta.tool_calls} hasUsage=${!!chunk.usage}`,
          { provider: this.name, model: chunk.model },
        )

        // Capture usage from any chunk (including the terminal usage-only
        // chunk emitted when `stream_options.include_usage` is on).
        if (chunk.usage) {
          lastUsage = this.chatCompletionsTokenUsage(chunk.usage, chunk)
        }
        if (chunk.id) lastResponseId = chunk.id
        if (chunk.model) {
          lastModel = chunk.model
        }

        // Emit RUN_STARTED on the first chunk of any kind so callers see a
        // run lifecycle even on streams that arrive entirely as usage-only
        // (no choices). Without this, a usage-first stream would skip
        // RUN_STARTED via `if (!choice) continue` below and the post-loop
        // synthetic block would also skip RUN_FINISHED (it gates on
        // `hasEmittedRunStarted`).
        if (!aguiState.hasEmittedRunStarted) {
          aguiState.hasEmittedRunStarted = true
          yield {
            type: EventType.RUN_STARTED,
            metadata: this.sourceMetadata(options.model),
            runId: aguiState.runId,
            threadId: aguiState.threadId,
            model: chunk.model || options.model,
            timestamp: Date.now(),
            parentRunId: options.parentRunId,
          }
        }

        // Reasoning content (extractReasoning() hook). Run before reading
        // choice/delta so reasoning-only chunks (no `choices`) still drive
        // the REASONING_* lifecycle on providers that send reasoning out of
        // band. The base default returns undefined.
        const reasoning = this.extractReasoning(chunk)
        if (reasoning && reasoning.text) {
          if (!reasoningMessageId) {
            reasoningMessageId = generateId(this.name)
            yield {
              type: EventType.REASONING_START,
              messageId: reasoningMessageId,
              model: chunk.model || options.model,
              timestamp: Date.now(),
            }
            yield {
              type: EventType.REASONING_MESSAGE_START,
              messageId: reasoningMessageId,
              role: 'reasoning' as const,
              model: chunk.model || options.model,
              timestamp: Date.now(),
            }
          }
          yield {
            type: EventType.REASONING_MESSAGE_CONTENT,
            messageId: reasoningMessageId,
            delta: reasoning.text,
            model: chunk.model || options.model,
            timestamp: Date.now(),
          }
        }

        const choice = chunk.choices?.[0]

        if (!choice) continue

        const delta = choice.delta
        if (delta.refusal) refusal += delta.refusal
        const deltaContent: unknown = delta.content
        const deltaToolCalls = delta.tool_calls

        // Fail loud on a non-string content. Text would show it as
        // "[object Object]".
        if (deltaContent != null && typeof deltaContent !== 'string') {
          throw new Error(
            `invalid choices[0].delta.content: expected a string, null, or an omitted field; received ${Array.isArray(deltaContent) ? 'an array' : 'an object'}`,
          )
        }

        // Handle content delta
        if (deltaContent) {
          // Close reasoning before text starts so consumers see a clean
          // REASONING_END before any TEXT_MESSAGE_START.
          if (reasoningMessageId) {
            yield {
              type: EventType.REASONING_MESSAGE_END,
              messageId: reasoningMessageId,
              model: chunk.model || options.model,
              timestamp: Date.now(),
            }
            yield {
              type: EventType.REASONING_END,
              messageId: reasoningMessageId,
              model: chunk.model || options.model,
              timestamp: Date.now(),
            }
            // Reasoning after this text opens a new block.
            reasoningMessageId = undefined
          }

          // Emit TEXT_MESSAGE_START on first text content
          if (!hasEmittedTextMessageStart) {
            hasEmittedTextMessageStart = true
            yield {
              type: EventType.TEXT_MESSAGE_START,
              messageId: aguiState.messageId,
              model: chunk.model || options.model,
              timestamp: Date.now(),
              role: 'assistant',
            }
          }

          accumulatedContent += deltaContent

          // Emit AG-UI TEXT_MESSAGE_CONTENT
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: aguiState.messageId,
            model: chunk.model || options.model,
            timestamp: Date.now(),
            delta: deltaContent,
            content: accumulatedContent,
          }
        }

        // Handle tool calls - they come in as deltas
        if (deltaToolCalls) {
          for (const toolCallDelta of deltaToolCalls) {
            // Some providers omit `index`. A missing index starts the next call
            // when the id differs and the latest call already has an id, when
            // an id arrives with a different name while the latest id is still
            // empty, or when a name with no id differs from the latest name.
            // ponytail: two calls of the same tool, both name-first and with no
            // id, still share a slot. An index or an id is required to split them.
            const deltaName = toolCallDelta.function?.name
            const startsNext =
              latestToolCall !== undefined &&
              ((!!toolCallDelta.id &&
                !!latestToolCall.id &&
                toolCallDelta.id !== latestToolCall.id) ||
                (!!toolCallDelta.id &&
                  !latestToolCall.id &&
                  !!deltaName &&
                  !!latestToolCall.name &&
                  deltaName !== latestToolCall.name) ||
                (!toolCallDelta.id &&
                  !!deltaName &&
                  !!latestToolCall.name &&
                  deltaName !== latestToolCall.name))
            let index =
              typeof toolCallDelta.index === 'number'
                ? toolCallDelta.index
                : latestToolCall === undefined
                  ? 0
                  : startsNext
                    ? latestToolCall.index + 1
                    : latestToolCall.index
            if (typeof toolCallDelta.index !== 'number' && startsNext) {
              while (toolCallsInProgress.has(index)) index += 1
            }

            // Initialize or update the tool call in progress
            let toolCall = toolCallsInProgress.get(index)
            if (!toolCall) {
              toolCall = {
                id: toolCallDelta.id || '',
                name: toolCallDelta.function?.name || '',
                arguments: '',
                started: false,
              }
              toolCallsInProgress.set(index, toolCall)
            }

            // Update with any new data from the delta
            if (toolCallDelta.id) {
              toolCall.id = toolCallDelta.id
            }
            if (toolCallDelta.function?.name) {
              toolCall.name = toolCallDelta.function.name
            }
            latestToolCall = {
              index,
              id: toolCall.id,
              name: toolCall.name,
            }
            if (toolCallDelta.function?.arguments) {
              toolCall.arguments += toolCallDelta.function.arguments
            }

            // Emit TOOL_CALL_START when we have id and name
            if (toolCall.id && toolCall.name && !toolCall.started) {
              toolCall.started = true
              yield {
                type: EventType.TOOL_CALL_START,
                toolCallId: toolCall.id,
                toolCallName: toolCall.name,
                parentMessageId: aguiState.messageId,
                model: chunk.model || options.model,
                timestamp: Date.now(),
                index,
              }
            }

            // Emit TOOL_CALL_ARGS for argument deltas
            if (toolCallDelta.function?.arguments && toolCall.started) {
              yield {
                type: EventType.TOOL_CALL_ARGS,
                toolCallId: toolCall.id,
                model: chunk.model || options.model,
                timestamp: Date.now(),
                delta: toolCallDelta.function.arguments,
              }
            }
          }
        }

        // Handle finish reason. We DO emit TOOL_CALL_END and TEXT_MESSAGE_END
        // here because the corresponding _START events have already fired,
        // and tool execution downstream wants to begin as soon as possible.
        // RUN_FINISHED is deferred until the iterator is fully exhausted so
        // we can capture the trailing usage chunk that arrives AFTER this
        // chunk when stream_options.include_usage is on.
        if (choice.finish_reason) {
          if (
            choice.finish_reason === 'tool_calls' ||
            toolCallsInProgress.size > 0
          ) {
            for (const [, toolCall] of toolCallsInProgress) {
              // Skip tool calls that never emitted TOOL_CALL_START — emitting
              // a stray TOOL_CALL_END here would violate AG-UI lifecycle
              // (END without matching START) for partial deltas where the
              // upstream never sent both id and name.
              if (!toolCall.started) continue

              // Leave malformed arguments for the core's tool-error handling.
              // An undefined input preserves the accumulated argument string.
              // Non-object JSON still normalizes to {}.
              let parsedInput: unknown = {}
              if (toolCall.arguments) {
                try {
                  const parsed: unknown = JSON.parse(toolCall.arguments)
                  parsedInput = normalizeToolInput(
                    toolCall.name,
                    parsed && typeof parsed === 'object' ? parsed : {},
                  )
                } catch (parseError) {
                  options.logger.errors(
                    `${this.name}.processStreamChunks tool-args JSON parse failed`,
                    {
                      error: toRunErrorPayload(
                        parseError,
                        `tool ${toolCall.name} (${toolCall.id}) returned malformed JSON arguments`,
                      ),
                      source: `${this.name}.processStreamChunks`,
                      toolCallId: toolCall.id,
                      toolName: toolCall.name,
                      rawArguments: toolCall.arguments,
                    },
                  )
                  parsedInput = undefined
                }
              }

              // Emit AG-UI TOOL_CALL_END
              yield {
                type: EventType.TOOL_CALL_END,
                toolCallId: toolCall.id,
                toolCallName: toolCall.name,
                model: chunk.model || options.model,
                timestamp: Date.now(),
                args: toolCall.arguments,
                ...(parsedInput !== undefined && { input: parsedInput }),
              }
              emittedAnyToolCallEnd = true
            }
            // Clear tool-call state after emission so a subsequent
            // `finish_reason: 'stop'` chunk (or the post-loop synthetic
            // block) doesn't see lingering entries and misreport the finish.
            toolCallsInProgress.clear()
          }

          // Emit TEXT_MESSAGE_END if we had text content
          if (hasEmittedTextMessageStart) {
            yield {
              type: EventType.TEXT_MESSAGE_END,
              messageId: aguiState.messageId,
              model: chunk.model || options.model,
              timestamp: Date.now(),
            }
            hasEmittedTextMessageStart = false
          }

          // Remember the upstream finish_reason; RUN_FINISHED is emitted at
          // end-of-stream so we pick up the trailing usage-only chunk too.
          pendingFinishReason = choice.finish_reason
        }
      }

      // The body had no event at all, for example an HTML page or a JSON error
      // with status 200. The catch below reports it. An abort also ends the
      // body, but that is not an error.
      if (
        !aguiState.hasEmittedRunStarted &&
        !options.request?.signal?.aborted
      ) {
        throw Object.assign(
          new Error(
            `${this.name}.chatStream ended before the provider sent any event`,
          ),
          { code: 'incomplete-stream' },
        )
      }

      // Drain lifecycles before classifying the exhausted stream. Waiting for
      // EOF also preserves usage that arrives after the finish_reason chunk.
      if (aguiState.hasEmittedRunStarted) {
        // Close any started tool calls that never got finish_reason. A
        // truncated stream that emitted TOOL_CALL_START but never reached
        // finish_reason would otherwise leave consumers with an unbalanced
        // start. Skip non-started entries (no matching START to close).
        let pendingToolCount = 0
        for (const [, toolCall] of toolCallsInProgress) {
          if (!toolCall.started) continue
          let parsedInput: unknown = {}
          if (toolCall.arguments) {
            try {
              const parsed: unknown = JSON.parse(toolCall.arguments)
              parsedInput = normalizeToolInput(
                toolCall.name,
                parsed && typeof parsed === 'object' ? parsed : {},
              )
            } catch (parseError) {
              // Preserve malformed arguments for the core, as on finish_reason.
              options.logger.errors(
                `${this.name}.processStreamChunks tool-args JSON parse failed (drain)`,
                {
                  error: toRunErrorPayload(
                    parseError,
                    `tool ${toolCall.name} (${toolCall.id}) returned malformed JSON arguments`,
                  ),
                  source: `${this.name}.processStreamChunks`,
                  toolCallId: toolCall.id,
                  toolName: toolCall.name,
                  rawArguments: toolCall.arguments,
                },
              )
              parsedInput = undefined
            }
          }
          yield {
            type: EventType.TOOL_CALL_END,
            toolCallId: toolCall.id,
            toolCallName: toolCall.name,
            model: lastModel || options.model,
            timestamp: Date.now(),
            args: toolCall.arguments,
            ...(parsedInput !== undefined && { input: parsedInput }),
          }
          pendingToolCount += 1
          emittedAnyToolCallEnd = true
        }
        toolCallsInProgress.clear()

        // Make sure the text message lifecycle is closed even on early
        // termination paths where finish_reason never arrives.
        if (hasEmittedTextMessageStart) {
          yield {
            type: EventType.TEXT_MESSAGE_END,
            messageId: aguiState.messageId,
            model: lastModel || options.model,
            timestamp: Date.now(),
          }
        }

        // Close any reasoning lifecycle that text never closed (no text
        // content arrived, or the stream cut off before text started).
        if (reasoningMessageId) {
          yield {
            type: EventType.REASONING_MESSAGE_END,
            messageId: reasoningMessageId,
            model: lastModel || options.model,
            timestamp: Date.now(),
          }
          yield {
            type: EventType.REASONING_END,
            messageId: reasoningMessageId,
            model: lastModel || options.model,
            timestamp: Date.now(),
          }
        }

        if (refusal) {
          yield refusalError()
          return
        }

        // Preserve the historical usage-only tail fallback. The SDK consumes
        // [DONE], so this compatibility path cannot verify that marker.
        if (!pendingFinishReason && !endsWithUsageOnlyChunk) {
          const message =
            'Chat Completions stream ended without a finish_reason or usage-only tail'
          yield {
            type: EventType.RUN_ERROR,
            metadata: this.sourceMetadata(options.model),
            runId: aguiState.runId,
            model: lastModel || options.model,
            timestamp: Date.now(),
            message,
            code: 'incomplete-stream',
            error: { message, code: 'incomplete-stream' },
            ...(lastUsage && { usage: lastUsage }),
          }
          return
        }

        // An unknown finish_reason must not end the run as a success.
        if (
          pendingFinishReason &&
          ![
            'stop',
            'length',
            'content_filter',
            'tool_calls',
            'function_call',
          ].includes(pendingFinishReason)
        ) {
          const message = `Provider finish_reason: ${pendingFinishReason}`
          yield {
            type: EventType.RUN_ERROR,
            metadata: this.sourceMetadata(options.model),
            runId: aguiState.runId,
            model: lastModel || options.model,
            timestamp: Date.now(),
            message,
            error: { message },
            ...(lastUsage && { usage: lastUsage }),
          }
          return
        }

        // Map upstream finish_reason to AG-UI's narrower vocabulary.
        // Collapsing length / content_filter to 'stop' would hide why the
        // run terminated — surface it instead. A tool call cut off by
        // `length` still emits TOOL_CALL_END (so the lifecycle balances),
        // but that must not win over `length`: the core would treat the
        // unfinished arguments as a parse error and call the model again.
        // Use `tool_calls` only when a TOOL_CALL_END was actually emitted:
        // an upstream that signalled `tool_calls` but never produced a
        // started/ended pair must NOT surface `tool_calls` here, since
        // downstream consumers wait for tool results that would never
        // arrive. OpenAI's legacy `function_call` value (from the v1
        // function-calling API) is normalized to `tool_calls`.
        const finishReason: NonNullable<AdapterYieldChunk['finishReason']> =
          pendingFinishReason === 'length'
            ? 'length'
            : emittedAnyToolCallEnd
              ? 'tool_calls'
              : pendingFinishReason === 'tool_calls'
                ? 'stop'
                : pendingFinishReason === 'function_call'
                  ? 'tool_calls'
                  : (pendingFinishReason ?? 'stop')

        // Conditional `usage` spread: AG-UI's `RunFinishedEvent.usage` is
        // optional with no `| undefined`; omit the key entirely when no usage
        // arrived rather than emitting `usage: undefined`.
        yield {
          type: EventType.RUN_FINISHED,
          ...(lastResponseId ? { responseId: lastResponseId } : {}),
          runId: aguiState.runId,
          threadId: aguiState.threadId,
          model: lastModel || options.model,
          timestamp: Date.now(),
          ...(lastUsage && { usage: lastUsage }),
          finishReason,
        }
      }
    } catch (error: unknown) {
      // A refusal wins over a later stream error. A caller abort stays an
      // abort.
      if (refusal && !this.isAbortError(error)) {
        options.logger.errors(
          `${this.name}.processStreamChunks failed after a refusal`,
          {
            error: this.runErrorPayload(
              error,
              `${this.name}.processStreamChunks failed`,
            ),
            source: `${this.name}.processStreamChunks`,
          },
        )
        yield refusalError()
        return
      }

      yield* this.handleChatStreamError(
        error,
        options,
        aguiState,
        'processStreamChunks',
        lastUsage,
      )
    }
  }

  /**
   * The model's reasoning data for `chat({ reasoning })`. The default is
   * none, so the base sends no reasoning field. A subclass returns the
   * model's entry from the reasoning map in its `model-meta.ts`.
   */
  protected modelReasoning(_model: string): ModelReasoning | undefined {
    return undefined
  }

  /**
   * The `stream_options` of a streaming request. The default asks for the
   * usage-only tail chunk. A subclass returns `undefined` for a backend that
   * rejects the field (it then sends usage on its own, or none).
   */
  protected streamOptions(
    _model: string,
  ): OpenAI.Chat.Completions.ChatCompletionStreamOptions | undefined {
    return { include_usage: true }
  }

  /**
   * Maps common TextOptions to Chat Completions API request format.
   * Override this in subclasses to add provider-specific options.
   */
  protected mapOptionsToRequest(
    options: TextOptions,
  ): ChatCompletionCreateParamsStreaming {
    if (this.strictFallbackWarning) {
      warnStrictFallback(options.tools, options.logger)
    }
    const tools = options.tools
      ? convertToolsToChatCompletionsFormat(
          options.tools,
          this.makeStructuredOutputCompatible.bind(this),
          this.strictTools,
        )
      : undefined

    // Build messages array with system prompts
    const messages: Array<ChatCompletionMessageParam> = []

    // Add system prompts first
    const systemPrompts = normalizeSystemPrompts(options.systemPrompts)
    if (systemPrompts.length > 0) {
      messages.push({
        role: 'system',
        content: systemPrompts.map((p) => p.content).join('\n'),
      })
    }

    // History from another model loses its signatures, and its tool IDs are
    // rewritten to a shape this API accepts. Each call stays paired.
    const replay = transformMessagesForReplay(
      options.messages,
      {
        provider: this.provider ?? this.name,
        api: this.api,
        model: options.model,
      },
      (id, { attempt }) => {
        if (attempt > 0) {
          const hash = hashToolCallId(`${id}:${attempt}`).slice(0, 8)
          return `${
            id
              .split('|')[0]
              ?.replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 31) || 'call'
          }_${hash}`
        }
        if (id.includes('|')) {
          const separator = id.indexOf('|')
          const call = id.slice(0, separator).replace(/[^a-zA-Z0-9_-]/g, '_')
          const item = id.slice(separator + 1).replace(/[^a-zA-Z0-9_-]/g, '_')
          const combined = item ? `${call}_${item}` : call
          return combined.length <= 40
            ? combined
            : `${call.slice(0, 31)}_${hashToolCallId(id).slice(0, 8)}`
        }
        return (this.provider ?? this.name) === 'openai' ? id.slice(0, 40) : id
      },
    )
    // Tool messages cannot carry images. The images of a run of tool results
    // go in one user message after that run. Other media in a tool result is
    // not sent.
    const toolImages: Array<ChatCompletionContentPart> = []
    for (const message of replay.messages) {
      if (message.role !== 'tool' && toolImages.length > 0)
        messages.push({ role: 'user', content: toolImages.splice(0) })
      messages.push(this.convertMessage(message))
      if (
        message.role === 'tool' &&
        Array.isArray(message.content) &&
        (this.inputModalities?.includes('image') ?? true)
      ) {
        for (const part of message.content) {
          const image = part.type === 'image' && this.convertContentPart(part)
          if (image) toolImages.push(image)
        }
      }
    }
    if (toolImages.length > 0)
      messages.push({ role: 'user', content: toolImages })

    const modelOptions = chatCompletionsModelOptions(options.modelOptions)

    // Native combined mode (issue #605): when the engine threads
    // `outputSchema` through TextOptions, the adapter declared
    // `supportsCombinedToolsAndSchema` and the schema is already JSON Schema
    // (pre-converted at the activity boundary). Wire it into
    // `response_format` alongside any `tools`. Modern OpenAI-compatible
    // Chat Completions accepts both together and emits the schema-
    // constrained text on the natural final turn.
    // JSON mode is never combined (see `supportsCombinedToolsAndSchema`).
    // A caller's own `json_object` reaches the request through the
    // `modelOptions` spread.
    const combinedSchema = this.usesJsonObject(options)
      ? undefined
      : (options.outputSchema as Record<string, unknown> | undefined)
    const responseFormat = combinedSchema
      ? {
          response_format: this.chatCompletionsResponseFormat(
            false,
            combinedSchema,
            structuredOutputSchemaOptions(combinedSchema),
          ),
        }
      : undefined

    // `chat({ toolChoice })` is sent only when the request has tools. It goes
    // before the `modelOptions` spread, so a `tool_choice` there wins.
    const toolChoiceField =
      tools?.length && options.toolChoice !== undefined
        ? { tool_choice: toChatCompletionsToolChoice(options.toolChoice) }
        : undefined

    // `modelOptions` is the sole sampling surface: callers set provider-native
    // wire names (`temperature`, `top_p`, `max_tokens`/`max_completion_tokens`)
    // there and they flow through the spread below. The root
    // `temperature`/`topP`/`maxTokens` fields are intentionally NOT read here.
    const params: ChatCompletionCreateParamsStreaming = {
      ...toolChoiceField,
      ...modelOptions,
      model: options.model,
      messages,
      // Conditional spread: `tools: undefined` would clobber any
      // modelOptions.tools the caller set above.
      ...(tools &&
        tools.length > 0 && {
          tools,
        }),
      ...(responseFormat ?? {}),
      stream: true,
    }
    // `chat({ reasoning })`: the model's effort for the level. The SDK type
    // does not list every provider's effort values, so the field goes on
    // with Object.assign.
    const reasoning = resolveReasoning(
      options.reasoning,
      this.modelReasoning(options.model),
    )
    if (reasoning?.value) {
      Object.assign(params, { reasoning_effort: reasoning.value })
    }
    return params
  }

  /**
   * Modern OpenAI-compatible Chat Completions APIs support `tools` and
   * `response_format: json_schema` together in a single streaming request
   * (per issue #605). Subclasses can override — Groq, for instance, must
   * return `false` because its API rejects schema + tools + stream with a
   * 400.
   */
  supportsCombinedToolsAndSchema(modelOptions?: unknown): boolean {
    // JSON mode sends the schema as a system prompt on a separate
    // structured-output request, not on the tool-calling turns.
    return !this.usesJsonObject({ model: this.model, modelOptions })
  }

  /**
   * Converts a single ModelMessage to the Chat Completions API message format.
   * Override this in subclasses to handle provider-specific message formats.
   */
  protected convertMessage(message: ModelMessage): ChatCompletionMessageParam {
    // Handle tool messages
    if (message.role === 'tool') {
      // A Chat Completions `tool` message carries text only. For a result
      // with images, the text parts go here and `mapOptionsToRequest` sends
      // the images in a user message after the tool results. Other
      // `Array<ContentPart>` results are JSON-stringified, text-only arrays
      // included.
      const content = message.content
      return {
        role: 'tool',
        tool_call_id: message.toolCallId || '',
        content:
          typeof content === 'string'
            ? content
            : Array.isArray(content) &&
                content.some((part) => part.type === 'image')
              ? this.extractTextContent(content) ||
                ((this.inputModalities?.includes('image') ?? true)
                  ? '(see attached image)'
                  : '(image omitted: this model has no image input)')
              : JSON.stringify(content),
      }
    }

    // Handle assistant messages
    if (message.role === 'assistant') {
      const toolCalls = message.toolCalls?.map((tc) => ({
        id: tc.id,
        type: 'function' as const,
        function: {
          name: tc.function.name,
          arguments:
            typeof tc.function.arguments === 'string'
              ? tc.function.arguments
              : JSON.stringify(tc.function.arguments),
        },
      }))
      const hasToolCalls = !!toolCalls && toolCalls.length > 0
      const textContent = this.extractTextContent(message.content)

      // Per the OpenAI Chat Completions contract, an assistant message that
      // only carries tool_calls should have `content: null` (or omit content)
      // rather than `content: ''`. Empty-string content interacts oddly with
      // tokenization on some backends; null is the documented shape.
      return {
        role: 'assistant',
        content: hasToolCalls && !textContent ? null : textContent,
        ...(hasToolCalls ? { tool_calls: toolCalls } : {}),
      }
    }

    // Handle user messages - support multimodal content
    const contentParts = this.normalizeContent(message.content)

    // If only text, use simple string format
    if (contentParts.length === 1 && contentParts[0]?.type === 'text') {
      const text = contentParts[0].content
      if (text.length === 0) {
        // Single empty text part is the same fail-loud condition as below —
        // an empty paid request mask a real intent (caller passed `null`/'',
        // or an upstream step normalised everything to an empty string).
        throw new Error(
          `User message for ${this.name} has empty text content. ` +
            `Empty user messages would produce a paid request with no input; ` +
            `provide non-empty content or omit the message.`,
        )
      }
      return {
        role: 'user',
        content: text,
      }
    }

    // Otherwise, use array format for multimodal. Fail fast on unsupported
    // content parts rather than silently dropping them — a message of all
    // unsupported parts would otherwise turn into an empty user prompt and
    // mask a real capability mismatch.
    const parts: Array<ChatCompletionContentPart> = []
    for (const part of contentParts) {
      const converted = this.convertContentPart(part)
      if (!converted) {
        throw new Error(
          `Unsupported content part type for ${this.name}: ${part.type}. ` +
            `Override convertContentPart() in a subclass to handle this type, ` +
            `or remove it from the message.`,
        )
      }
      parts.push(converted)
    }

    if (parts.length === 0) {
      // The original message had no content parts at all (e.g. content was
      // explicitly null or []). Sending an empty user message to OpenAI
      // produces a paid request with no signal — fail loud instead.
      throw new Error(
        `User message for ${this.name} has no content parts. ` +
          `Empty user messages would produce a paid request with no input; ` +
          `provide at least one text/image/audio part or omit the message.`,
      )
    }

    return {
      role: 'user',
      content: parts,
    }
  }

  /**
   * Converts a single ContentPart to the Chat Completions API content part format.
   * Override this in subclasses to handle additional content types or provider-specific metadata.
   */
  protected convertContentPart(
    part: ContentPart,
  ): ChatCompletionContentPart | null {
    if (part.type === 'text') {
      return { type: 'text', text: part.content }
    }

    if (part.type === 'image') {
      const imageMetadata = part.metadata as
        | { detail?: 'auto' | 'low' | 'high' }
        | undefined

      if (isFileSource(part.source)) {
        // The Chat Completions API references images only by URL/data URI,
        // not by an uploaded file_id. Only mention the Responses alternative
        // for OpenAI itself — compatible providers built on this base have no
        // file_id-consuming endpoint at all.
        throw unsupportedFileSourceError(
          this.name,
          // Only OpenAI's own chat-completions adapter (name 'openai-chat')
          // has a Responses sibling to point at; other subclasses (Groq,
          // Bedrock, BytePlus, compatible providers) have no file_id surface.
          this.name === 'openai-chat'
            ? 'on the Chat Completions API — use the Responses adapter (openaiText) to reference an uploaded file by file_id'
            : 'on the Chat Completions API',
        )
      }

      // For base64 data, construct a data URI using the mimeType from source.
      // Default to a generic octet-stream MIME if the source didn't provide
      // one — interpolating `undefined` into the URI ("data:undefined;base64,
      // ...") would produce an invalid URI the API rejects.
      const imageValue = part.source.value
      const imageMime = part.source.mimeType || 'application/octet-stream'
      const imageUrl =
        part.source.type === 'data' && !imageValue.startsWith('data:')
          ? `data:${imageMime};base64,${imageValue}`
          : imageValue

      return {
        type: 'image_url',
        image_url: {
          url: imageUrl,
          detail: imageMetadata?.detail || 'auto',
        },
      }
    }

    if (part.type === 'document') {
      // Documents (PDF) are implemented on the Responses adapter, which maps
      // them to `input_file`. Model modality arrays are not endpoint-scoped,
      // so a document part can type-check for a model this adapter serves —
      // point callers at the supported path instead of a generic error.
      throw new Error(
        `${this.name} does not support document parts on the Chat Completions ` +
          `API; use the Responses adapter, which sends them as input_file.`,
      )
    }

    // Unsupported content type — subclasses can override to handle more types
    return null
  }

  /**
   * Normalizes message content to an array of ContentPart.
   * Handles backward compatibility with string content.
   */
  protected normalizeContent(
    content: string | null | undefined | Array<ContentPart>,
  ): Array<ContentPart> {
    if (content === null || content === undefined) {
      return []
    }
    if (typeof content === 'string') {
      return [{ type: 'text', content: content }]
    }
    return content
  }

  /**
   * Extracts text content from a content value that may be string, null, or ContentPart array.
   */
  protected extractTextContent(
    content: string | null | undefined | Array<ContentPart>,
  ): string {
    // Tool-call-only assistant turns (e.g. an approval resume replaying the
    // pending call) carry no text and arrive as `null` or `undefined`; both
    // must collapse to '' rather than crash on `.filter`.
    if (content === null || content === undefined) {
      return ''
    }
    if (typeof content === 'string') {
      return content
    }
    // It's an array of ContentPart
    return content
      .filter((p) => p.type === 'text')
      .map((p) => p.content)
      .join('')
  }
}
