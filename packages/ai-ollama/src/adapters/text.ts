import {
  EventType,
  isFileSource,
  normalizeSystemPrompts,
  unsupportedFileSourceError,
} from '@tanstack/ai'
import {
  resolveReasoning,
  tanstackMetadata,
  toRunErrorDetails,
  toRunErrorPayload,
  toRunErrorRawEvent,
  transformMessagesForReplay,
} from '@tanstack/ai/adapter-internals'
import { arrayBufferToBase64 } from '@tanstack/ai-utils'
import { BaseTextAdapter } from '@tanstack/ai/adapters'
import { buildOllamaUsage } from '../usage'
import {
  createOllamaFetchClient,
  generateId,
  getOllamaHostFromEnv,
  readChatStream,
} from '../utils'
import { ollamaPostApiChat } from '../generated/client/sdk'
import type {
  ChatMessage,
  OllamaPostApiChatBody,
  ToolCall as ToolCallBody,
} from '../generated/client/types'
import { convertToolsToProviderFormat } from '../tools/tool-converter'
import { OLLAMA_MODEL_REASONING, OLLAMA_TEXT_MODELS } from '../model-meta'
import type { OllamaClientConfig } from '../utils/client'

import type {
  OllamaChatModelOptionsByName,
  OllamaModelReasoningByName,
} from '../model-meta'
import type {
  StructuredOutputOptions,
  StructuredOutputResult,
} from '@tanstack/ai/adapters'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type {
  ChatRequest,
  ChatResponse,
  Ollama,
  Tool as OllamaTool,
  ToolCall,
} from 'ollama'
import type {
  AdapterYieldChunk,
  ModelReasoning,
  ReasoningRequest,
  TextOptions,
  Tool,
} from '@tanstack/ai'

// The SDK treats strings as possible file paths. Keep bytes until we know
// that the generated HTTP client will send the request.
type ImageBytes = Uint8Array<ArrayBuffer>
type LocalMessage = Omit<ChatMessage, 'images'> & { images?: Array<ImageBytes> }
type ChatBody = Omit<OllamaPostApiChatBody, 'messages'> & {
  messages: Array<LocalMessage>
}

export type OllamaTextModel =
  | (typeof OLLAMA_TEXT_MODELS)[number]
  | (string & {})

/**
 * The HTTP `status` of a failed request. The `ollama` SDK keeps it in
 * `status_code`, which `toRunErrorDetails` does not read.
 */
function ollamaRunErrorDetails(
  error: unknown,
): ReturnType<typeof toRunErrorDetails> {
  return error instanceof Error && 'status_code' in error
    ? toRunErrorDetails({ status: error.status_code })
    : {}
}

/**
 * Resolve model options for a specific model.
 * If the model has explicit options in the map, use those; otherwise use base options.
 */
type ResolveModelOptions<TModel extends string> =
  TModel extends keyof OllamaChatModelOptionsByName
    ? OllamaChatModelOptionsByName[TModel]
    : Omit<ChatRequest, 'think' | 'model'>

/**
 * The reasoning levels of a model, for `chat({ reasoning })`. A model name
 * that this package does not list gets the common on/off toggle. `never`: a
 * listed model that does not reason.
 */
type ResolveReasoning<TModel extends string> =
  TModel extends keyof OllamaModelReasoningByName
    ? OllamaModelReasoningByName[TModel]
    : TModel extends keyof OllamaChatModelOptionsByName
      ? never
      : { levels: 'off' | 'high'; budget: false }

/** The on/off toggle for a model name this package does not list. */
const UNLISTED_MODEL_REASONING: ModelReasoning = {
  levels: { off: 'false', high: 'true' },
  budget: false,
}

const LISTED_MODELS: ReadonlySet<string> = new Set(OLLAMA_TEXT_MODELS)

/**
 * Ollama's `think` for `chat({ reasoning })`: `true` or `false` for a model
 * with the on/off toggle, the level name for gpt-oss. A listed model with no
 * reasoning data sends nothing.
 */
