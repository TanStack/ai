import {
  ACTIVITY_TYPE,
  createStandardUIProducer,
  decodeContent,
  renderToolDefinition,
} from '@standard_ui/ag-ui'
import { createClient } from '@standard_ui/client'
import { defineGenUIAdapter } from '@tanstack/ai'
import type { StandardUIProducer, StandardUIV1 } from '@standard_ui/ag-ui'
import type { SurfaceState } from '@standard_ui/client'
import type { GenUIAdapter, GenUIMessageLike, StreamChunk } from '@tanstack/ai'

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

/** One Standard UI surface reconstructed from the chat transcript. */
export interface StandardUISurface<TDocument = Record<string, unknown>> {
  /** Standard UI state: status, core document, data model, and issues. */
  readonly surface: SurfaceState
  /**
   * The surface converted into the client adapter's language (or the core
   * document when no client adapter is provided). Undefined until ready or when
   * `fromCore` reports issues.
   */
  readonly document?: TDocument
  /** Issues reported by `fromCore` during conversion. */
  readonly issues?: ReadonlyArray<StandardUIV1.Issue>
}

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

const A2UI_META_KEY = 'dev.standard-ui/a2ui'

function a2uiSurfaceId(document: unknown, fallback: string): string {
  if (!isRecord(document) || !isRecord(document.meta)) return fallback
  const hint = document.meta[A2UI_META_KEY]
  if (!isRecord(hint) || typeof hint.surfaceId !== 'string') return fallback
  return hint.surfaceId
}

function deepMergeRecords(
  left: unknown,
  right: unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = isRecord(left) ? { ...left } : {}
  if (!isRecord(right)) return out
  for (const [key, value] of Object.entries(right)) {
    if (isRecord(value) && isRecord(out[key])) {
      out[key] = deepMergeRecords(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function mergeData(left: unknown, right: unknown): Record<string, unknown> {
  if (!isRecord(right)) {
    return isRecord(left) ? { ...left } : {}
  }
  if (Object.keys(right).length === 0) {
    return {}
  }
  const out: Record<string, unknown> = isRecord(left) ? { ...left } : {}
  for (const [key, value] of Object.entries(right)) {
    if (value === null) {
      delete out[key]
    } else if (isRecord(value) && isRecord(out[key])) {
      out[key] =
        Object.keys(value).length === 0 ? {} : mergeData(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function mergeRecords(left: unknown, right: unknown): Record<string, unknown> {
  return {
    ...(isRecord(left) ? left : {}),
    ...(isRecord(right) ? right : {}),
  }
}

function mergeCoreDocuments(
  docs: Array<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  for (const doc of docs) {
    const components = mergeRecords(merged.components, doc.components)
    const data = mergeData(merged.data, doc.data)
    const meta = deepMergeRecords(merged.meta, doc.meta)
    Object.assign(merged, doc)
    merged.components = components
    merged.data = data
    if (Object.keys(meta).length > 0) {
      merged.meta = meta
    }
  }
  return merged
}

function convertSurface<TAdapter extends StandardUIV1 | undefined>(
  surface: SurfaceState,
  document: Record<string, unknown> | undefined,
  adapter: TAdapter | undefined,
): StandardUISurface<StandardUIDocument<TAdapter>> {
  type Doc = StandardUIDocument<TAdapter>
  if (!document) return { surface }
  if (!adapter) return { surface, document: document as Doc }
  const fromCore = adapter['~standard-ui'].fromCore
  if (!fromCore) {
    return {
      surface,
      issues: [
        {
          message: `${adapter['~standard-ui'].vendor} cannot convert from core.`,
        },
      ],
    }
  }
  const converted = fromCore(document)
  if (converted.issues) return { surface, issues: converted.issues }
  return { surface, document: converted.value as Doc }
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

  const groups = new Map<
    string,
    { surface: SurfaceState; documents: Array<Record<string, unknown>> }
  >()
  for (const surface of client.getSurfaces().values()) {
    const document = surface.document
    const id = a2uiSurfaceId(document, surface.surfaceId)
    const group = groups.get(id)
    if (group) {
      group.surface = surface
      if (isRecord(document)) group.documents.push(document)
    } else {
      groups.set(id, {
        surface,
        documents: isRecord(document) ? [document] : [],
      })
    }
  }

  return [...groups.values()].map(({ surface, documents }) => {
    if (documents.length === 0) {
      return convertSurface(surface, undefined, adapter)
    }
    const document = mergeCoreDocuments(documents)
    return convertSurface(
      surface,
      {
        ...document,
        ...(isRecord(surface.data) && Object.keys(surface.data).length > 0
          ? { data: surface.data }
          : {}),
      },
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
): GenUIAdapter<StandardUISurface<StandardUIDocument<TAdapter>>> {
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
          createSession({ toolName }: { toolName: string }) {
            const producer: StandardUIProducer = createStandardUIProducer({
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
      extractSurfaces(messages) {
        return extractStandardUiSurfaces(messages, inner)
      },
    },
  })
}
