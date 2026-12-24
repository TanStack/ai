import {
  PermissionDecisionCapability,
  PermissionResources,
  PermissionRules,
  definePlugin,
} from '@tanstack/ai-harness'
import { mediaIdOf, mediaPart } from '@tanstack/ai-harness/media'
import { arrayBufferToBase64, base64ToUint8Array } from '@tanstack/ai-utils'
import {
  matchesPlanTask,
  openComputer,
  readCheckedInput,
} from './create-computer-use'
import type {
  AnyChatMiddleware,
  AnyTool,
  ContentPart,
  ModelMessage,
} from '@tanstack/ai'
import type { PluginSessionApi } from '@tanstack/ai-harness'
import type {
  CreateComputerUseOptions,
  PlannedComputerUseOptions,
} from './create-computer-use'

/** Options for the `computerUse` harness plugin. */
export interface ComputerUsePluginOptions extends CreateComputerUseOptions {
  /**
   * How many of the newest screenshots the model gets. An older screenshot
   * goes to the model as a 1x1 image. The transcript keeps every
   * screenshot. The default is 3.
   */
  keepScreenshots?: number
}

/**
 * The permission action of a computer call with provider safety checks.
 * `@unsaved:` makes it ask each time: an `always` answer saves no rule.
 */
const SAFETY_CHECK = 'computer-safety-check@unsaved:'
const PLAN_APPROVAL = 'computer-plan@unsaved:'

/**
 * A 1x1 PNG. It replaces an old screenshot, because the OpenAI computer call
 * output must have an image.
 */
const PLACEHOLDER: ContentPart = {
  type: 'image',
  source: {
    type: 'data',
    value:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    mimeType: 'image/png',
  },
}

/** True when a computer input has safety checks, or checks that do not parse. */
function hasSafetyChecks(input: unknown) {
  const checked = readCheckedInput(input)
  return checked === null || checked.checks.length > 0
}

/**
 * `messages`, with the images of all but the newest `keep` results of the
 * tools in `names` swapped for a 1x1 image. The same array when nothing
 * changes.
 */
export function keepNewestScreenshots(
  messages: Array<ModelMessage>,
  names: ReadonlySet<string>,
  keep: number,
) {
  const callIds = new Set(
    messages.flatMap((message) =>
      (message.toolCalls ?? [])
        .filter((call) => names.has(call.function.name))
        .map((call) => call.id),
    ),
  )
  let seen = 0
  let changed = false
  const kept = [...messages].reverse().map((message) => {
    const { content } = message
    const isScreenshot =
      message.role === 'tool' &&
      message.toolCallId !== undefined &&
      callIds.has(message.toolCallId) &&
      Array.isArray(content) &&
      content.some((part) => part.type === 'image')
    if (!isScreenshot) return message
    seen += 1
    if (seen <= keep) return message
    changed = true
    const parts = content.map((part) =>
      part.type === 'image' ? PLACEHOLDER : part,
    )
    return { ...message, content: parts }
  })
  return changed ? kept.reverse() : messages
}

/** A stored screenshot: its media id and its PNG bytes. */
type StoredFrame = { id: string; bytes: Uint8Array }

/** A cached screenshot with its capture-order token. */
type CachedFrame = StoredFrame & { seq: number }

/** The most threads whose newest screenshot the resolver cache keeps. */
const MAX_FRAME_THREADS = 50

/**
 * The messages with the stored `frame` given as a `data:` URL, so the action
 * resolver can read its bytes. The other `harness-media:` parts stay.
 */
function withFrame(
  messages: ReadonlyArray<ModelMessage>,
  frame: StoredFrame | undefined,
) {
  if (!frame) return messages
  return messages.map((message) => {
    if (message.role !== 'tool' || !Array.isArray(message.content)) {
      return message
    }
    const index = message.content.findIndex(
      (part) => mediaIdOf(part) === frame.id,
    )
    const part = message.content[index]
    if (part?.type !== 'image') return message
    const mimeType = part.source.mimeType ?? 'image/png'
    const content = message.content.slice()
    content[index] = {
      ...part,
      source: {
        type: 'url',
        value: `data:${mimeType};base64,${arrayBufferToBase64(new Uint8Array(frame.bytes).buffer)}`,
        mimeType,
      },
    }
    return { ...message, content }
  })
}

