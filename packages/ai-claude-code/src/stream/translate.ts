import { EventType, buildBaseUsage } from '@tanstack/ai'
import {
  parseJsonFromAssistantText,
  structuredOutputCompleteChunk,
  structuredOutputStartChunk,
} from '@tanstack/ai/adapter-internals'
import type {
  AdapterYieldChunk,
  ClaudeCodeSyntheticMessageEvent,
  TokenUsage,
} from '@tanstack/ai'
import type {
  AgentSdkMessage,
  SdkAssistantMessage,
  SdkModelUsage,
  SdkPartialAssistantMessage,
  SdkResultMessage,
  SdkToolResultContent,
  SdkUsage,
  SdkUserContentBlock,
  SdkUserMessage,
} from './sdk-types'

/** Name of the CUSTOM event carrying the Claude Code session id. */
export const SESSION_ID_EVENT = 'claude-code.session-id'

/**
 * Name of the CUSTOM event carrying a message Claude Code added to the
 * conversation itself (`isSynthetic` in its stream), such as the body of a
 * Skill the model loaded. The model reads it, so it belongs in any record of
 * the run.
 */
export const SYNTHETIC_MESSAGE_EVENT = 'claude-code.synthetic-message'

/** Server name used for bridged TanStack tools (model sees `mcp__tanstack__<name>`). */
export const BRIDGED_MCP_SERVER_NAME = 'tanstack'

const BRIDGED_MCP_PREFIX = `mcp__${BRIDGED_MCP_SERVER_NAME}__`

/**
 * Claude Code `--json-schema` injects a fake tool named StructuredOutput.
 * The model "calls" it with the schema JSON. The result message may omit
 * `structured_output`; harvest the tool input in that case.
 */
export const SYNTHETIC_STRUCTURED_OUTPUT_TOOL = 'StructuredOutput'

/** Claude Code-specific usage details attached to RUN_FINISHED usage. */
export type ClaudeCodeProviderUsageDetails = {
  /**
   * Total cost in USD, as reported by Claude Code. When the run resumes a
   * session, this is the total for the whole session. `usage.cost` is the
   * cost of this run.
   */
  totalCostUsd?: number
  /**
   * Per-model usage breakdown, as reported by Claude Code. When the run
   * resumes a session, these are the totals for the whole session.
   */
  modelUsage?: Record<string, SdkModelUsage>
}

export interface TranslateContext {
  model: string
  runId: string
  threadId: string
  parentRunId?: string
  genId: () => string
  /** Called as soon as the harness reports its session id. */
  onSessionId?: (sessionId: string) => void
  /** Called for each raw SDK message, for logging. */
  onSdkMessage?: (message: AgentSdkMessage) => void
  /** Emit structured-output events from `result.structured_output`. */
  expectStructuredOutput?: boolean
  /** The run resumes an earlier session (`--resume`). */
  resumed?: boolean
}

/**
 * Strip the bridged MCP server prefix so tool-call events match the TanStack
 * tool names the application registered. Built-in harness tools (Bash, Read,
 * Edit, ...) and foreign MCP tools pass through verbatim.
 */
export function stripMcpPrefix(name: string): string {
  return name.startsWith(BRIDGED_MCP_PREFIX)
    ? name.slice(BRIDGED_MCP_PREFIX.length)
    : name
}

function isUsefulStructuredObject(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  )
}

function rememberStructuredOutput(current: unknown, next: unknown): unknown {
  return isUsefulStructuredObject(next) ? next : current
}

function stringifyToolResultContent(
  content: SdkToolResultContent | undefined,
): string {
  if (content === undefined) return ''
  if (typeof content === 'string') return content
  return content
    .map((block) => (typeof block.text === 'string' ? block.text : ''))
    .join('')
}

