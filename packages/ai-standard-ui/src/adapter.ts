import {
  ACTIVITY_TYPE,
  ActivityEncoder,
  createStandardUIProducer,
  decodeContent,
  renderToolDefinition,
} from '@standard_ui/ag-ui'
import { createClient } from '@standard_ui/client'
import { defineGenUIAdapter } from '@tanstack/ai'
import type { StandardUIProducer, StandardUIV1 } from '@standard_ui/ag-ui'
import type { SurfaceState } from '@standard_ui/client'
import type {
  ChatMiddlewareContext,
  GenUIAdapter,
  GenUIMessageLike,
  GenUISurface,
  StreamChunk,
} from '@tanstack/ai'

export type { StandardUIV1 } from '@standard_ui/ag-ui'
export type { SurfaceState } from '@standard_ui/client'

export interface StandardUIOptions<
  TAdapter extends StandardUIV1 | undefined = undefined,
> {
  /**
   * Standard UI v1 library adapter (e.g., from `@standard_ui/a2ui`,
   * `@standard_ui/openui`, `@standard_ui/hashbrown`).
   * Required when passed to `genUI()`; omit on the client to receive
   * Standard UI core documents directly.
   */
  readonly adapter?: TAdapter
  /** Default render tool name when not overridden in `genUI({ toolName })`. */
  readonly toolName?: string
}

/** The document type returned by a Standard UI adapter, or the core document. */
export type StandardUIDocument<TAdapter> = TAdapter extends StandardUIV1
  ? StandardUIV1.InferDocument<TAdapter>
  : Record<string, unknown>

/**
 * One Standard UI surface reconstructed from the chat transcript.
 * `document` is in the client adapter's language (or the core document when no
 * client adapter is provided). It is undefined until ready or when `fromCore`
 * reports issues. `extra.surface` is the raw Standard UI state.
 */
export type StandardUISurface<TDocument = Record<string, unknown>> =
  GenUISurface<TDocument, { readonly surface: SurfaceState }>

interface RenderResult {
  status: 'rendered' | 'failed' | 'cancelled'
  applied: number
  issues: ReadonlyArray<unknown>
}

interface ActivityLikePart {
  type: 'activity'
  activityType: string
  content: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStandardUiActivity(part: unknown): part is ActivityLikePart {
  return (
    isRecord(part) &&
    part.type === 'activity' &&
    part.activityType === ACTIVITY_TYPE
  )
}

/**
 * Strip Unicode property escapes (`\\p{...}`) rejected by OpenAI from tool schemas.
 * When removing `patternProperties` leaves an object closed with
 * `additionalProperties: false`, also relax `additionalProperties` so valid keys
 * (such as `Extensions`) are not rejected before `lib.validate` checks them.
 */
function portableSchema<T>(schema: T): T {
  const unicode = (re: string) => re.includes('\\p{')
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk)
    if (!isRecord(node)) return node
    const out: Record<string, unknown> = {}
    let droppedPatternProps = false
    for (const [key, value] of Object.entries(node)) {
      if (key === 'pattern' && typeof value === 'string' && unicode(value)) {
        continue
      }
      if (key === 'patternProperties' && isRecord(value)) {
        const kept = Object.entries(value)
          .filter(([re]) => !unicode(re))
          .map(([re, sub]) => [re, walk(sub)])
        if (kept.length > 0) {
          out[key] = Object.fromEntries(kept)
        } else {
          droppedPatternProps = true
        }
        continue
      }
      out[key] = walk(value)
    }
    if (droppedPatternProps && out.additionalProperties === false) {
      delete out.additionalProperties
    }
    return out
  }
  return walk(JSON.parse(JSON.stringify(schema))) as T
}

function convertSurface<TAdapter extends StandardUIV1 | undefined>(
  id: string,
  surface: SurfaceState,
  document: Record<string, unknown> | undefined,
  adapter: TAdapter | undefined,
): StandardUISurface<StandardUIDocument<TAdapter>> {
  type Doc = StandardUIDocument<TAdapter>
  // The annotation keeps `status` a literal union instead of `string`.
  const envelope = (
    converted: Doc | undefined,
    convertIssues: ReadonlyArray<StandardUIV1.Issue> = [],
  ): StandardUISurface<Doc> => ({
    id,
    // A ready surface with no converted document breaks the GenUISurface
    // rule (ready => document), so report it as an error.
    status:
      surface.status === 'closed'
        ? 'cancelled'
        : surface.status === 'ready' && converted === undefined
          ? 'error'
          : surface.status,
    document: converted,
    issues: [
      ...convertIssues.map(({ code, message }) => ({ code, message })),
      ...surface.issues.map(({ code, message, severity }) => ({
        code,
        message,
        severity,
      })),
    ],
    extra: { surface },
  })
  if (!document) return envelope(undefined)
  if (!adapter) return envelope(document as Doc)
  const fromCore = adapter['~standard-ui'].fromCore
  if (!fromCore) {
    return envelope(undefined, [
      {
        message: `${adapter['~standard-ui'].vendor} cannot convert from core.`,
      },
    ])
  }
  const converted = fromCore(document)
  if (converted.issues) return envelope(undefined, converted.issues)
  return envelope(converted.value as Doc)
}