/** The result of a tool, with each inline image stored in the media store. */
async function storeImages(
  result: unknown,
  putMedia: PluginSessionApi['putMedia'],
  onStored?: (frame: StoredFrame) => void,
) {
  if (!Array.isArray(result)) return result
  const parts: Array<ContentPart> = result
  return Promise.all(
    parts.map(async (part) => {
      if (part.type !== 'image' || part.source.type !== 'data') return part
      const bytes = base64ToUint8Array(part.source.value)
      const record = await putMedia({
        body: bytes,
        mimeType: part.source.mimeType,
        name: 'screenshot.png',
      })
      onStored?.({ id: record.id, bytes })
      return mediaPart(record)
    }),
  )
}

/**
 * Computer use in a harness. It adds the `computer` tool, and `navigate`
 * when the driver can navigate. Each thread of a session gets its own
 * machine from a driver factory.
 *
 * - Each screenshot goes to the media store of the session. The transcript
 *   and the log keep a small `harness-media:` reference.
 * - The model gets only the newest `keepScreenshots` screenshots.
 * - A call with provider safety checks asks the user through `permissions()`,
 *   each time. Without `permissions()`, such a call is refused. The
 *   `bypass` mode runs it with no question.
 * - The `plan` mode of `permissions()` refuses the `computer` tool.
 *
 * The machines live on the host, and close when the host closes. A thread
 * that stays idle for `idleTimeout` loses its machine.
 *
 * @example
 * ```ts
 * defineHarness({
 *   name: 'browser-agent',
 *   adapter: openaiText('gpt-6.1-sol'),
 *   plugins: [
 *     permissions(),
 *     computerUse({ driver: playwrightComputer({ startUrl: 'https://tanstack.com' }) }),
 *   ],
 * })
 * ```
 */
