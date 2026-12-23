import { defineActivityType } from '@tanstack/ai'
import { isUnsafeA2uiDataPath, normalizeA2uiInput } from './validate'
import type { GenUIMessageLike } from '@tanstack/ai'
import type {
  A2uiActionMessage,
  A2uiActivityContent,
  A2uiAgentFunctionResponseMessage,
  A2uiCallRendererFunctionMessage,
  A2uiComponent,
  A2uiIssue,
  A2uiMessage,
  A2uiSurface,
  A2uiVersion,
} from './types'

export const A2UI_ACTIVITY_TYPE = 'a2ui-surface'

export const a2uiSurfaceActivity = defineActivityType({
  activityType: A2UI_ACTIVITY_TYPE,
  contentSchema: {
    '~standard': {
      version: 1,
      vendor: 'tanstack-ai-a2ui',
      validate(value: unknown) {
        if (
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value)
        ) {
          return { value: value as A2uiActivityContent }
        }
        return {
          issues: [{ message: 'A2UI activity content must be an object.' }],
        }
      },
    },
  },
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneJson<T>(value: T): T {
  return structuredClone(value)
}

function pointerTokens(pointer: string | undefined): Array<string> | undefined {
  if (pointer === undefined || pointer === '' || pointer === '/') return []
  if (!pointer.startsWith('/') || isUnsafeA2uiDataPath(pointer))
    return undefined
  return pointer
    .slice(1)
    .split('/')
    .map((t) => t.replaceAll('~1', '/').replaceAll('~0', '~'))
}

/**
 * Apply an A2UI `updateDataModel` operation at a JSON Pointer.
 * - `path` omitted / `""` / `"/"`: replaces root (or clears to `{}` when `value === null`).
 * - `value === null`: deletes the key / array element at `path`.
 * - A path that is not a JSON Pointer, or that reaches the object prototype
 *   (`__proto__`, `constructor`, `prototype`), is ignored.
 */
export function applyA2uiDataUpdate(
  model: Record<string, unknown> | undefined,
  path: string | undefined,
  value: unknown,
): Record<string, unknown> {
  const tokens = pointerTokens(path)
  if (!tokens) return model ? cloneJson(model) : {}
  if (tokens.length === 0) {
    if (value === null) return {}
    return isRecord(value) ? cloneJson(value) : {}
  }

  const root: Record<string, unknown> = model ? cloneJson(model) : {}
  let cursor: Record<string, unknown> | Array<unknown> = root
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === undefined) continue
    const last = i === tokens.length - 1
    if (Array.isArray(cursor)) {
      const index = token === '-' ? cursor.length : Number(token)
      if (!Number.isInteger(index) || index < 0) return root
      if (last) {
        if (value === null) cursor.splice(index, 1)
        else cursor[index] = cloneJson(value)
        break
      }
      const existing = cursor[index]
      if (!Array.isArray(existing) && !isRecord(existing)) {
        if (value === null) return root
        cursor[index] = {}
      }
      cursor = cursor[index] as Record<string, unknown> | Array<unknown>
    } else {
      if (last) {
        if (value === null) {
          delete cursor[token]
        } else {
          cursor[token] = cloneJson(value)
        }
        break
      }
      const existing = cursor[token]
      if (!Array.isArray(existing) && !isRecord(existing)) {
        if (value === null) return root
        cursor[token] = {}
      }
      cursor = cursor[token] as Record<string, unknown> | Array<unknown>
    }
  }
  return root
}

interface InternalSurfaceState {
  surfaceId: string
  version: A2uiVersion
  catalogId?: string
  root?: string
  sendDataModel?: boolean
  metadata?: Record<string, unknown>
  components: Map<string, A2uiComponent>
  dataModel?: Record<string, unknown>
  hasData: boolean
  operations: Array<A2uiMessage>
  calls: Array<A2uiCallRendererFunctionMessage>
  responses: Array<A2uiAgentFunctionResponseMessage>
  issues: Array<A2uiIssue>
}

function buildSnapshotDocument(
  state: InternalSurfaceState,
): ReadonlyArray<A2uiMessage> {
  const components = [...state.components.values()].map(cloneJson)
  if (state.version === 'v0.9') {
    const ops: Array<A2uiMessage> = [
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: state.surfaceId,
          ...(state.catalogId !== undefined
            ? { catalogId: state.catalogId }
            : {}),
          ...(state.root !== undefined ? { root: state.root } : {}),
        },
      },
    ]
    if (components.length > 0) {
      ops.push({
        version: 'v0.9',
        updateComponents: {
          surfaceId: state.surfaceId,
          components,
        },
      })
    }
    if (state.hasData && state.dataModel !== undefined) {
      ops.push({
        version: 'v0.9',
        updateDataModel: {
          surfaceId: state.surfaceId,
          path: '/',
          value: cloneJson(state.dataModel),
        },
      })
    }
    return ops
  }

  return [
    {
      version: '1.0',
      createSurface: {
        surfaceId: state.surfaceId,
        ...(state.catalogId !== undefined
          ? { catalogId: state.catalogId }
          : {}),
        ...(state.sendDataModel !== undefined
          ? { sendDataModel: state.sendDataModel }
          : {}),
        ...(state.metadata !== undefined
          ? { metadata: cloneJson(state.metadata) }
          : {}),
        ...(components.length > 0 ? { components } : {}),
        ...(state.hasData && state.dataModel !== undefined
          ? { dataModel: cloneJson(state.dataModel) }
          : {}),
      },
    },
  ]
}

/**
 * Collect all raw A2UI operations from `'a2ui-surface'` activities in a chat transcript.
 */