function buildUsage(
  usage: SdkUsage | undefined,
  totalCostUsd: number | undefined,
  modelUsage: Record<string, SdkModelUsage> | undefined,
  runModelUsage: Record<string, SdkModelUsage> | undefined,
  resumed: boolean,
): TokenUsage<ClaudeCodeProviderUsageDetails> | undefined {
  if (!usage) return undefined
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  // `input_tokens` counts only the uncached input. Add the cache reads and
  // writes so promptTokens is the total input, the same as other providers.
  const promptTokens = (usage.input_tokens ?? 0) + cacheRead + cacheWrite
  const completionTokens = usage.output_tokens ?? 0
  const result = buildBaseUsage<ClaudeCodeProviderUsageDetails>({
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  })
  const promptTokensDetails = {
    ...(cacheWrite ? { cacheWriteTokens: cacheWrite } : {}),
    ...(cacheRead ? { cachedTokens: cacheRead } : {}),
  }
  if (Object.keys(promptTokensDetails).length > 0) {
    result.promptTokensDetails = promptTokensDetails
  }
  // On a resumed session `total_cost_usd` is the total for the whole
  // session, so the cost of this run comes from `model_usage_since_last_result`.
  // Without that field, `total_cost_usd` is the cost of the run only when
  // the run did not resume a session. On a resumed run there is no cost of
  // the run to report, so `cost` stays empty.
  let cost: number | undefined
  if (runModelUsage) {
    cost = Object.values(runModelUsage).reduce((sum, m) => sum + m.costUSD, 0)
  } else if (!resumed) {
    cost = totalCostUsd
  }
  if (cost !== undefined) {
    result.cost = cost
  }
  if (totalCostUsd !== undefined || modelUsage !== undefined) {
    result.providerUsageDetails = {
      ...(totalCostUsd !== undefined && { totalCostUsd }),
      ...(modelUsage !== undefined && { modelUsage }),
    }
  }
  return result
}

/**
 * Translate a Claude Code Agent SDK message stream into AG-UI StreamChunk
 * events.
 *
 * The harness runs its own agent loop and executes its own tools, so the
 * translation always ends with `finishReason: 'stop'` (or `'length'` /
 * RUN_ERROR) — never `'tool_calls'`. Harness tool activity is emitted as
 * already-resolved TOOL_CALL_START/ARGS/END + TOOL_CALL_RESULT sequences so
 * UIs can render it, while the TanStack engine never tries to execute them.
 *
 * Invariant: every TOOL_CALL_START is eventually paired with a
 * TOOL_CALL_RESULT (synthesized as `{"status":"interrupted"}` when the run
 * ends or aborts before the harness reported one) so the engine's
 * pending-tool-call scan on the next request never force-executes them.
 */