function extractStandardUiSurfaces<TAdapter extends StandardUIV1 | undefined>(
  messages: ReadonlyArray<GenUIMessageLike>,
  adapter: TAdapter | undefined,
): Array<StandardUISurface<StandardUIDocument<TAdapter>>> {
  const client = createClient({ binding: { send: async () => {} } })
  for (const message of messages) {
    for (const part of message.parts) {
      if (!isStandardUiActivity(part)) continue
      const decoded = decodeContent(part.content)
      for (const m of decoded.messages) {
        client.receive(
          m,
          decoded.version ? { outerVersion: decoded.version } : {},
        )
      }
    }
  }

  return [...client.getSurfaces().values()].map((surface) => {
    const document = surface.document
    if (!isRecord(document)) {
      return convertSurface(surface.surfaceId, surface, undefined, adapter)
    }
    // A streamed surface keeps its data in `surface.data` (from
    // `surface.create` and `surface.data`). A whole-document surface keeps it
    // in `document.data`.
    const data =
      Object.keys(surface.data).length > 0 || document.data === undefined
        ? surface.data
        : document.data
    return convertSurface(
      surface.surfaceId,
      surface,
      { ...document, data },
      adapter,
    )
  })
}

/**
 * Create a first-class Standard UI adapter for TanStack AI `genUI()` and `useGenUi()`.
 * Carries UI over AG-UI as Standard UI core events (`activityType: 'standard-ui'`).
 */
export function standardUI<
  TAdapter extends StandardUIV1 | undefined = undefined,
>(
  options: StandardUIOptions<TAdapter> = {},
): GenUIAdapter<
  StandardUIDocument<TAdapter>,
  { readonly surface: SurfaceState }
> {
  const inner = options.adapter
  const lib = inner?.['~standard-ui']
  const key = lib
    ? `standard-ui:${lib.vendor}|${lib.language}`
    : 'standard-ui:core'

  const server = inner
    ? (() => {
        const definition = renderToolDefinition({
          adapter: inner,
          ...(options.toolName ? { name: options.toolName } : {}),
        })
        return {
          tool: {
            name: definition.name,
            description: definition.description,
            inputSchema: portableSchema(definition.parameters),
          },
          instructions: () => inner['~standard-ui'].instructions?.() ?? '',
          createSession({
            toolName,
            ctx,
          }: {
            toolName: string
            ctx: ChatMiddlewareContext<unknown>
          }) {
            // The thread's earlier Standard UI activities, so a call can edit
            // a surface from an earlier turn. The client sends them because
            // this adapter lists them in `sendActivityTypes`.
            const encoder = new ActivityEncoder({
              activities: (ctx.activities ?? [])
                .filter((record) => record.activityType === ACTIVITY_TYPE)
                .map(({ id, activityType, content }) => ({
                  id,
                  role: 'activity' as const,
                  activityType,
                  content,
                })),
            })
            const producer: StandardUIProducer = createStandardUIProducer({
              encoder,
              renderTool: { adapter: inner, name: toolName },
            })
            const results = new Map<string, RenderResult>()
            return {
              async onChunk(chunk: StreamChunk) {
                const out: Array<StreamChunk> = []
                const agUiEvent = chunk as Parameters<
                  StandardUIProducer['transform']
                >[0]
                for (const event of await producer.transform(agUiEvent)) {
                  if (
                    event.type === 'TOOL_CALL_RESULT' &&
                    event !== chunk &&
                    'toolCallId' in event &&
                    'content' in event
                  ) {
                    results.set(
                      String(event.toolCallId),
                      JSON.parse(String(event.content)) as RenderResult,
                    )
                    continue
                  }
                  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- producer emits AG-UI events compatible with StreamChunk
                  out.push(event as unknown as StreamChunk)
                }
                return out
              },
              execute(_args: unknown, context?: { toolCallId?: string }) {
                const id = context?.toolCallId ?? ''
                const result = results.get(id) ?? {
                  status: 'rendered' as const,
                  applied: 0,
                  issues: [],
                }
                results.delete(id)
                return result
              },
              dispose() {
                results.clear()
              },
            }
          },
        }
      })()
    : undefined

  return defineGenUIAdapter({
    name: 'standard-ui',
    key,
    ...(server ? { server } : {}),
    client: {
      sendActivityTypes: [ACTIVITY_TYPE],
      extractSurfaces(messages) {
        return extractStandardUiSurfaces(messages, inner)
      },
    },
  })
}