export function collectA2uiOperations(
  messages: ReadonlyArray<GenUIMessageLike>,
): Array<A2uiMessage> {
  const ops: Array<A2uiMessage> = []
  for (const message of messages) {
    for (const part of message.parts) {
      if (
        !isRecord(part) ||
        part.type !== 'activity' ||
        part.activityType !== A2UI_ACTIVITY_TYPE
      ) {
        continue
      }
      const extracted = normalizeA2uiInput(part.content)
      if (extracted) {
        ops.push(...(extracted as Array<A2uiMessage>))
      }
    }
  }
  return ops
}

/**
 * Replay all `'a2ui-surface'` activity messages in transcript order into live
 * A2UI surface states, preserving full A2UI 1.0 & v0.9 semantics.
 */
export function extractA2uiSurfaces(
  messages: ReadonlyArray<GenUIMessageLike>,
): Array<A2uiSurface> {
  const operations = collectA2uiOperations(messages)
  const surfaces = new Map<string, InternalSurfaceState>()
  const globalResponses: Array<A2uiAgentFunctionResponseMessage> = []

  const getOrCreate = (
    surfaceId: string,
    version: A2uiVersion,
  ): InternalSurfaceState => {
    let state = surfaces.get(surfaceId)
    if (!state) {
      state = {
        surfaceId,
        version,
        components: new Map(),
        hasData: false,
        operations: [],
        calls: [],
        responses: [],
        issues: [],
      }
      surfaces.set(surfaceId, state)
    }
    return state
  }

  for (const op of operations) {
    const version: A2uiVersion = op.version === 'v0.9' ? 'v0.9' : '1.0'
    if ('createSurface' in op) {
      const c = op.createSurface
      const state: InternalSurfaceState = {
        surfaceId: c.surfaceId,
        version,
        ...(c.catalogId !== undefined ? { catalogId: c.catalogId } : {}),
        ...(c.root !== undefined ? { root: c.root } : {}),
        ...(c.sendDataModel !== undefined
          ? { sendDataModel: c.sendDataModel }
          : {}),
        ...(c.metadata !== undefined
          ? { metadata: cloneJson(c.metadata) }
          : {}),
        components: new Map(),
        ...(c.dataModel !== undefined
          ? { dataModel: cloneJson(c.dataModel), hasData: true }
          : { hasData: false }),
        operations: [cloneJson(op)],
        calls: [],
        responses: [],
        issues: [],
      }
      for (const comp of c.components ?? []) {
        state.components.set(comp.id, cloneJson(comp))
      }
      surfaces.set(c.surfaceId, state)
    } else if ('updateComponents' in op) {
      const u = op.updateComponents
      const state = getOrCreate(u.surfaceId, version)
      for (const comp of u.components) {
        state.components.set(comp.id, cloneJson(comp))
      }
      state.operations.push(cloneJson(op))
    } else if ('updateDataModel' in op) {
      const u = op.updateDataModel
      const state = getOrCreate(u.surfaceId, version)
      if (isUnsafeA2uiDataPath(u.path)) {
        state.issues.push({
          code: 'VALIDATION_FAILED',
          message: `Ignored updateDataModel with unsafe path "${u.path}".`,
          path: ['updateDataModel', 'path'],
          severity: 'error',
        })
        continue
      }
      state.dataModel = applyA2uiDataUpdate(state.dataModel, u.path, u.value)
      state.hasData = true
      state.operations.push(cloneJson(op))
    } else if ('deleteSurface' in op) {
      surfaces.delete(op.deleteSurface.surfaceId)
    } else if ('callRendererFunction' in op) {
      const call = op.callRendererFunction
      if (call.surfaceId) {
        const state = getOrCreate(call.surfaceId, '1.0')
        state.calls.push(cloneJson(op))
        state.operations.push(cloneJson(op))
      }
    } else if ('agentFunctionResponse' in op) {
      globalResponses.push(cloneJson(op))
    }
  }

  return [...surfaces.values()].map((state) => ({
    surfaceId: state.surfaceId,
    version: state.version,
    ...(state.catalogId !== undefined ? { catalogId: state.catalogId } : {}),
    ...(state.root !== undefined ? { root: state.root } : {}),
    ...(state.sendDataModel !== undefined
      ? { sendDataModel: state.sendDataModel }
      : {}),
    ...(state.metadata !== undefined ? { metadata: state.metadata } : {}),
    components: [...state.components.values()],
    ...(state.hasData && state.dataModel !== undefined
      ? { dataModel: state.dataModel }
      : {}),
    operations: state.operations,
    document: buildSnapshotDocument(state),
    calls: state.calls,
    responses: [...state.responses, ...globalResponses],
    issues: state.issues,
  }))
}

/**
 * Build a spec-compliant A2UI 1.0 `action` message to send back to an agent.
 */
export function a2uiActionMessage(options: {
  readonly name: string
  readonly surfaceId: string
  readonly sourceComponentId: string
  readonly context?: Record<string, unknown>
  readonly userMessage?: string
  readonly metadata?: Record<string, unknown>
  readonly timestamp?: string
}): A2uiActionMessage {
  return {
    version: '1.0',
    action: {
      name: options.name,
      surfaceId: options.surfaceId,
      sourceComponentId: options.sourceComponentId,
      timestamp: options.timestamp ?? new Date().toISOString(),
      context: options.context ? cloneJson(options.context) : {},
      ...(options.userMessage !== undefined
        ? { userMessage: options.userMessage }
        : {}),
      ...(options.metadata !== undefined
        ? { metadata: cloneJson(options.metadata) }
        : {}),
    },
  }
}
