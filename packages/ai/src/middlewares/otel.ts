import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  context as otelContext,
  trace as otelTrace,
} from '@opentelemetry/api'
import { BIND_EXECUTION_SCOPE } from '../activities/chat/middleware/execution-scope'
import {
  MAX_TOKENS_KEYS,
  NESTED_MAX_TOKENS_KEY,
} from '../utilities/sampling-keys'
import { firstNumber } from '../utilities/numbers'
import { errorMessage, errorTypeName } from '../utilities/errors'
import { rebuildTokenUsage } from '../utilities/ag-ui-usage'
import { tanstackMetadata } from '../utilities/merge-metadata'
import { usageAttributes } from './usage-attributes'
import type {
  AttributeValue,
  Exception,
  Meter,
  Span,
  SpanOptions,
  Tracer,
} from '@opentelemetry/api'
import type { WithExecutionScope } from '../activities/chat/middleware/execution-scope'
import type {
  ChatMiddleware,
  ChatMiddlewareContext,
} from '../activities/chat/middleware/types'
import type {
  GenerationActivity,
  GenerationMiddleware,
  GenerationMiddlewareContext,
} from '../activities/middleware/types'
import type { TokenUsage, Tool, ToolCall } from '../types'

/**
 * Scope (role) of an OTel span emitted by this middleware.
 *
 * - `chat` — the root span for a single `chat()` call
 * - `iteration` — one per provider model call (agent-loop `beforeModel`
 *   turn, or the separate `structuredOutput` finalization when
 *   `outputSchema` skips the agent loop — see #1054)
 * - `tool` — one per tool execution inside an iteration
 * - `generation` — the single span for a media activity call
 *   (`generateImage`, `generateVideo`, `generateSpeech`, …)
 */
export type OtelSpanScope = 'chat' | 'iteration' | 'tool' | 'generation'

/**
 * Span metadata passed to `spanNameFormatter`, `attributeEnricher`,
 * `onBeforeSpanStart`, and `onSpanEnd`. Discriminated by `kind` so that
 * tool-only fields narrow automatically inside callback bodies.
 */
export type OtelSpanInfo<TScope extends OtelSpanScope = OtelSpanScope> =
  TScope extends 'chat'
    ? { kind: 'chat'; ctx: ChatMiddlewareContext }
    : TScope extends 'iteration'
      ? { kind: 'iteration'; ctx: ChatMiddlewareContext; iteration: number }
      : TScope extends 'tool'
        ? {
            kind: 'tool'
            ctx: ChatMiddlewareContext
            iteration: number
            toolName: string
            toolCallId: string
          }
        : TScope extends 'generation'
          ? { kind: 'generation'; ctx: GenerationMiddlewareContext }
          : never

/**
 * `gen_ai.operation.name` per activity. Chat uses the GenAI semconv value;
 * media operations have no semconv entry yet, so these are the de-facto names
 * consumed by GenAI backends (PostHog, Langfuse, …). Documented in
 * `docs/advanced/otel.md`.
 */
const OPERATION_NAME: Record<GenerationActivity, string> = {
  chat: 'chat',
  image: 'image_generation',
  video: 'video_generation',
  '3dModel': '3d_model_generation',
  audio: 'audio_generation',
  tts: 'text_to_speech',
  voice: 'voice_generation',
  transcription: 'transcription',
  embedding: 'embeddings',
  rerank: 'rerank',
  evaluate: 'evaluate',
  summarize: 'summarize',
  world: 'world_generation',
  motion3d: 'motion_generation',
  liveVideo: 'live_video_generation',
}

export interface OtelMiddlewareOptions {
  /** OTel `Tracer` used to start root, iteration, and tool spans. */
  tracer: Tracer
  /**
   * Optional OTel `Meter`. When provided, the middleware records
   * `gen_ai.client.operation.duration` and `gen_ai.client.token.usage`
   * histograms. Omit to disable metrics without disabling tracing.
   */
  meter?: Meter
  /**
   * When `true`, prompt and completion content is attached to iteration spans
   * as `gen_ai.*.message` / `gen_ai.choice` events and `gen_ai.input.messages` /
   * `gen_ai.output.messages` attributes, and tool spans record
   * `gen_ai.tool.call.arguments` / `gen_ai.tool.call.result`. Defaults to `false`
   * so that PII never lands on a span by accident.
   */
  captureContent?: boolean
  /**
   * Invoked on every captured content string before it lands on a span.
   * Return a redacted version. If this function throws, the middleware emits
   * the literal sentinel `"[redaction_failed]"` instead of the original text
   * — it never falls back to raw content.
   */
  redact?: (text: string) => string
  /**
   * Maximum characters kept in the per-iteration assistant text buffer used
   * to emit `gen_ai.choice` events, in tool call arguments and results, and in
   * each text part of a media span's input and output. Extra characters are
   * truncated with a trailing `"…"` marker. Defaults to 100 000. Set to `0`
   * to disable the cap. Exporters typically truncate long attribute values
   * anyway.
   */
  maxContentLength?: number
  /** Override the default span name for each `kind`. */
  spanNameFormatter?: (info: OtelSpanInfo) => string
  /** Add extra attributes to each span. */
  attributeEnricher?: (info: OtelSpanInfo) => Record<string, AttributeValue>
  /** Mutate `SpanOptions` immediately before `tracer.startSpan(...)`. */
  onBeforeSpanStart?: (info: OtelSpanInfo, options: SpanOptions) => SpanOptions
  /** Fires just before every `span.end()`. */
  onSpanEnd?: (info: OtelSpanInfo, span: Span) => void
}

interface RequestState {
  rootSpan: Span
  currentIterationSpan: Span | null
  toolSpans: Map<string, { span: Span; toolName: string }>
  iterationCount: number
  assistantTextBuffer: string
  assistantTextBufferTruncated: boolean
  startTime: number
  /**
   * Finish reason from the most recent `RUN_FINISHED` chunk. Captured in
   * `onChunk` so `onFinish` can stamp it on the root span without reading it
   * from the (base-shaped) finish info, which doesn't carry it.
   */
  lastFinishReason: string | null
  rootUsageAttributes: Record<string, number> | null
  rootUsageApplied: boolean
}

const stateByCtx = new WeakMap<ChatMiddlewareContext, RequestState>()