export async function* translateSdkStream(
  sdkMessages: AsyncIterable<AgentSdkMessage>,
  ctx: TranslateContext,
): AsyncIterable<AdapterYieldChunk> {
  const { model, runId, threadId, genId } = ctx
  const now = () => Date.now()

  let runStarted = false
  /** Tool calls started but with no result yet. */
  const unresolvedToolCalls = new Set<string>()
  const syntheticOutputToolIds = new Set<string>()
  let capturedStructuredOutput: unknown
  let assistantTextForHarvest = ''
  let partialStructuredJson = ''
  let partialIsStructuredOutput = false
  /** Anthropic message ids whose text/thinking already streamed via partials. */
  const streamedMessageIds = new Set<string>()
  /** Tool-call ids already streamed via partials, so the complete message dedupes them. */
  const streamedToolCallIds = new Set<string>()

  // Partial-stream state
  let partialMessageId: string | null = null
  const partialBlockTypes = new Map<number, string>()
  let partialTextMessageId: string | null = null
  let partialTextContent = ''
  let partialTextStarted = false
  let partialReasoningId: string | null = null
  const partialToolCalls = new Map<
    number,
    { id: string; name: string; args: string }
  >()

  function* startRun(): Generator<AdapterYieldChunk> {
    if (runStarted) return
    runStarted = true
    yield {
      type: EventType.RUN_STARTED,
      runId,
      threadId,
      model,
      timestamp: now(),
      ...(ctx.parentRunId !== undefined && { parentRunId: ctx.parentRunId }),
    }
  }

  function* synthesizeUnresolvedResults(): Generator<AdapterYieldChunk> {
    for (const toolCallId of unresolvedToolCalls) {
      yield {
        type: EventType.TOOL_CALL_RESULT,
        toolCallId,
        messageId: genId(),
        model,
        timestamp: now(),
        content: JSON.stringify({ status: 'interrupted' }),
      }
    }
    unresolvedToolCalls.clear()
  }

  function* closePartialText(): Generator<AdapterYieldChunk> {
    if (partialTextStarted && partialTextMessageId) {
      yield {
        type: EventType.TEXT_MESSAGE_END,
        messageId: partialTextMessageId,
        model,
        timestamp: now(),
      }
    }
    partialTextStarted = false
    partialTextMessageId = null
    partialTextContent = ''
  }

  function* closePartialReasoning(): Generator<AdapterYieldChunk> {
    if (partialReasoningId) {
      yield {
        type: EventType.REASONING_MESSAGE_END,
        messageId: partialReasoningId,
        model,
        timestamp: now(),
      }
      yield {
        type: EventType.REASONING_END,
        messageId: partialReasoningId,
        model,
        timestamp: now(),
      }
    }
    partialReasoningId = null
  }

  function* closePartialToolUse(
    index: number,
    interrupted = false,
  ): Generator<AdapterYieldChunk> {
    const toolCall = partialToolCalls.get(index)
    if (toolCall) {
      let input: unknown = {}
      try {
        const parsed = toolCall.args ? JSON.parse(toolCall.args) : {}
        input = parsed && typeof parsed === 'object' ? parsed : {}
      } catch (error) {
        if (!interrupted) throw error
      }
      partialToolCalls.delete(index)
      yield {
        type: EventType.TOOL_CALL_END,
        toolCallId: toolCall.id,
        toolCallName: toolCall.name,
        model,
        timestamp: now(),
        input,
      }
      unresolvedToolCalls.add(toolCall.id)
    }
  }

  function* closePartialToolUses(
    interrupted = false,
  ): Generator<AdapterYieldChunk> {
    for (const index of [...partialToolCalls.keys()]) {
      yield* closePartialToolUse(index, interrupted)
    }
  }

  function* emitStructuredOutput(
    object: unknown,
  ): Generator<AdapterYieldChunk> {
    const raw = JSON.stringify(object)
    const messageId = genId()
    yield structuredOutputStartChunk({
      messageId,
      model,
      threadId,
      runId,
    })
    yield structuredOutputCompleteChunk({
      messageId,
      model,
      threadId,
      runId,
      object,
      raw,
    })
  }

  function* emitToolUse(block: {
    id: string
    name: string
    input: unknown
  }): Generator<AdapterYieldChunk> {
    const toolCallName = stripMcpPrefix(block.name)
    if (
      ctx.expectStructuredOutput === true &&
      toolCallName === SYNTHETIC_STRUCTURED_OUTPUT_TOOL
    ) {
      capturedStructuredOutput = rememberStructuredOutput(
        capturedStructuredOutput,
        block.input,
      )
      syntheticOutputToolIds.add(block.id)
      return
    }
    const args = JSON.stringify(block.input ?? {})
    yield {
      type: EventType.TOOL_CALL_START,
      toolCallId: block.id,
      toolCallName,
      model,
      timestamp: now(),
    }
    yield {
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: block.id,
      model,
      timestamp: now(),
      delta: args,
      args,
    }
    yield {
      type: EventType.TOOL_CALL_END,
      toolCallId: block.id,
      toolCallName,
      model,
      timestamp: now(),
      input: block.input ?? {},
    }
    unresolvedToolCalls.add(block.id)
  }

  function* handleAssistant(
    message: SdkAssistantMessage,
  ): Generator<AdapterYieldChunk> {
    const alreadyStreamed =
      message.message.id !== undefined &&
      streamedMessageIds.has(message.message.id)

    for (const block of message.message.content) {
      if (block.type === 'text') {
        if (alreadyStreamed) continue
        const messageId = message.message.id ?? genId()
        const text = (block as { text: string }).text
        if (!alreadyStreamed) assistantTextForHarvest += text
        yield {
          type: EventType.TEXT_MESSAGE_START,
          messageId,
          model,
          timestamp: now(),
          role: 'assistant',
        }
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          model,
          timestamp: now(),
          delta: text,
          content: text,
        }
        yield {
          type: EventType.TEXT_MESSAGE_END,
          messageId,
          model,
          timestamp: now(),
        }
      } else if (block.type === 'thinking') {
        if (alreadyStreamed) continue
        const reasoningId = genId()
        const thinking = (block as { thinking: string }).thinking
        yield {
          type: EventType.REASONING_START,
          messageId: reasoningId,
          model,
          timestamp: now(),
        }
        yield {
          type: EventType.REASONING_MESSAGE_START,
          messageId: reasoningId,
          role: 'reasoning' as const,
          model,
          timestamp: now(),
        }
        yield {
          type: EventType.REASONING_MESSAGE_CONTENT,
          messageId: reasoningId,
          delta: thinking,
          model,
          timestamp: now(),
        }
        yield {
          type: EventType.REASONING_MESSAGE_END,
          messageId: reasoningId,
          model,
          timestamp: now(),
        }
        yield {
          type: EventType.REASONING_END,
          messageId: reasoningId,
          model,
          timestamp: now(),
        }
      } else if (block.type === 'tool_use') {
        const toolBlock = block as { id: string; name: string; input: unknown }
        // Skip the tool call if the partial stream already emitted it.
        if (streamedToolCallIds.has(toolBlock.id)) continue
        yield* emitToolUse(toolBlock)
      }
    }
  }

  function* handleUser(message: SdkUserMessage): Generator<AdapterYieldChunk> {
    const content = message.message.content
    if (typeof content !== 'string') yield* handleToolResults(content)
    if (message.isSynthetic === true) {
      const value: ClaudeCodeSyntheticMessageEvent['value'] = { content }
      yield {
        type: EventType.CUSTOM,
        model,
        timestamp: now(),
        name: SYNTHETIC_MESSAGE_EVENT,
        value,
      }
    }
  }

  function* handleToolResults(
    content: Array<SdkUserContentBlock>,
  ): Generator<AdapterYieldChunk> {
    for (const block of content) {
      if (block.type !== 'tool_result') continue
      const toolResult = block as {
        tool_use_id: string
        content?: SdkToolResultContent
        is_error?: boolean
      }
      if (syntheticOutputToolIds.has(toolResult.tool_use_id)) {
        syntheticOutputToolIds.delete(toolResult.tool_use_id)
        continue
      }
      unresolvedToolCalls.delete(toolResult.tool_use_id)
      yield {
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: toolResult.tool_use_id,
        messageId: genId(),
        model,
        timestamp: now(),
        content: stringifyToolResultContent(toolResult.content),
        ...(toolResult.is_error === true && { state: 'output-error' as const }),
      }
    }
  }

  function* handleResult(
    message: SdkResultMessage,
  ): Generator<AdapterYieldChunk> {
    yield* closePartialText()
    yield* closePartialReasoning()
    yield* closePartialToolUses()
    yield* synthesizeUnresolvedResults()

    const usage = buildUsage(
      message.usage,
      message.total_cost_usd,
      message.modelUsage,
      message.model_usage_since_last_result,
      ctx.resumed === true,
    )
    if (ctx.expectStructuredOutput === true) {
      const fromResult = isUsefulStructuredObject(message.structured_output)
        ? message.structured_output
        : undefined
      const fromTool = isUsefulStructuredObject(capturedStructuredOutput)
        ? capturedStructuredOutput
        : undefined
      let fromText: unknown
      if (fromResult === undefined && fromTool === undefined) {
        const raw = assistantTextForHarvest || message.result || ''
        if (raw.trim() !== '') {
          try {
            fromText = parseJsonFromAssistantText(raw)
          } catch {
            fromText = undefined
          }
        }
      }
      const object = fromResult ?? fromTool ?? fromText
      if (isUsefulStructuredObject(object)) {
        yield* emitStructuredOutput(object)
      }
    }
    if (message.subtype === 'success') {
      yield {
        type: EventType.RUN_FINISHED,
        runId,
        threadId,
        model,
        timestamp: now(),
        finishReason: 'stop',
        ...(usage !== undefined && { usage }),
      }
    } else if (message.subtype === 'error_max_turns') {
      yield {
        type: EventType.RUN_FINISHED,
        runId,
        threadId,
        model,
        timestamp: now(),
        finishReason: 'length',
        ...(usage !== undefined && { usage }),
      }
    } else {
      const errorMessage =
        message.errors && message.errors.length > 0
          ? message.errors.join('; ')
          : `Claude Code run failed: ${message.subtype}`
      yield {
        type: EventType.RUN_ERROR,
        model,
        timestamp: now(),
        message: errorMessage,
        code: message.subtype,
        error: { message: errorMessage, code: message.subtype },
        ...(usage !== undefined && { usage }),
      }
    }
  }

  function* handleStreamEvent(
    message: SdkPartialAssistantMessage,
  ): Generator<AdapterYieldChunk> {
    const event = message.event
    if (event.type === 'message_start') {
      partialMessageId = event.message.id ?? genId()
      streamedMessageIds.add(partialMessageId)
    } else if (event.type === 'content_block_start') {
      const block = event.content_block
      const partialBlockType = block.type
      partialBlockTypes.set(event.index, partialBlockType)
      partialIsStructuredOutput =
        ctx.expectStructuredOutput === true &&
        block.type === 'tool_use' &&
        block.name === SYNTHETIC_STRUCTURED_OUTPUT_TOOL
      if (partialIsStructuredOutput) {
        partialStructuredJson = ''
        if (typeof block.id === 'string') {
          syntheticOutputToolIds.add(block.id)
        }
        if ('input' in block) {
          capturedStructuredOutput = rememberStructuredOutput(
            capturedStructuredOutput,
            block.input,
          )
        }
      }
      if (partialBlockType === 'text') {
        partialTextMessageId = partialMessageId ?? genId()
        partialTextContent = ''
        if (!partialTextStarted) {
          partialTextStarted = true
          yield {
            type: EventType.TEXT_MESSAGE_START,
            messageId: partialTextMessageId,
            model,
            timestamp: now(),
            role: 'assistant',
          }
        }
      } else if (partialBlockType === 'thinking') {
        partialReasoningId = genId()
        yield {
          type: EventType.REASONING_START,
          messageId: partialReasoningId,
          model,
          timestamp: now(),
        }
        yield {
          type: EventType.REASONING_MESSAGE_START,
          messageId: partialReasoningId,
          role: 'reasoning' as const,
          model,
          timestamp: now(),
        }
      } else if (
        partialBlockType === 'tool_use' &&
        !partialIsStructuredOutput &&
        typeof block.id === 'string' &&
        typeof block.name === 'string'
      ) {
        const name = stripMcpPrefix(block.name)
        partialToolCalls.set(event.index, { id: block.id, name, args: '' })
        streamedToolCallIds.add(block.id)
        yield {
          type: EventType.TOOL_CALL_START,
          toolCallId: block.id,
          toolCallName: name,
          model,
          timestamp: now(),
          ...(partialMessageId !== null && {
            parentMessageId: partialMessageId,
          }),
        }
      }
    } else if (event.type === 'content_block_delta') {
      if (
        event.delta.type === 'text_delta' &&
        partialTextStarted &&
        partialTextMessageId &&
        typeof event.delta.text === 'string'
      ) {
        partialTextContent += event.delta.text
        assistantTextForHarvest += event.delta.text
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: partialTextMessageId,
          model,
          timestamp: now(),
          delta: event.delta.text,
          content: partialTextContent,
        }
      } else if (
        event.delta.type === 'input_json_delta' &&
        partialIsStructuredOutput &&
        typeof event.delta.partial_json === 'string'
      ) {
        partialStructuredJson += event.delta.partial_json
      } else if (
        event.delta.type === 'thinking_delta' &&
        partialReasoningId &&
        typeof event.delta.thinking === 'string'
      ) {
        yield {
          type: EventType.REASONING_MESSAGE_CONTENT,
          messageId: partialReasoningId,
          delta: event.delta.thinking,
          model,
          timestamp: now(),
        }
      } else if (
        event.delta.type === 'input_json_delta' &&
        typeof event.delta.partial_json === 'string'
      ) {
        const toolCall = partialToolCalls.get(event.index)
        if (toolCall) {
          toolCall.args += event.delta.partial_json
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: toolCall.id,
            model,
            timestamp: now(),
            delta: event.delta.partial_json,
          }
        }
      }
    } else if (event.type === 'content_block_stop') {
      const partialBlockType = partialBlockTypes.get(event.index)
      partialBlockTypes.delete(event.index)
      if (partialIsStructuredOutput && partialStructuredJson !== '') {
        try {
          capturedStructuredOutput = rememberStructuredOutput(
            capturedStructuredOutput,
            JSON.parse(partialStructuredJson),
          )
        } catch {
          // Incomplete JSON; the complete assistant tool_use may still arrive.
        }
      }
      if (partialBlockType === 'text') {
        yield* closePartialText()
      } else if (partialBlockType === 'thinking') {
        yield* closePartialReasoning()
      } else if (partialBlockType === 'tool_use') {
        yield* closePartialToolUse(event.index)
      }
      partialIsStructuredOutput = false
      partialStructuredJson = ''
    }
  }

  try {
    for await (const sdkMessage of sdkMessages) {
      ctx.onSdkMessage?.(sdkMessage)

      if (sdkMessage.type === 'system' && sdkMessage.subtype === 'init') {
        yield* startRun()
        ctx.onSessionId?.(sdkMessage.session_id)
        yield {
          type: EventType.CUSTOM,
          model,
          timestamp: now(),
          name: SESSION_ID_EVENT,
          value: {
            sessionId: sdkMessage.session_id,
            model: sdkMessage.model,
            tools: sdkMessage.tools,
            skills: sdkMessage.skills ?? [],
          },
        }
        continue
      }

      // Anything before init still needs RUN_STARTED first.
      yield* startRun()

      if (sdkMessage.type === 'stream_event') {
        if (sdkMessage.parent_tool_use_id !== null) continue
        yield* handleStreamEvent(sdkMessage)
      } else if (sdkMessage.type === 'assistant') {
        if (sdkMessage.parent_tool_use_id !== null) continue
        yield* handleAssistant(sdkMessage)
      } else if (sdkMessage.type === 'user') {
        if (sdkMessage.parent_tool_use_id !== null) continue
        yield* handleUser(sdkMessage)
      } else if (sdkMessage.type === 'result') {
        yield* handleResult(sdkMessage)
      }
      // All other SDK message types (status, hooks, notifications, ...) are
      // harness-internal and intentionally ignored.
    }
  } catch (error) {
    // The run is dying (abort or SDK failure). Close any half-streamed tool
    // calls, then pair every started tool call with a synthetic result so the
    // next request's pending-tool-call scan doesn't try to execute them. Then
    // let the adapter surface the error as RUN_ERROR.
    yield* closePartialToolUses(true)
    yield* synthesizeUnresolvedResults()
    throw error
  }
}