export function computerUse({
  keepScreenshots = 3,
  ...options
}:
  | ComputerUsePluginOptions
  | (PlannedComputerUseOptions & { keepScreenshots?: never })) {
  return definePlugin({
    name: 'tanstack/computer-use',
    // One browser or one sandbox pool for the host, shared by its sessions.
    lifetime: 'host',
    optionalRequires: [PermissionDecisionCapability],
    setup: async ({ resources }) => {
      const computer = await resources.acquire(
        () => openComputer(options),
        (opened) => opened.close(),
      )
      const names = new Set(computer.tools.map((tool) => tool.name))
      // ponytail: the plugin cannot read the media store, so it keeps the
      // newest screenshot of each thread for the action resolver. Only with a
      // resolver, and for 50 threads at most. A thread that falls out gets
      // `frame: undefined`. Read the store instead if the harness adds that.
      const newestFrames = new Map<string, CachedFrame>()
      let nextCapture = 0
      function keepFrame(threadId: string, frame: CachedFrame) {
        const current = newestFrames.get(threadId)
        if (current !== undefined && current.seq >= frame.seq) return
        newestFrames.delete(threadId)
        newestFrames.set(threadId, frame)
        const oldest = newestFrames.keys().next()
        if (newestFrames.size > MAX_FRAME_THREADS && !oldest.done) {
          newestFrames.delete(oldest.value)
        }
      }
      const middleware = {
        name: 'tanstack/computer-use',
        onConfig: async (ctx, config) => {
          // It resets the failed-turn rule of the thread before each model call.
          const base = await computer.middleware.onConfig?.(ctx, config)
          if (ctx.phase !== 'beforeModel') return base
          const messages = config.providerMessages ?? config.messages
          const kept = keepNewestScreenshots(messages, names, keepScreenshots)
          return kept === messages ? base : { ...base, providerMessages: kept }
        },
        onBeforeModelCall: (ctx, request) =>
          computer.middleware.onBeforeModelCall?.(ctx, {
            ...request,
            messages: withFrame(
              request.messages,
              newestFrames.get(ctx.threadId),
            ),
          }),
        onBeforeToolCall: (ctx, hookCtx) =>
          computer.middleware.onBeforeToolCall?.(ctx, hookCtx),
        // A middleware can replace the arguments without changing the call ID.
        // Only the original task can use this call's approval.
        onGuardToolCall(ctx, info) {
          const { toolName, toolCall, args } = info
          if (!options.planner)
            return computer.middleware.onGuardToolCall?.(ctx, info)
          if (toolName !== 'computer_plan') return
          if (matchesPlanTask(toolCall, args)) return
          return {
            type: 'skip',
            result: {
              error:
                'The computer task changed. Request the new task in a separate call for approval.',
            },
          }
        },
      } satisfies AnyChatMiddleware
      return {
        middleware: [middleware],
        agentMiddleware: [middleware],
        contribute: [
          // `execute`, so the plan mode refuses the clicks and the key presses.
          PermissionRules.item({
            tool: options.planner ? 'computer_plan' : 'computer',
            decision: options.planner ? 'ask' : 'allow',
            kind: 'execute',
          }),
          ...('execution' in options && options.execution
            ? [
                PermissionRules.item({
                  tool: 'computer_plan',
                  decision: 'ask',
                  kind: 'execute',
                }),
              ]
            : []),
          // These tools press, type and choose too. Without a rule, the
          // plan mode lets them run.
          ...['accessibility', 'select_menu']
            .filter((tool) => names.has(tool))
            .map((tool) =>
              PermissionRules.item({
                tool,
                decision: 'allow',
                kind: 'execute',
              }),
            ),
          PermissionRules.item({ tool: SAFETY_CHECK, decision: 'ask' }),
          PermissionRules.item({ tool: PLAN_APPROVAL, decision: 'ask' }),
          PermissionResources.item({
            computer_plan: { actions: () => [PLAN_APPROVAL] },
            computer: {
              actions: (input) =>
                hasSafetyChecks(input) ? [SAFETY_CHECK] : [],
            },
          }),
        ],
        session: (ctx) => {
          // `permissions()` asked the user before the call ran, so the tool
          // runs it. Without `permissions()`, the tool refuses it.
          const isAsked =
            ctx.getOptional(PermissionDecisionCapability) !== undefined
          const tools = computer.tools.map((tool: AnyTool): AnyTool => {
            const { execute } = tool
            if (execute === undefined) return tool
            const run = async (input: unknown, context: unknown) => {
              if (!isAsked && tool.name === 'computer_plan') {
                throw new Error(
                  'Refused: computer_plan requires permissions() in the harness.',
                )
              }
              if (
                !isAsked &&
                tool.name === 'computer' &&
                hasSafetyChecks(input)
              ) {
                throw new Error(
                  'Refused: this computer action has safety checks, and nobody can approve them. Add permissions() to the plugins of the harness.',
                )
              }
              const checked =
                isAsked && tool.name === 'computer' && isRecord(input)
                  ? { ...input, pending_safety_checks: [] }
                  : input
              const result: unknown = await execute(checked, context)
              const threadId =
                isRecord(context) && typeof context.threadId === 'string'
                  ? context.threadId
                  : undefined
              const seq = ++nextCapture
              const isZoomCrop =
                tool.name === 'computer' &&
                isRecord(checked) &&
                checked.action === 'zoom'
              const onStored =
                options.actionResolver && threadId !== undefined && !isZoomCrop
                  ? (frame: StoredFrame) =>
                      keepFrame(threadId, { ...frame, seq })
                  : undefined
              return storeImages(result, ctx.session.putMedia, onStored)
            }
            return { ...tool, execute: run }
          })
          return { tools }
        },
      }
    },
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