const DEFAULT_MAX_CONTENT_LENGTH = 100_000
const REDACTION_FAILED_SENTINEL = '[redaction_failed]'

function accumulateUsageAttributes(
  current: Record<string, number> | null,
  usage: TokenUsage,
): Record<string, number> {
  const accumulated = current ?? {}
  for (const [key, value] of Object.entries(usageAttributes(usage))) {
    if (typeof value === 'number') {
      accumulated[key] = (accumulated[key] ?? 0) + value
    }
  }
  return accumulated
}

function applyRootUsage(state: RequestState, fallbackUsage?: TokenUsage): void {
  if (state.rootUsageApplied) return

  const attributes =
    state.rootUsageAttributes ??
    (fallbackUsage ? usageAttributes(fallbackUsage) : null)
  if (attributes) state.rootSpan.setAttributes(attributes)
  state.rootUsageApplied = true
}

function serializeContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: Array<string> = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const type = (part as { type?: string }).type
    switch (type) {
      case 'text':
        parts.push(
          (
            (part as { text?: string }).text ??
            (part as { content?: string }).content ??
            ''
          ).toString(),
        )
        break
      case 'image':
        parts.push('[image]')
        break
      case 'audio':
        parts.push('[audio]')
        break
      case 'video':
        parts.push('[video]')
        break
      case 'document':
        parts.push('[document]')
        break
      case undefined:
        parts.push('[unknown]')
        break
      default:
        parts.push(`[${type}]`)
    }
  }
  return parts.join(' ')
}

type InputPart =
  | { type: 'text'; content: string }
  | { type: 'uri'; modality: string; uri: string; mime_type?: string }
  | { type: 'file'; modality: string; file_id: string; mime_type?: string }

/**
 * Structured form of `ContentPart[]` for `gen_ai.input.messages`, using the
 * OTel GenAI semconv part shapes. URL and file-handle media keep their
 * reference; inline bytes (and `data:` URLs) stay a `[type]` placeholder so
 * they never blow attribute size limits. `redact` runs on text parts only.
 */
function serializeParts(
  content: Array<unknown>,
  redact: (text: string) => string,
): Array<InputPart> {
  const parts: Array<InputPart> = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const p = part as {
      type?: string
      text?: string
      content?: string
      source?: { type?: string; value?: string; mimeType?: string }
    }
    if (p.type === 'text') {
      parts.push({
        type: 'text',
        content: redact((p.text ?? p.content ?? '').toString()),
      })
      continue
    }
    const modality = p.type ?? 'unknown'
    const { type, value, mimeType } = p.source ?? {}
    const mime = mimeType ? { mime_type: mimeType } : {}
    if (type === 'url' && value && !value.startsWith('data:')) {
      parts.push({ type: 'uri', modality, uri: value, ...mime })
    } else if (type === 'file' && value) {
      parts.push({ type: 'file', modality, file_id: value, ...mime })
    } else {
      parts.push({ type: 'text', content: `[${modality}]` })
    }
  }
  return parts
}

/** A media reference as a content part, so `serializeParts` can map it. */
function mediaPart(modality: string, url: unknown): unknown {
  return {
    type: modality,
    source: typeof url === 'string' ? { type: 'url', value: url } : undefined,
  }
}

/**
 * Content parts for a media call's inputs, read from `artifactInputs`: the
 * prompt (a string or `MediaPrompt` parts), TTS `text`, and transcription
 * `audio`. Audio is a reference only when it is an http(s) URL; a base64
 * string, `File` or `Blob` becomes a placeholder.
 */
function mediaInputParts(inputs: unknown): Array<unknown> {
  if (!inputs || typeof inputs !== 'object') return []
  const { prompt, text, audio } = inputs as Record<string, unknown>
  const parts: Array<unknown> = []
  for (const value of [prompt, text]) {
    if (typeof value === 'string') parts.push({ type: 'text', content: value })
    else if (Array.isArray(value)) parts.push(...value)
  }
  if (audio !== undefined) {
    const url =
      typeof audio === 'string' && /^https?:\/\//.test(audio) ? audio : null
    parts.push(mediaPart('audio', url))
  }
  return parts
}

/**
 * Content parts for a media call's result: generated image, audio or video
 * URLs, and transcript text. Base64 output becomes a placeholder.
 */
function mediaOutputParts(
  activity: GenerationActivity,
  result: unknown,
): Array<unknown> {
  if (!result || typeof result !== 'object') return []
  const r = result as Record<string, unknown>
  const parts: Array<unknown> = []
  if (Array.isArray(r.images)) {
    for (const image of r.images) {
      parts.push(mediaPart('image', (image as { url?: unknown } | null)?.url))
    }
  }
  // `TTSResult.audio` is a base64 string; `AudioGenerationResult.audio` is a
  // `{ url } | { b64Json }` source.
  if (r.audio !== undefined) {
    parts.push(mediaPart('audio', (r.audio as { url?: unknown } | null)?.url))
  }
  // Video and 3D put the asset on a top-level `url`. A world `url` is a viewer
  // page, not media.
  if (activity === 'video' && typeof r.url === 'string') {
    parts.push(mediaPart('video', r.url))
  }
  if (activity === '3dModel' && typeof r.url === 'string') {
    parts.push(mediaPart('model3d', r.url))
  }
  if (typeof r.text === 'string') parts.push({ type: 'text', content: r.text })
  return parts
}

function messageEventName(role: string): string {
  switch (role) {
    case 'user':
      return 'gen_ai.user.message'
    case 'assistant':
      return 'gen_ai.assistant.message'
    case 'tool':
      return 'gen_ai.tool.message'
    case 'system':
      return 'gen_ai.system.message'
    default:
      return `gen_ai.${role}.message`
  }
}

function rawModelToolArgs(toolCall: ToolCall): string {
  return toolCall.function.arguments.trim() || '{}'
}

function providerAttributes(provider: string): Record<string, AttributeValue> {
  return {
    'gen_ai.provider.name': provider,
    'gen_ai.system': provider,
  }
}

function safeCall<T>(label: string, fn: () => T): T | undefined {
  try {
    return fn()
  } catch (err) {
    // Keep middleware non-fatal, but surface callback failures so that broken
    // extension points (attributeEnricher, spanNameFormatter, onSpanEnd, ...)
    // are observable. Matches the guarantee documented in docs/advanced/otel.md.
    console.warn(`[otelMiddleware] ${label} failed`, err)
    return undefined
  }
}