function ollamaThink(
  request: ReasoningRequest | undefined,
  model: string,
): { think?: boolean | 'low' | 'medium' | 'high' } {
  const reasoning =
    OLLAMA_MODEL_REASONING[model] ??
    (LISTED_MODELS.has(model) ? undefined : UNLISTED_MODEL_REASONING)
  const value = resolveReasoning(request, reasoning)?.value
  if (value === 'true' || value === 'false') return { think: value === 'true' }
  if (value === 'low' || value === 'medium' || value === 'high') {
    return { think: value }
  }
  return {}
}

/**
 * Decodes an image source to bytes. ollama-js reads any image string that
 * names an existing local file from disk, so strings never reach it.
 */
function ollamaImageBytes(base64: string): ImageBytes {
  let binary: string
  try {
    binary = atob(base64)
  } catch {
    throw new Error('ollama image source is not valid base64.')
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/**
 * The bytes Ollama's `images` field takes, for a `url` image source. Ollama
 * does not fetch URLs, so only a base64 `data:` URL can be sent.
 */
function ollamaImageFromUrl(url: string): ImageBytes {
  // A URL fragment is not part of the data, so drop it before decoding.
  const hash = url.indexOf('#')
  const withoutFragment = hash === -1 ? url : url.slice(0, hash)
  const payload = /^data:[^,]*;base64,(.*)$/is.exec(withoutFragment)?.[1]
  if (payload === undefined) {
    throw new Error(
      'ollama does not fetch image URLs; pass a data source with the base64 ' +
        'bytes, or a base64 data: URL.',
    )
  }
  let base64: string
  try {
    base64 = decodeURIComponent(payload)
  } catch {
    throw new Error('ollama image data: URL has malformed percent-encoding.')
  }
  return ollamaImageBytes(base64)
}

/** Configuration for the Ollama text adapter. */
export interface OllamaTextConfig<
  TModel extends string = string,
> extends OllamaClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: ResolveModelOptions<TModel>
}

export interface OllamaTextAdapterOptions {
  model?: OllamaTextModel
  host?: string
}

/**
 * Default input modalities for Ollama models
 */
type OllamaInputModalities = readonly ['text', 'image']

/**
 * Default message metadata for Ollama
 */
type OllamaMessageMetadataByModality = {
  text: unknown
  image: unknown
  audio: unknown
  video: unknown
  document: unknown
}

/** What the `ollama` stream throws when the body ends before `done: true`. */
const MISSING_DONE_MESSAGE =
  'Did not receive done or success response in stream.'

/**
 * Reads `stream` to its end. A body cut before `done: true` also just ends it;
 * other errors are rethrown.
 */
async function* untilDone<T>(stream: AsyncIterable<T>): AsyncIterable<T> {
  try {
    yield* stream
  } catch (error: unknown) {
    if (!(error instanceof Error && error.message === MISSING_DONE_MESSAGE)) {
      throw error
    }
  }
}

/**
 * Ollama Text/Chat Adapter
 * A tree-shakeable chat adapter for Ollama
 *
 * Note: Ollama supports any model name as a string since models are loaded dynamically.
 * The predefined OllamaTextModels are common models but any string is accepted.
 */
export class OllamaTextAdapter<TModel extends string> extends BaseTextAdapter<
  TModel,
  ResolveModelOptions<TModel>,
  OllamaInputModalities,
  OllamaMessageMetadataByModality,
  ReadonlyArray<string>,
  unknown,
  never,
  ResolveReasoning<TModel>
> {
  override readonly kind = 'text' as const
  readonly name = 'ollama' as const
  override readonly api = 'ollama' as const

  /** An injected `ollama` client. Without one, the generated client sends. */
  private readonly client: Ollama | undefined
  private readonly clientConfig: OllamaClientConfig = {}

  constructor(
    hostOrClientOrConfig:
      | string
      | Ollama
      | OllamaTextConfig<TModel>
      | undefined,
    model: TModel,
  ) {
    const config =
      typeof hostOrClientOrConfig === 'object' &&
      !('chat' in hostOrClientOrConfig)
        ? hostOrClientOrConfig
        : undefined
    super({ defaultModelOptions: config?.defaultModelOptions }, model)
    if (
      typeof hostOrClientOrConfig === 'string' ||
      hostOrClientOrConfig === undefined
    ) {
      this.clientConfig = { host: hostOrClientOrConfig }
    } else if ('chat' in hostOrClientOrConfig) {
      // Ollama client instance (has a chat method)
      this.client = hostOrClientOrConfig
    } else {
      // OllamaTextConfig object. The generated client sends; an SDK client is
      // only used when the caller passes one.
      const { defaultModelOptions: _defaults, ...clientConfig } =
        hostOrClientOrConfig
      this.clientConfig = clientConfig
    }
  }

  /** Sends one chat request with the generated client. */
  private async postChat(
    options: TextOptions,
    body: ChatBody,
    signal: AbortSignal | undefined = options.request?.signal ?? undefined,
  ) {
    const { wrapFetch } = options
    const send = wrapFetch ? wrapFetch(fetch) : fetch
    const fetchWithSignal: typeof fetch = (input, init) =>
      send(input, {
        ...init,
        // The generated client also puts `signal` on the request. One signal
        // is enough: chatStream already combined the caller signal with the
        // one it aborts when the consumer stops.
        signal: signal ?? init?.signal,
      })
    const { response } = await ollamaPostApiChat({
      client: createOllamaFetchClient(this.clientConfig, fetchWithSignal),
      body: {
        ...body,
        messages: body.messages.map(({ images, ...message }) => ({
          ...message,
          ...(images && {
            images: images.map((image) => arrayBufferToBase64(image.buffer)),
          }),
        })),
      },
      signal,
    })
    return response
  }

  async *chatStream(
    options: TextOptions<ResolveModelOptions<TModel>>,
  ): AsyncIterable<AdapterYieldChunk> {
    const mappedOptions = this.mapCommonOptionsToOllama(options)
    const { logger } = options
    const source = { provider: 'ollama', api: this.api, model: options.model }
    try {
      logger.request(
        `activity=chat provider=ollama model=${this.model} messages=${options.messages.length} tools=${options.tools?.length ?? 0} stream=true`,
        { provider: 'ollama', model: this.model },
      )
      const body: ChatBody = { ...mappedOptions, stream: true }
      // Cancelling the response body does not abort the fetch signal. This
      // controller does, including when the consumer stops early. Aborting it
      // leaves the caller's signal alone: chat() reuses that for the next step.
      const stop = new AbortController()
      const caller = options.request?.signal
      const requestSignal = caller
        ? AbortSignal.any([stop.signal, caller])
        : stop.signal
      const injected =
        // @ts-expect-error public type mismatch: an injected `ollama` client takes the SDK ChatRequest; same JSON
        this.client && (await this.client.chat({ ...body, stream: true }))
      const stream =
        injected ||
        readChatStream(await this.postChat(options, body, requestSignal))
      // An injected client has no per-call signal, so stop its iterator.
      const onAbort = () => {
        if (injected) injected.abort()
        else stop.abort()
      }
      if (caller?.aborted) onAbort()
      else caller?.addEventListener('abort', onAbort, { once: true })
      let ended = false
      try {
        for await (const chunk of this.processOllamaStreamChunks(
          stream,
          options,
          logger,
        )) {
          yield {
            ...chunk,
            metadata: {
              ...chunk.metadata,
              tanstack: { ...tanstackMetadata(chunk), source },
            },
          }
        }
        ended = true
      } finally {
        caller?.removeEventListener('abort', onAbort)
        if (!ended) onAbort()
      }
    } catch (error: unknown) {
      const errorPayload = toRunErrorPayload(
        error,
        'An unknown error occurred during the chat stream.',
      )
      const rawEvent = toRunErrorRawEvent(error)
      const details = ollamaRunErrorDetails(error)
      // The same `code` as a failed structured output call: the HTTP status.
      const code = errorPayload.code ?? details.status?.toString()
      logger.errors('ollama.chatStream fatal', {
        error,
        source: 'ollama.chatStream',
      })
      yield {
        type: EventType.RUN_ERROR,
        metadata: { tanstack: { source } },
        // Only the caller's id: chat() publishes its own start, not this
        // call's generated one.
        ...(options.runId !== undefined && { runId: options.runId }),
        threadId: options.threadId,
        model: options.model,
        timestamp: Date.now(),
        message: errorPayload.message,
        code,
        ...(rawEvent !== undefined && { rawEvent }),
        ...details,
        error: {
          message: errorPayload.message,
          code,
        },
      }
    }
  }

  /**
   * Generate structured output using Ollama's JSON format option.
   * Uses format: 'json' with the schema to ensure structured output.
   * The outputSchema is already JSON Schema (converted in the ai layer).
   */
  async structuredOutput(
    options: StructuredOutputOptions<ResolveModelOptions<TModel>>,
  ): Promise<StructuredOutputResult<unknown>> {
    const { chatOptions, outputSchema } = options
    const { logger } = chatOptions

    const mappedOptions = this.mapCommonOptionsToOllama(chatOptions)
    let usage: ReturnType<typeof buildOllamaUsage>

    try {
      logger.request(
        `activity=chat provider=ollama model=${this.model} messages=${chatOptions.messages.length} tools=${chatOptions.tools?.length ?? 0} stream=false`,
        { provider: 'ollama', model: this.model },
      )
      // Make non-streaming request with JSON format
      const body: ChatBody = {
        ...mappedOptions,
        stream: false,
        format: outputSchema,
      }
      const response: ChatResponse = this.client
        ? // @ts-expect-error public type mismatch: an injected `ollama` client takes the SDK ChatRequest; same JSON
          await this.client.chat({ ...body, stream: false })
        : await (await this.postChat(chatOptions, body)).json()
      usage = buildOllamaUsage(response)

      // A response cut off at the output cap is a truncated JSON document;
      // report it before the parse error (issue #1426).
      if (response.done_reason === 'length') {
        throw new Error(
          'ollama.structuredOutput: the response was cut off because the maximum token limit was reached (done_reason=length); raise modelOptions.options.num_predict',
        )
      }

      const rawText = response.message.content

      // Parse the JSON response
      let parsed: unknown
      try {
        parsed = JSON.parse(rawText)
      } catch {
        throw new Error(
          `Failed to parse structured output as JSON. Content: ${rawText.slice(0, 200)}${rawText.length > 200 ? '...' : ''}`,
        )
      }

      return {
        data: parsed,
        rawText,
        usage,
      }
    } catch (error: unknown) {
      const err = error as Error
      logger.errors('ollama.structuredOutput fatal', {
        error,
        source: 'ollama.structuredOutput',
      })
      // The model already ran, so the error keeps the usage for the caller.
      throw Object.assign(
        new Error(
          `Structured output generation failed: ${err.message || 'Unknown error occurred'}`,
        ),
        ollamaRunErrorDetails(error),
        usage && { usage },
      )
    }
  }

  private async *processOllamaStreamChunks(
    stream: AsyncIterable<ChatResponse>,
    options: TextOptions,
    logger: InternalLogger,
  ): AsyncIterable<AdapterYieldChunk> {
    let accumulatedContent = ''
    const toolCallsEmitted = new Set<string>()

    // AG-UI lifecycle tracking
    const runId = options.runId ?? generateId('run')
    const threadId = options.threadId
    const messageId = generateId('msg')
    let reasoningMessageId: string | null = null
    let hasEmittedRunStarted = false
    let hasEmittedTextMessageStart = false
    let hasSeenDone = false
    let lastModel = options.model

    const closeReasoning = function* (): Generator<AdapterYieldChunk> {
      if (!reasoningMessageId) return
      const closed = { messageId: reasoningMessageId, model: lastModel }
      reasoningMessageId = null
      yield {
        type: EventType.REASONING_MESSAGE_END,
        ...closed,
        timestamp: Date.now(),
      }
      yield {
        type: EventType.REASONING_END,
        ...closed,
        timestamp: Date.now(),
      }
    }

    for await (const chunk of untilDone(stream)) {
      lastModel = chunk.model || lastModel
      logger.provider(`provider=ollama`, { chunk })
      // Emit RUN_STARTED on first chunk
      if (!hasEmittedRunStarted) {
        hasEmittedRunStarted = true
        yield {
          type: EventType.RUN_STARTED,
          runId,
          threadId,
          model: chunk.model,
          timestamp: Date.now(),
          parentRunId: options.parentRunId,
        }
      }

      const handleToolCall = (toolCall: ToolCall): Array<AdapterYieldChunk> => {
        const actualToolCall = toolCall as ToolCall & {
          id?: string
          function: { index?: number }
        }
        const toolCallId =
          actualToolCall.id || generateId(actualToolCall.function.name)
        const events: Array<AdapterYieldChunk> = []

        // Emit TOOL_CALL_START if not already emitted for this tool call
        if (!toolCallsEmitted.has(toolCallId)) {
          toolCallsEmitted.add(toolCallId)
          events.push({
            type: EventType.TOOL_CALL_START,
            toolCallId,
            toolCallName: actualToolCall.function.name || '',
            parentMessageId: messageId,
            model: chunk.model,
            timestamp: Date.now(),
            index: actualToolCall.function.index,
          })
        }

        // Serialize arguments to a string for the TOOL_CALL_ARGS event
        let parsedInput: unknown
        const argsStr =
          typeof actualToolCall.function.arguments === 'string'
            ? actualToolCall.function.arguments
            : JSON.stringify(actualToolCall.function.arguments)
        try {
          const parsed = JSON.parse(argsStr)
          parsedInput = parsed && typeof parsed === 'object' ? parsed : {}
        } catch {
          // Leave input out. Core reports the malformed raw args.
          parsedInput = undefined
        }

        // Emit TOOL_CALL_ARGS with full args (Ollama doesn't stream args incrementally)
        events.push({
          type: EventType.TOOL_CALL_ARGS,
          toolCallId,
          model: chunk.model,
          timestamp: Date.now(),
          delta: argsStr,
          args: argsStr,
        })

        // Emit TOOL_CALL_END
        events.push({
          type: EventType.TOOL_CALL_END,
          toolCallId,
          toolCallName: actualToolCall.function.name || '',
          model: chunk.model,
          timestamp: Date.now(),
          args: argsStr,
          ...(parsedInput !== undefined && { input: parsedInput }),
        })

        return events
      }

      // One chunk can hold the end of the thinking and the start of the answer
      // or a tool call, so thinking goes first.
      if (chunk.message.thinking) {
        // Emit REASONING start events on first thinking content
        if (!reasoningMessageId) {
          reasoningMessageId = generateId('msg')

          // Spec REASONING events
          yield {
            type: EventType.REASONING_START,
            messageId: reasoningMessageId,
            model: chunk.model,
            timestamp: Date.now(),
          }
          yield {
            type: EventType.REASONING_MESSAGE_START,
            messageId: reasoningMessageId,
            role: 'reasoning' as const,
            model: chunk.model,
            timestamp: Date.now(),
          }
        }

        // Spec REASONING content event
        yield {
          type: EventType.REASONING_MESSAGE_CONTENT,
          messageId: reasoningMessageId,
          delta: chunk.message.thinking,
          model: chunk.model,
          timestamp: Date.now(),
        }
      }

      if (chunk.message.content) {
        // Close reasoning before text starts. Later thinking opens a new
        // reasoning message.
        yield* closeReasoning()

        // Emit TEXT_MESSAGE_START on first text content
        if (!hasEmittedTextMessageStart) {
          hasEmittedTextMessageStart = true
          yield {
            type: EventType.TEXT_MESSAGE_START,
            messageId,
            model: chunk.model,
            timestamp: Date.now(),
            role: 'assistant',
          }
        }

        accumulatedContent += chunk.message.content
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          model: chunk.model,
          timestamp: Date.now(),
          delta: chunk.message.content,
          content: accumulatedContent,
        }
      }

      if (chunk.message.tool_calls && chunk.message.tool_calls.length > 0) {
        for (const toolCall of chunk.message.tool_calls) {
          const events = handleToolCall(toolCall)
          for (const event of events) {
            yield event
          }
        }
      }

      // Ollama sends the text its parsers still buffer (held back while it looked
      // like a tool call or think tag) on the final `done` chunk, so that chunk
      // is handled like any other before the run is closed
      if (chunk.done) {
        hasSeenDone = true
        // Close reasoning events if still open
        yield* closeReasoning()

        // Emit TEXT_MESSAGE_END if we had text content
        if (hasEmittedTextMessageStart) {
          yield {
            type: EventType.TEXT_MESSAGE_END,
            messageId,
            model: chunk.model,
            timestamp: Date.now(),
          }
        }

        const finishUsage = buildOllamaUsage(chunk)
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId,
          model: chunk.model,
          timestamp: Date.now(),
          finishReason:
            chunk.done_reason === 'length'
              ? 'length'
              : toolCallsEmitted.size > 0
                ? 'tool_calls'
                : 'stop',
          // usage is optional under exactOptionalPropertyTypes; omit the key
          // entirely when Ollama reported no token counts.
          ...(finishUsage && { usage: finishUsage }),
        }
      }
    }

    // Cut off before `done: true`: close open reasoning and text;
    // chatStream then reports RUN_ERROR.
    if (!hasSeenDone && !options.request?.signal?.aborted) {
      yield* closeReasoning()
      if (hasEmittedTextMessageStart) {
        yield {
          type: EventType.TEXT_MESSAGE_END,
          messageId,
          model: lastModel,
          timestamp: Date.now(),
        }
      }
      throw Object.assign(
        new Error('Ollama stream ended before a done chunk'),
        {
          code: 'incomplete-stream',
        },
      )
    }
  }

  private convertToolsToOllamaFormat(
    tools?: Array<Tool>,
  ): Array<OllamaTool> | undefined {
    return convertToolsToProviderFormat(tools)
  }

  private formatMessages(
    messages: TextOptions['messages'],
  ): Array<LocalMessage> {
    // Ollama tool messages identify their call by name (`tool_name`), but a
    // core tool message carries only the call id. Recover each call's name
    // from the assistant message that issued it: strict chat templates
    // (e.g. muse-glimmer) reject a tool message with no name or call ID.
    const toolNameByCallId = new Map<string, string>()
    for (const msg of messages) {
      if (msg.role !== 'assistant' || !msg.toolCalls) continue
      for (const toolCall of msg.toolCalls) {
        if (toolCall.function?.name) {
          toolNameByCallId.set(toolCall.id, toolCall.function.name)
        }
      }
    }

    return messages.map((msg): LocalMessage => {
      let textContent = ''
      const images: Array<ImageBytes> = []

      if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (part.type === 'text') {
            textContent += part.content
          } else if (part.type === 'image') {
            if (isFileSource(part.source)) {
              throw unsupportedFileSourceError(this.name)
            }
            images.push(
              part.source.type === 'url'
                ? ollamaImageFromUrl(part.source.value)
                : ollamaImageBytes(part.source.value),
            )
          } else if (msg.role === 'user') {
            throw new Error(
              `Ollama text adapter does not support content part of type '${part.type}'. Supported types: text, image.`,
            )
          }
        }
      } else {
        textContent = msg.content || ''
      }

      const hasToolCallId = msg.role === 'tool' && msg.toolCallId
      const toolName = hasToolCallId
        ? (msg.name ?? toolNameByCallId.get(hasToolCallId))
        : undefined
      // Redacted thinking has no text, so it adds nothing here.
      const thinking = msg.thinking?.map((block) => block.content).join('')
      return {
        role: hasToolCallId ? 'tool' : msg.role,
        // The images of a tool result go in `images`, so its content is only
        // the text parts.
        content:
          hasToolCallId &&
          typeof msg.content !== 'string' &&
          images.length === 0
            ? JSON.stringify(msg.content)
            : textContent,
        ...(thinking ? { thinking } : {}),
        ...(toolName ? { tool_name: toolName } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(msg.role === 'assistant' &&
        msg.toolCalls &&
        msg.toolCalls.length > 0
          ? {
              tool_calls: msg.toolCalls.map((toolCall): ToolCallBody => {
                let parsedArguments: Record<string, unknown> = {}
                if (typeof toolCall.function.arguments === 'string') {
                  try {
                    parsedArguments = JSON.parse(
                      toolCall.function.arguments,
                    ) as Record<string, unknown>
                  } catch {
                    parsedArguments = {}
                  }
                } else {
                  // ToolCall.function.arguments is typed as string; this
                  // branch is a defensive runtime guard. Fall back to {} to
                  // avoid an unsound cast that would let a non-record value
                  // through.
                  parsedArguments = {}
                }

                return {
                  // @ts-expect-error modelschemas gap: ToolCall has no `id` (Ollama api/types.go ToolCall.ID); `type` is extra, as the SDK sent it
                  id: toolCall.id,
                  type: toolCall.type,
                  function: {
                    name: toolCall.function.name,
                    arguments: parsedArguments,
                  },
                }
              }),
            }
          : {}),
      }
    })
  }

  private mapCommonOptionsToOllama(
    options: TextOptions<ResolveModelOptions<TModel>>,
  ): ChatBody {
    const model = options.model
    const modelOptions = options.modelOptions

    // Thinking from another model goes out as text.
    const replay = transformMessagesForReplay(options.messages, {
      provider: 'ollama',
      api: this.api,
      model,
    })
    const formattedMessages = this.formatMessages(replay.messages)

    const prompts = normalizeSystemPrompts(options.systemPrompts)
    if (prompts.length > 0) {
      formattedMessages.unshift({
        role: 'system',
        content: prompts.map((p) => p.content).join('\n'),
      })
    }

    const convertedTools = this.convertToolsToOllamaFormat(options.tools)

    const body: ChatBody = {
      model,
      messages: formattedMessages,
      // Sampling and runner params (temperature, top_p, num_predict, top_k,
      // seed, penalties, etc.) live under the nested `options` key — the same
      // shape the Ollama SDK's ChatRequest.options expects. Spreading a fresh
      // object avoids aliasing the caller's modelOptions.options.
      options: { ...modelOptions?.options },
    }
    // Request-level fields the nested modelOptions surface exposes
    // (OllamaChatRequest): format / keep_alive / logprobs / top_logprobs.
    // Read structurally and only forwarded when present. `stream` is set by
    // the call sites (chatStream / structuredOutput), so it is not forwarded.
    // `think` comes from `chat({ reasoning })`.
    if (modelOptions?.format !== undefined) {
      // @ts-expect-error public type mismatch: the SDK `format` is any string; the API takes 'json' or a schema
      body.format = modelOptions.format
    }
    if (modelOptions?.keep_alive !== undefined) {
      body.keep_alive = modelOptions.keep_alive
    }
    if (modelOptions?.logprobs !== undefined) {
      body.logprobs = modelOptions.logprobs
    }
    if (modelOptions?.top_logprobs !== undefined) {
      body.top_logprobs = modelOptions.top_logprobs
    }
    const { think } = ollamaThink(options.reasoning, model)
    if (think !== undefined) body.think = think
    if (convertedTools !== undefined) {
      // @ts-expect-error public type mismatch: the exported converter returns the SDK `Tool` (`type: string`, optional name/parameters)
      body.tools = convertedTools
    }
    return body
  }
}

/**
 * Creates an Ollama chat adapter with explicit host and optional config.
 * Type resolution happens here at the call site.
 */
export function createOllamaChat<TModel extends string>(
  model: TModel,
  hostOrConfig?: string | OllamaTextConfig<TModel>,
): OllamaTextAdapter<TModel> {
  return new OllamaTextAdapter(hostOrConfig, model)
}

/**
 * Creates an Ollama text adapter with host from environment.
 * Type resolution happens here at the call site.
 */
export function ollamaText<TModel extends string>(
  model: TModel,
  config?: Pick<OllamaTextConfig<TModel>, 'defaultModelOptions'>,
): OllamaTextAdapter<TModel> {
  const host = getOllamaHostFromEnv()
  return new OllamaTextAdapter({ host, ...config }, model)
}