export function otelMiddleware(
  options: OtelMiddlewareOptions,
): GenerationMiddleware & ChatMiddleware {
  const {
    tracer,
    meter,
    captureContent = false,
    redact = (s) => s,
    maxContentLength = DEFAULT_MAX_CONTENT_LENGTH,
    spanNameFormatter,
    attributeEnricher,
    onBeforeSpanStart,
    onSpanEnd,
  } = options

  const durationHistogram = meter?.createHistogram(
    'gen_ai.client.operation.duration',
    {
      description: 'GenAI client operation duration',
      unit: 's',
    },
  )
  const tokenHistogram = meter?.createHistogram('gen_ai.client.token.usage', {
    description: 'GenAI client token usage',
    unit: '{token}',
  })

  // Redact user content, failing closed to a sentinel string instead of ever
  // letting raw text through. Callers that pass `captureContent: true` with a
  // third-party PII redactor depend on this invariant.
  const redactContent = (text: string): string => {
    try {
      return redact(text)
    } catch (err) {
      console.warn('[otelMiddleware] otel.redact failed', err)
      return REDACTION_FAILED_SENTINEL
    }
  }

  const appendAssistantText = (state: RequestState, delta: string): void => {
    if (maxContentLength > 0) {
      if (state.assistantTextBufferTruncated) return
      const remaining = maxContentLength - state.assistantTextBuffer.length
      if (remaining <= 0) {
        state.assistantTextBufferTruncated = true
        state.assistantTextBuffer += '…'
        return
      }
      if (delta.length > remaining) {
        state.assistantTextBuffer += delta.slice(0, remaining) + '…'
        state.assistantTextBufferTruncated = true
        return
      }
    }
    state.assistantTextBuffer += delta
  }

  const closeIterationSpan = (
    state: RequestState,
    ctx: ChatMiddlewareContext,
  ): void => {
    if (!state.currentIterationSpan) return
    const span = state.currentIterationSpan
    const iteration = state.iterationCount - 1
    safeCall('otel.onSpanEnd', () =>
      onSpanEnd?.({ kind: 'iteration', ctx, iteration }, span),
    )
    span.end()
    state.currentIterationSpan = null
  }

  // --- Media activities -----------------------------------------------------
  // Media calls (image/video/audio/tts/transcription) are single request →
  // response, so they get exactly one CLIENT span — opened in `onStart` and
  // closed in the terminal hook. Keyed by the per-call context object, which is
  // distinct from the chat state map above so the two paths never collide.
  const mediaSpans = new WeakMap<GenerationMiddlewareContext, Span>()

  const recordMediaDuration = (
    ctx: GenerationMiddlewareContext,
    durationMs: number,
    errorType?: string,
  ): void => {
    if (!durationHistogram) return
    durationHistogram.record(durationMs / 1000, {
      ...providerAttributes(ctx.provider),
      'gen_ai.operation.name': OPERATION_NAME[ctx.activity],
      'gen_ai.request.model': ctx.model,
      ...(errorType ? { 'error.type': errorType } : {}),
    })
  }

  const capText = (text: string): string =>
    maxContentLength > 0 && text.length > maxContentLength
      ? text.slice(0, maxContentLength) + '…'
      : text

  // Media prompts and transcripts are single strings, so cap each text part
  // with `maxContentLength` the same way the chat completion buffer is capped.
  const redactMediaText = (text: string): string => redactContent(capText(text))

  const setMediaMessages = (
    span: Span,
    direction: 'input' | 'output',
    parts: Array<unknown>,
  ): void => {
    const content = serializeParts(parts, redactMediaText)
    if (content.length === 0) return
    const json = JSON.stringify([
      { role: direction === 'input' ? 'user' : 'assistant', content },
    ])
    span.setAttribute(`gen_ai.${direction}.messages`, json)
    span.setAttribute(`langfuse.observation.${direction}`, json)
  }

  const startMediaSpan = (ctx: GenerationMiddlewareContext): void => {
    safeCall('otel.onStart', () => {
      const operationName = OPERATION_NAME[ctx.activity]
      const info: OtelSpanInfo<'generation'> = { kind: 'generation', ctx }
      const name =
        safeCall('otel.spanNameFormatter', () => spanNameFormatter?.(info)) ??
        `${operationName} ${ctx.model}`
      const baseOptions: SpanOptions = {
        kind: SpanKind.CLIENT,
        attributes: {
          ...providerAttributes(ctx.provider),
          'gen_ai.operation.name': operationName,
          'gen_ai.request.model': ctx.model,
        },
      }
      const spanOptions =
        safeCall('otel.onBeforeSpanStart', () =>
          onBeforeSpanStart?.(info, baseOptions),
        ) ?? baseOptions
      const span = tracer.startSpan(name, spanOptions)
      const enriched = safeCall('otel.attributeEnricher', () =>
        attributeEnricher?.(info),
      )
      if (enriched) span.setAttributes(enriched)
      mediaSpans.set(ctx, span)

      if (captureContent) {
        setMediaMessages(span, 'input', mediaInputParts(ctx.artifactInputs))
        // Observe the result through a transform: the terminal hooks never
        // see it. Returns `undefined`, so the result is left unchanged.
        ctx.resultTransforms.push((result) => {
          safeCall('otel.captureOutput', () =>
            setMediaMessages(
              span,
              'output',
              mediaOutputParts(ctx.activity, result),
            ),
          )
          return undefined
        })
      }
    })
  }

  const endMediaSpan = (
    ctx: GenerationMiddlewareContext,
    finalize: (span: Span) => void,
  ): void => {
    const span = mediaSpans.get(ctx)
    mediaSpans.delete(ctx)
    if (!span) return
    finalize(span)
    safeCall('otel.onSpanEnd', () =>
      onSpanEnd?.({ kind: 'generation', ctx }, span),
    )
    span.end()
  }

  const normalizeModelToolArgs = (modelArgs: unknown): string => {
    if (typeof modelArgs === 'string') {
      const trimmed = modelArgs.trim()
      if (!trimmed) return '{}'
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        return '[invalid_tool_args]'
      }
      return (
        safeCall('otel.serializeToolArgs', () => JSON.stringify(parsed)) ??
        '[unserializable_tool_args]'
      )
    }
    return (
      safeCall('otel.serializeToolArgs', () =>
        JSON.stringify(modelArgs ?? null),
      ) ?? '[unserializable_tool_args]'
    )
  }

  const stampToolInput = (toolSpan: Span, modelArgs: unknown): void => {
    if (!captureContent) return
    const argsBody = normalizeModelToolArgs(modelArgs)
    const redactedArgs = capText(redactContent(argsBody))
    toolSpan.setAttribute('gen_ai.tool.call.arguments', redactedArgs)
    const toolInputJson = JSON.stringify([
      { role: 'tool', content: redactedArgs },
    ])
    toolSpan.setAttribute('gen_ai.input.messages', toolInputJson)
    // Langfuse-native (highest priority in Langfuse mapping).
    toolSpan.setAttribute('langfuse.observation.input', toolInputJson)
  }

  const ensureToolSpan = (
    ctx: ChatMiddlewareContext,
    tool: Tool | undefined,
    toolName: string,
    toolCallId: string,
    modelArgs: unknown,
  ): { span: Span; toolName: string } | undefined => {
    // A client tool runs in the client, not here, so it gets no
    // execute_tool span. Middleware sees its input before dispatch.
    if (tool && !tool.execute) return undefined
    const state = stateByCtx.get(ctx)
    if (!state) return undefined
    const existing = state.toolSpans.get(toolCallId)
    if (existing) return existing

    const parent = state.currentIterationSpan ?? state.rootSpan
    const info: OtelSpanInfo<'tool'> = {
      kind: 'tool',
      ctx,
      toolName,
      toolCallId,
      iteration: state.iterationCount - 1,
    }
    const name =
      safeCall('otel.spanNameFormatter', () => spanNameFormatter?.(info)) ??
      `execute_tool ${toolName}`

    const baseAttrs: Record<string, AttributeValue> = {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': toolName,
      'gen_ai.tool.call.id': toolCallId,
      'gen_ai.tool.type': 'function',
    }
    const baseOptions: SpanOptions = {
      kind: SpanKind.INTERNAL,
      attributes: baseAttrs,
    }
    const spanOptions =
      safeCall('otel.onBeforeSpanStart', () =>
        onBeforeSpanStart?.(info, baseOptions),
      ) ?? baseOptions

    const parentCtx = otelTrace.setSpan(otelContext.active(), parent)
    let toolSpan!: Span
    otelContext.with(parentCtx, () => {
      toolSpan = tracer.startSpan(name, spanOptions, parentCtx)
    })

    const enriched = safeCall('otel.attributeEnricher', () =>
      attributeEnricher?.(info),
    )
    if (enriched) toolSpan.setAttributes(enriched)

    // Stamp the model's tool args onto the tool span (never post-transformArgs
    // middleware-injected values) so backends have input without leaking secrets.
    stampToolInput(toolSpan, modelArgs)

    const entry = { span: toolSpan, toolName }
    state.toolSpans.set(toolCallId, entry)
    return entry
  }

  // A harness can call execute() through the sandbox bridge while the model
  // streams. The bridge has no provider call id and never enters the engine's
  // tool hooks. Bind the span where the tool runs, even on a separate MCP request.
  // The mark is on the tool, so it survives a later middleware that copies the
  // tool and replaces execute(). Its value is the request state of the wrap.
  const TRACED = Symbol('otel.traced')
  const traceAdapterTool = (
    ctx: ChatMiddlewareContext,
    state: RequestState,
    tool: Tool,
  ): Tool => {
    const execute = tool.execute
    if (!execute || Reflect.get(tool, TRACED) === state) return tool
    // The receiver is the caller's tool. The copy below has no prototype.
    const wrapped: NonNullable<Tool['execute']> = (args, context) => {
      // Engine calls have their own span and may carry transformed arguments.
      const bind = middleware[BIND_EXECUTION_SCOPE]?.tool
      if (context?.toolCallId !== undefined || !bind)
        return execute.call(tool, args, context)

      const toolCallId = ctx.createId('bridge')
      const toolCall: ToolCall = {
        id: toolCallId,
        type: 'function',
        function: {
          name: tool.name,
          arguments: captureContent ? normalizeModelToolArgs(args) : '',
        },
      }
      const call = { tool, toolCall, toolCallId, toolName: tool.name, args }
      const start = Date.now()
      const success = (result: unknown) => {
        void middleware.onAfterToolCall?.(ctx, {
          ...call,
          ok: true,
          result,
          duration: Date.now() - start,
        })
        return result
      }
      const failure = (error: unknown): never => {
        void middleware.onAfterToolCall?.(ctx, {
          ...call,
          ok: false,
          error,
          duration: Date.now() - start,
        })
        throw error
      }
      try {
        const result = bind(ctx, call, () => execute.call(tool, args, context))
        return result &&
          typeof result === 'object' &&
          'then' in result &&
          typeof result.then === 'function'
          ? Promise.resolve(result).then(success, failure)
          : success(result)
      } catch (error) {
        return failure(error)
      }
    }
    const traced: Tool = { ...tool, execute: wrapped }
    Object.defineProperty(traced, TRACED, { value: state, enumerable: true })
    return traced
  }

  const middleware: WithExecutionScope<GenerationMiddleware & ChatMiddleware> =
    {
      name: 'otel',

      onStart(ctx) {
        // Media activities get one CLIENT span; chat builds the root/iteration
        // tree below. The cast is sound: the chat runner only ever passes a
        // ChatMiddlewareContext, which `activity: 'chat'` narrows to at runtime.
        if (ctx.activity !== 'chat') {
          startMediaSpan(ctx)
          return
        }
        const chatCtx = ctx as ChatMiddlewareContext
        safeCall('otel.onStart', () => {
          const info: OtelSpanInfo<'chat'> = { kind: 'chat', ctx: chatCtx }
          const name =
            safeCall('otel.spanNameFormatter', () =>
              spanNameFormatter?.(info),
            ) ?? `chat ${chatCtx.model}`
          const baseOptions: SpanOptions = {
            kind: SpanKind.INTERNAL,
            attributes: {
              ...providerAttributes(chatCtx.provider),
              'gen_ai.request.model': chatCtx.model,
              ...(chatCtx.threadId
                ? { 'gen_ai.conversation.id': chatCtx.threadId }
                : {}),
              // NOTE: `gen_ai.operation.name` is deliberately NOT set on the
              // root span. The root represents a `chat()` invocation that may
              // span multiple model calls; only iteration spans correspond to
              // a single chat operation. Backends that map `operation.name=chat`
              // to a "generation" event (e.g. PostHog LLM Analytics) would
              // otherwise emit a duplicate generation for the wrapper span.
            },
          }
          const spanOptions =
            safeCall('otel.onBeforeSpanStart', () =>
              onBeforeSpanStart?.(info, baseOptions),
            ) ?? baseOptions
          const rootSpan = tracer.startSpan(name, spanOptions)

          const enriched = safeCall('otel.attributeEnricher', () =>
            attributeEnricher?.(info),
          )
          if (enriched) rootSpan.setAttributes(enriched)

          stateByCtx.set(chatCtx, {
            rootSpan,
            currentIterationSpan: null,
            toolSpans: new Map(),
            iterationCount: 0,
            assistantTextBuffer: '',
            assistantTextBufferTruncated: false,
            startTime: Date.now(),
            lastFinishReason: null,
            rootUsageAttributes: null,
            rootUsageApplied: false,
          })
        })
      },

      onConfig(ctx, config) {
        // Open an iteration span for every provider model call:
        // - `beforeModel`: agent-loop chatStream turns
        // - `structuredOutput`: separate structured-output finalization
        //   (no-tools + outputSchema skips the agent loop, so without this
        //   phase there is no generation span and captureContent is a silent
        //   no-op — see #1054).
        // Native-combined mode never fires `structuredOutput`, so a run that
        // already opened spans via `beforeModel` is not double-counted.
        if (ctx.phase !== 'beforeModel' && ctx.phase !== 'structuredOutput')
          return
        return safeCall('otel.onConfig', () => {
          const state = stateByCtx.get(ctx)
          if (!state) return

          // The previous iteration's span stays open through tool execution and
          // onUsage so that tool spans nest under it and token attributes land
          // on it. Close it here, just before opening the next iteration.
          closeIterationSpan(state, ctx)

          // Number spans by the order of model calls this middleware has seen,
          // not by `ctx.iteration`. After an agent-loop turn, structured-output
          // finalization reuses the engine's last iteration index; using our
          // own counter keeps finalization as a distinct leaf (#N+1).
          const iteration = state.iterationCount

          const info: OtelSpanInfo<'iteration'> = {
            kind: 'iteration',
            ctx,
            iteration,
          }
          const name =
            safeCall('otel.spanNameFormatter', () =>
              spanNameFormatter?.(info),
            ) ?? `chat ${ctx.model} #${iteration}`

          const baseAttrs: Record<string, AttributeValue> = {
            ...providerAttributes(ctx.provider),
            'gen_ai.operation.name': 'chat',
            'gen_ai.request.model': ctx.model,
            ...(ctx.threadId ? { 'gen_ai.conversation.id': ctx.threadId } : {}),
            'tanstack.ai.iteration': iteration,
          }
          // Sampling options now live in provider-native `modelOptions`, and
          // providers spell them differently (e.g. `max_output_tokens`,
          // `max_completion_tokens`, `maxOutputTokens`, `num_predict`). Read the
          // first numeric value among the known spellings — including Ollama's
          // nested `options` — so gen_ai attributes populate across providers.
          const sampling = config.modelOptions ?? {}
          const nestedOptions =
            sampling['options'] && typeof sampling['options'] === 'object'
              ? (sampling['options'] as Record<string, unknown>)
              : undefined
          const samplingTemperature = firstNumber(
            sampling['temperature'],
            nestedOptions?.['temperature'],
          )
          const samplingTopP = firstNumber(
            sampling['top_p'],
            sampling['topP'],
            nestedOptions?.['top_p'],
          )
          // Spellings come from the shared `MAX_TOKENS_KEYS` table so this stays
          // in lockstep with the summarize wrapper's caller-limit detection.
          const samplingMaxTokens = firstNumber(
            ...MAX_TOKENS_KEYS.map((k) => sampling[k]),
            nestedOptions?.[NESTED_MAX_TOKENS_KEY],
          )
          if (samplingTemperature !== undefined)
            baseAttrs['gen_ai.request.temperature'] = samplingTemperature
          if (samplingTopP !== undefined)
            baseAttrs['gen_ai.request.top_p'] = samplingTopP
          if (samplingMaxTokens !== undefined)
            baseAttrs['gen_ai.request.max_tokens'] = samplingMaxTokens

          const baseOptions: SpanOptions = {
            kind: SpanKind.CLIENT,
            attributes: baseAttrs,
          }
          const spanOptions =
            safeCall('otel.onBeforeSpanStart', () =>
              onBeforeSpanStart?.(info, baseOptions),
            ) ?? baseOptions

          const parentCtx = otelTrace.setSpan(
            otelContext.active(),
            state.rootSpan,
          )
          let iterSpan!: Span
          otelContext.with(parentCtx, () => {
            // Pass the parent context explicitly as the 3rd arg — this is a
            // real-OTel-compatible way to ensure the span is parented to
            // `rootSpan` even when the host app has not registered a context
            // manager (e.g. in tests or minimal setups).
            iterSpan = tracer.startSpan(name, spanOptions, parentCtx)
          })

          const enriched = safeCall('otel.attributeEnricher', () =>
            attributeEnricher?.(info),
          )
          if (enriched) iterSpan.setAttributes(enriched)

          state.currentIterationSpan = iterSpan
          state.assistantTextBuffer = ''
          state.assistantTextBufferTruncated = false

          if (captureContent) {
            const systemPromptContents = config.systemPrompts.map((p) =>
              typeof p === 'string' ? p : p.content,
            )
            // Anthropic prompt-caching users need to know which prompt carried
            // `cache_control`: it's the one attribute that explains cache
            // hit/miss in observability. Serialise per-prompt metadata as a
            // single JSON span attribute so backends that don't understand
            // GenAI events can still surface it. Kept off span events to
            // avoid breaking the one-event-per-message GenAI semconv contract.
            const systemPromptMetadata = config.systemPrompts.map((p) =>
              typeof p === 'string' || p.metadata === undefined
                ? null
                : p.metadata,
            )
            if (systemPromptMetadata.some((m) => m !== null)) {
              iterSpan.setAttribute(
                'tanstack.ai.system_prompt.metadata',
                JSON.stringify(systemPromptMetadata),
              )
            }

            // Build span events (older semconv) and `gen_ai.input.messages`
            // (current semconv, #1525) in a single pass so serializeContent and
            // redactContent execute once per message.
            const inputMessages: Array<{
              role: string
              content: string | Array<InputPart>
            }> = []
            for (const sys of systemPromptContents) {
              const redacted = redactContent(sys)
              iterSpan.addEvent('gen_ai.system.message', {
                content: redacted,
              })
              inputMessages.push({
                role: 'system',
                content: redacted,
              })
            }
            for (const m of config.messages) {
              if (Array.isArray(m.content)) {
                const body = serializeContent(m.content)
                if (body.length > 0) {
                  iterSpan.addEvent(messageEventName(m.role), {
                    content: redactContent(body),
                  })
                }
                const parts = serializeParts(m.content, redactContent)
                if (parts.length > 0) {
                  inputMessages.push({ role: m.role, content: parts })
                }
                continue
              }
              const body = serializeContent(m.content)
              if (body.length === 0) continue
              const redacted = redactContent(body)
              iterSpan.addEvent(messageEventName(m.role), {
                content: redacted,
              })
              inputMessages.push({
                role: m.role,
                content: redacted,
              })
            }
            if (inputMessages.length > 0) {
              const inputJson = JSON.stringify(inputMessages)
              // Current OTel GenAI semconv — Sentry / PostHog / Datadog read
              // prompt content from this attribute.
              iterSpan.setAttribute('gen_ai.input.messages', inputJson)
              // Langfuse-native attribute. Highest priority in Langfuse's OTLP
              // ingestion (checked before events and gen_ai.input.messages) so
              // the Input panel populates reliably. Harmless to other backends —
              // the attribute is namespaced and unrecognised keys are ignored.
              iterSpan.setAttribute('langfuse.observation.input', inputJson)

              // Mirror the first iteration's input onto the root span and at
              // trace level so Langfuse fills Input on the trace card and the
              // chat-level observation. Later iterations append tool-call /
              // assistant messages that are useful per-iteration but noise at
              // the chat / trace level.
              if (state.iterationCount === 0) {
                state.rootSpan.setAttribute(
                  'langfuse.observation.input',
                  inputJson,
                )
                state.rootSpan.setAttribute('langfuse.trace.input', inputJson)
              }
            }
          }

          state.iterationCount += 1
          if (ctx.phase === 'beforeModel' && config.tools.length) {
            const tools = config.tools.map((tool) =>
              traceAdapterTool(ctx, state, tool),
            )
            if (tools.some((tool, i) => tool !== config.tools[i]))
              return { tools }
          }
          return undefined
        })
      },

      onChunk(ctx, chunk) {
        if (
          chunk.type !== 'RUN_FINISHED' &&
          (!captureContent || chunk.type !== 'TEXT_MESSAGE_CONTENT')
        ) {
          return undefined
        }
        safeCall('otel.onChunk', () => {
          const state = stateByCtx.get(ctx)
          if (!state) return

          if (captureContent && chunk.type === 'TEXT_MESSAGE_CONTENT') {
            appendAssistantText(state, chunk.delta)
          }

          if (chunk.type !== 'RUN_FINISHED') return
          const tanstack = tanstackMetadata(chunk)
          const extra = chunk as {
            finishReason?: string | null
            model?: string
          }
          const finishReason = extra.finishReason ?? tanstack?.finishReason
          const model = extra.model ?? tanstack?.model
          // Capture for the root-span finish_reasons attribute set in onFinish,
          // which receives base-shaped info without a finishReason field.
          if (finishReason) state.lastFinishReason = finishReason
          const span = state.currentIterationSpan
          if (!span) return

          if (finishReason) {
            span.setAttribute('gen_ai.response.finish_reasons', [finishReason])
          }
          if (model) span.setAttribute('gen_ai.response.model', model)

          // Set usage attributes on the iteration span directly from the chunk
          // so they're available before `onUsage` fires. Histogram recording is
          // deliberately NOT done here — the chat runner always invokes
          // `runOnUsage` when `chunk.usage` is present, and `onUsage` is the
          // canonical place for the metric. Recording in both would double-count.
          const tokenUsage = rebuildTokenUsage(chunk.usage, tanstack?.usage)
          if (tokenUsage) {
            span.setAttributes(usageAttributes(tokenUsage))
          }

          if (captureContent && state.assistantTextBuffer.length > 0) {
            const completion = redactContent(state.assistantTextBuffer)
            const outputJson = JSON.stringify([
              { role: 'assistant', content: completion },
            ])
            // Event form (older semconv) — kept for backends that consume it.
            span.addEvent('gen_ai.choice', { content: completion })
            // Attribute form (current semconv) — required by backends like
            // PostHog that read completion content from `gen_ai.output.messages`.
            span.setAttribute('gen_ai.output.messages', outputJson)
            // Langfuse-native attribute (highest priority in Langfuse mapping).
            span.setAttribute('langfuse.observation.output', outputJson)
            // Mirror to the root span and trace card. Each iteration overwrites,
            // so the final iteration's completion lands on the root — which is
            // the final answer the user saw, not an intermediate tool-call turn.
            state.rootSpan.setAttribute(
              'langfuse.observation.output',
              outputJson,
            )
            state.rootSpan.setAttribute('langfuse.trace.output', outputJson)
            state.assistantTextBuffer = ''
            state.assistantTextBufferTruncated = false
          }

          // Intentionally leave the iteration span open: tool spans started
          // after `RUN_FINISHED` (tool_calls finishReason) must nest under it,
          // and `onUsage` may still fire. The span is closed in `onConfig` when
          // the next iteration starts, or in `onFinish` / `onError` / `onAbort`.
        })
        return undefined
      },

      onUsage(ctx, usage) {
        if (ctx.activity !== 'chat') {
          // Media: stamp usage on the single span. No token histogram — media
          // unit billing lands as span attributes via usageAttributes, matching
          // prior media behavior and avoiding chat-shaped token metrics.
          safeCall('otel.onUsage', () => {
            const span = mediaSpans.get(ctx)
            if (span) span.setAttributes(usageAttributes(usage))
          })
          return
        }
        const chatCtx = ctx as ChatMiddlewareContext
        safeCall('otel.onUsage', () => {
          const state = stateByCtx.get(chatCtx)
          if (!state) return

          state.rootUsageAttributes = accumulateUsageAttributes(
            state.rootUsageAttributes,
            usage,
          )

          // Always record the token histogram — metrics don't depend on having
          // an iteration span, and skipping here would drop metric data if an
          // adapter emits `onUsage` outside the iteration window.
          if (tokenHistogram) {
            const metricAttrs = {
              ...providerAttributes(chatCtx.provider),
              'gen_ai.operation.name': 'chat',
              'gen_ai.request.model': chatCtx.model,
            }
            tokenHistogram.record(usage.promptTokens, {
              ...metricAttrs,
              'gen_ai.token.type': 'input',
            })
            tokenHistogram.record(usage.completionTokens, {
              ...metricAttrs,
              'gen_ai.token.type': 'output',
            })
          }

          const span = state.currentIterationSpan ?? state.rootSpan
          span.setAttributes(usageAttributes(usage))
        })
      },

      onBeforeToolCall(ctx, hookCtx) {
        safeCall('otel.onBeforeToolCall', () => {
          ensureToolSpan(
            ctx,
            hookCtx.tool,
            hookCtx.toolName,
            hookCtx.toolCallId,
            rawModelToolArgs(hookCtx.toolCall),
          )
        })
        return undefined
      },

      onAfterToolCall(ctx, info) {
        safeCall('otel.onAfterToolCall', () => {
          const state = stateByCtx.get(ctx)
          if (!state) return
          const entry =
            state.toolSpans.get(info.toolCallId) ??
            ensureToolSpan(
              ctx,
              info.tool,
              info.toolName,
              info.toolCallId,
              rawModelToolArgs(info.toolCall),
            )
          if (!entry) return
          const { span: toolSpan } = entry

          const outcome = info.ok ? 'success' : 'error'
          toolSpan.setAttribute('tanstack.ai.tool.outcome', outcome)

          if (!info.ok && info.error !== undefined) {
            toolSpan.recordException(info.error as Exception)
            const msg = errorMessage(info.error)
            toolSpan.setStatus({
              code: SpanStatusCode.ERROR,
              ...(msg !== undefined && { message: msg }),
            })
          }

          if (captureContent) {
            // Serialization can throw on circular refs or `BigInt` values. If it
            // does, fall back to a sentinel so the rest of this handler (span
            // end, onSpanEnd, toolSpans cleanup) still runs — otherwise the tool
            // span would dangle until the onFinish/onError sweep.
            const body =
              typeof info.result === 'string'
                ? info.result
                : (safeCall('otel.serializeToolResult', () =>
                    JSON.stringify(info.result ?? null),
                  ) ?? '[unserializable_tool_result]')
            const redactedBody = capText(redactContent(body))
            if (info.ok || info.result !== undefined) {
              toolSpan.setAttribute('gen_ai.tool.call.result', redactedBody)
            }
            if (state.currentIterationSpan) {
              state.currentIterationSpan.addEvent('gen_ai.tool.message', {
                content: redactedBody,
                tool_call_id: info.toolCallId,
              })
            }
            // Output panel of the tool span itself — `gen_ai.output.messages` is
            // what current GenAI semconv consumers (e.g. PostHog) read.
            const toolOutputJson = JSON.stringify([
              { role: 'tool', content: redactedBody },
            ])
            toolSpan.setAttribute('gen_ai.output.messages', toolOutputJson)
            // Langfuse-native (highest priority in Langfuse mapping).
            toolSpan.setAttribute('langfuse.observation.output', toolOutputJson)
          }

          safeCall('otel.onSpanEnd', () =>
            onSpanEnd?.(
              {
                kind: 'tool',
                ctx,
                toolName: info.toolName,
                toolCallId: info.toolCallId,
                iteration: state.iterationCount - 1,
              },
              toolSpan,
            ),
          )
          toolSpan.end()
          state.toolSpans.delete(info.toolCallId)
        })
      },

      onError(ctx, info) {
        if (ctx.activity !== 'chat') {
          safeCall('otel.onError', () => {
            const message = errorMessage(info.error)
            endMediaSpan(ctx, (span) => {
              span.recordException(info.error as Exception)
              span.setStatus({
                code: SpanStatusCode.ERROR,
                ...(message !== undefined ? { message } : {}),
              })
            })
            recordMediaDuration(ctx, info.duration, errorTypeName(info.error))
          })
          return
        }
        const chatCtx = ctx as ChatMiddlewareContext
        safeCall('otel.onError', () => {
          const state = stateByCtx.get(chatCtx)
          if (!state) return

          const errType = errorTypeName(info.error)
          const message = errorMessage(info.error)
          const statusMessage =
            message !== undefined ? { message } : ({} as const)
          const exception = info.error as Exception

          const iterationSpan = state.currentIterationSpan
          if (iterationSpan) {
            iterationSpan.recordException(exception)
            iterationSpan.setStatus({
              code: SpanStatusCode.ERROR,
              ...statusMessage,
            })
            safeCall('otel.onSpanEnd', () =>
              onSpanEnd?.(
                {
                  kind: 'iteration',
                  ctx: chatCtx,
                  iteration: state.iterationCount - 1,
                },
                iterationSpan,
              ),
            )
            iterationSpan.end()
            state.currentIterationSpan = null
          }

          for (const [id, entry] of state.toolSpans) {
            const { span, toolName } = entry
            span.recordException(exception)
            span.setStatus({ code: SpanStatusCode.ERROR, ...statusMessage })
            safeCall('otel.onSpanEnd', () =>
              onSpanEnd?.(
                {
                  kind: 'tool',
                  ctx: chatCtx,
                  toolCallId: id,
                  toolName,
                  iteration: state.iterationCount - 1,
                },
                span,
              ),
            )
            span.end()
            state.toolSpans.delete(id)
          }

          state.rootSpan.recordException(exception)
          state.rootSpan.setStatus({
            code: SpanStatusCode.ERROR,
            ...statusMessage,
          })

          if (durationHistogram) {
            durationHistogram.record(info.duration / 1000, {
              ...providerAttributes(chatCtx.provider),
              'gen_ai.operation.name': 'chat',
              'gen_ai.request.model': chatCtx.model,
              'error.type': errType,
            })
          }

          applyRootUsage(state)
          safeCall('otel.onSpanEnd', () =>
            onSpanEnd?.({ kind: 'chat', ctx: chatCtx }, state.rootSpan),
          )
          state.rootSpan.end()
          stateByCtx.delete(chatCtx)
        })
      },

      onAbort(ctx, info) {
        if (ctx.activity !== 'chat') {
          // Media abandonment (e.g. a video stream dropped before completion).
          safeCall('otel.onAbort', () => {
            endMediaSpan(ctx, (span) => {
              span.setAttribute('tanstack.ai.completion.reason', 'cancelled')
              span.setStatus({
                code: SpanStatusCode.ERROR,
                message: info.reason ?? 'cancelled',
              })
            })
            recordMediaDuration(ctx, info.duration, 'cancelled')
          })
          return
        }
        const chatCtx = ctx as ChatMiddlewareContext
        safeCall('otel.onAbort', () => {
          const state = stateByCtx.get(chatCtx)
          if (!state) return

          const closeCancelled = (span: Span): void => {
            // `gen_ai.completion.reason` is not part of the GenAI semconv; use a
            // TanStack-namespaced attribute so downstream exporters don't treat
            // it as standard. The span status still carries the error code.
            span.setAttribute('tanstack.ai.completion.reason', 'cancelled')
            span.setStatus({ code: SpanStatusCode.ERROR, message: 'cancelled' })
          }

          const iterationSpan = state.currentIterationSpan
          if (iterationSpan) {
            closeCancelled(iterationSpan)
            safeCall('otel.onSpanEnd', () =>
              onSpanEnd?.(
                {
                  kind: 'iteration',
                  ctx: chatCtx,
                  iteration: state.iterationCount - 1,
                },
                iterationSpan,
              ),
            )
            iterationSpan.end()
            state.currentIterationSpan = null
          }
          for (const [id, entry] of state.toolSpans) {
            const { span, toolName } = entry
            closeCancelled(span)
            safeCall('otel.onSpanEnd', () =>
              onSpanEnd?.(
                {
                  kind: 'tool',
                  ctx: chatCtx,
                  toolCallId: id,
                  toolName,
                  iteration: state.iterationCount - 1,
                },
                span,
              ),
            )
            span.end()
            state.toolSpans.delete(id)
          }
          closeCancelled(state.rootSpan)

          if (durationHistogram) {
            durationHistogram.record(info.duration / 1000, {
              ...providerAttributes(chatCtx.provider),
              'gen_ai.operation.name': 'chat',
              'gen_ai.request.model': chatCtx.model,
              'error.type': 'cancelled',
            })
          }

          applyRootUsage(state)
          safeCall('otel.onSpanEnd', () =>
            onSpanEnd?.({ kind: 'chat', ctx: chatCtx }, state.rootSpan),
          )
          state.rootSpan.end()
          stateByCtx.delete(chatCtx)
        })
      },

      onFinish(ctx, info) {
        if (ctx.activity !== 'chat') {
          safeCall('otel.onFinish', () => {
            endMediaSpan(ctx, (span) => {
              if (info.usage) span.setAttributes(usageAttributes(info.usage))
            })
            recordMediaDuration(ctx, info.duration)
          })
          return
        }
        const chatCtx = ctx as ChatMiddlewareContext
        safeCall('otel.onFinish', () => {
          const state = stateByCtx.get(chatCtx)
          if (!state) return

          // Close any tool spans that never received `onAfterToolCall` (adapter
          // quirk). Done before the iteration span so the hierarchy is closed
          // in depth-first order.
          for (const [id, entry] of state.toolSpans) {
            const { span, toolName } = entry
            span.setAttribute('tanstack.ai.tool.outcome', 'unknown')
            safeCall('otel.onSpanEnd', () =>
              onSpanEnd?.(
                {
                  kind: 'tool',
                  ctx: chatCtx,
                  toolCallId: id,
                  toolName,
                  iteration: state.iterationCount - 1,
                },
                span,
              ),
            )
            span.end()
            state.toolSpans.delete(id)
          }

          // The final iteration's span is still open because we keep it open
          // through tool execution and `onUsage`. Close it now.
          closeIterationSpan(state, chatCtx)

          if (durationHistogram) {
            durationHistogram.record(info.duration / 1000, {
              ...providerAttributes(chatCtx.provider),
              'gen_ai.operation.name': 'chat',
              'gen_ai.request.model': chatCtx.model,
            })
          }

          if (state.lastFinishReason) {
            state.rootSpan.setAttribute('gen_ai.response.finish_reasons', [
              state.lastFinishReason,
            ])
          }
          state.rootSpan.setAttribute(
            'tanstack.ai.iterations',
            state.iterationCount,
          )

          applyRootUsage(state, info.usage)
          safeCall('otel.onSpanEnd', () =>
            onSpanEnd?.({ kind: 'chat', ctx: chatCtx }, state.rootSpan),
          )
          state.rootSpan.end()
          stateByCtx.delete(chatCtx)
        })
      },
    }

  middleware[BIND_EXECUTION_SCOPE] = {
    model(ctx, fn) {
      const iterSpan = stateByCtx.get(ctx)?.currentIterationSpan
      if (!iterSpan) return fn()
      const activeCtx = otelTrace.setSpan(otelContext.active(), iterSpan)
      return otelContext.with(activeCtx, fn)
    },
    tool(ctx, hookCtx, fn) {
      const entry = safeCall('otel.bindToolScope', () =>
        ensureToolSpan(
          ctx,
          hookCtx.tool,
          hookCtx.toolName,
          hookCtx.toolCallId,
          rawModelToolArgs(hookCtx.toolCall),
        ),
      )
      if (!entry) return fn()
      const activeCtx = otelTrace.setSpan(otelContext.active(), entry.span)
      return otelContext.with(activeCtx, fn)
    },
    detached(ctx, fn) {
      if (!stateByCtx.has(ctx)) return fn()
      return otelContext.with(ROOT_CONTEXT, fn)
    },
  }

  return middleware
}
