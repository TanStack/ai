import { basicCatalog, resolveCatalogs } from './catalog'
import type {
  A2uiAdapterOptions,
  A2uiCatalog,
  A2uiComponent,
  A2uiIssue,
  A2uiMessage,
  A2uiVersion,
} from './types'

const V1_KINDS = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
  'callRendererFunction',
  'agentFunctionResponse',
] as const

const V09_KINDS = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
] as const

const ENVELOPE_KEYS = new Set([
  'id',
  'component',
  '@catalogId',
  '@accessibility',
  '@metadata',
  '@checks',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function issue(
  code: string,
  message: string,
  path: Array<string | number> = [],
  severity: 'error' | 'warning' = 'error',
): A2uiIssue {
  return { code, message, path, severity }
}

const UNSAFE_PATH_TOKENS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * True when a JSON Pointer has a token that would reach the object prototype
 * (`__proto__`, `constructor`, `prototype`). Such paths are never applied.
 */
export function isUnsafeA2uiDataPath(path: string | undefined): boolean {
  return (path ?? '')
    .split('/')
    .some((t) =>
      UNSAFE_PATH_TOKENS.has(t.replaceAll('~1', '/').replaceAll('~0', '~')),
    )
}

export function normalizeA2uiInput(input: unknown): Array<unknown> | undefined {
  let raw = input
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (Array.isArray(raw)) return raw
  if (!isRecord(raw)) return undefined
  if (Array.isArray(raw.messages)) return raw.messages
  if (Array.isArray(raw.operations)) return raw.operations
  if (Array.isArray(raw.a2ui_operations)) return raw.a2ui_operations
  if (V1_KINDS.some((k) => k in raw) || V09_KINDS.some((k) => k in raw)) {
    return [raw]
  }
  return undefined
}

export function childIdsOfComponent(comp: A2uiComponent): Array<string> {
  const ids: Array<string> = []
  if (typeof comp.child === 'string') ids.push(comp.child)
  if (Array.isArray(comp.children)) {
    for (const id of comp.children) {
      if (typeof id === 'string') ids.push(id)
    }
  }
  for (const tab of comp.tabs ?? comp.tabItems ?? []) {
    if (isRecord(tab) && typeof tab.child === 'string') ids.push(tab.child)
  }
  if (comp.component === 'Modal') {
    for (const key of [
      'trigger',
      'content',
      'entryPointChildId',
      'contentChildId',
    ]) {
      if (typeof comp[key] === 'string') ids.push(comp[key] as string)
    }
  }
  return ids
}

function findCatalogComponent(
  catalogs: ReadonlyArray<A2uiCatalog>,
  componentName: string,
  catalogId?: string,
): { catalog?: A2uiCatalog; def?: Record<string, unknown> } {
  if (catalogId !== undefined) {
    const exact = catalogs.find((c) => c.catalogId === catalogId)
    if (exact) {
      const def = exact.components?.[componentName]
      return { catalog: exact, def }
    }
    return {}
  }
  for (const catalog of catalogs) {
    const def = catalog.components?.[componentName]
    if (def) return { catalog, def }
  }
  return { catalog: catalogs[0] }
}

function validateComponent(
  comp: unknown,
  path: Array<string | number>,
  surfaceCatalogId: string | undefined,
  catalogs: ReadonlyArray<A2uiCatalog>,
  strictCatalog: boolean,
  issues: Array<A2uiIssue>,
): void {
  if (!isRecord(comp)) {
    issues.push(issue('TYPE_MISMATCH', 'A component must be an object.', path))
    return
  }
  if (typeof comp.id !== 'string' || comp.id.length === 0) {
    issues.push(
      issue('MISSING_REQUIRED', 'Component "id" must be a non-empty string.', [
        ...path,
        'id',
      ]),
    )
  }
  if (typeof comp.component !== 'string' || comp.component.length === 0) {
    issues.push(
      issue(
        'MISSING_REQUIRED',
        'Component "component" must be a non-empty string.',
        [...path, 'component'],
      ),
    )
    return
  }
  if (comp.component === 'Surface') {
    issues.push(
      issue(
        'VALIDATION_FAILED',
        '"Surface" is reserved for the surface container.',
        [...path, 'component'],
      ),
    )
    return
  }

  const catalogId =
    typeof comp['@catalogId'] === 'string'
      ? comp['@catalogId']
      : surfaceCatalogId
  const { catalog, def } = findCatalogComponent(
    catalogs,
    comp.component,
    catalogId,
  )

  if (!def) {
    if (strictCatalog) {
      issues.push(
        issue(
          'UNKNOWN_COMPONENT',
          `Component "${comp.component}" is not in catalog "${catalog?.catalogId ?? catalogId ?? 'unknown'}".`,
          [...path, 'component'],
          'error',
        ),
      )
    } else if (catalog) {
      issues.push(
        issue(
          'UNKNOWN_COMPONENT',
          `Component "${comp.component}" is not in catalog "${catalog.catalogId}".`,
          [...path, 'component'],
          'warning',
        ),
      )
    }
  } else {
    const props = isRecord(def.properties) ? def.properties : {}
    const required = Array.isArray(def.required) ? def.required : []
    for (const reqKey of required) {
      if (typeof reqKey === 'string' && !(reqKey in comp)) {
        issues.push(
          issue(
            'MISSING_REQUIRED',
            `Component "${comp.component}" requires "${reqKey}".`,
            [...path, reqKey],
          ),
        )
      }
    }

    for (const [key, value] of Object.entries(comp)) {
      if (ENVELOPE_KEYS.has(key) || value === undefined) continue
      const propSchema = props[key]
      if (!isRecord(propSchema)) continue
      if (
        Array.isArray(propSchema.enum) &&
        typeof value === 'string' &&
        !propSchema.enum.includes(value)
      ) {
        issues.push(
          issue(
            'VALIDATION_FAILED',
            `Invalid "${key}" on ${comp.component}: expected one of ${propSchema.enum.join(', ')}.`,
            [...path, key],
          ),
        )
      }
    }

    if (comp['@checks'] !== undefined && def.checkable !== true) {
      issues.push(
        issue(
          'VALIDATION_FAILED',
          `Component "${comp.component}" does not support @checks.`,
          [...path, '@checks'],
        ),
      )
    }
  }

  if (comp['@checks'] !== undefined && !Array.isArray(comp['@checks'])) {
    issues.push(
      issue('TYPE_MISMATCH', '@checks must be an array.', [...path, '@checks']),
    )
  }

  if (
    comp['@accessibility'] !== undefined &&
    !isRecord(comp['@accessibility'])
  ) {
    issues.push(
      issue('TYPE_MISMATCH', '@accessibility must be an object.', [
        ...path,
        '@accessibility',
      ]),
    )
  }
}

function validateCycles(
  surfaceId: string,
  components: ReadonlyArray<A2uiComponent>,
  issues: Array<A2uiIssue>,
): void {
  const byId = new Map<string, A2uiComponent>()
  for (const c of components) {
    if (typeof c.id === 'string') byId.set(c.id, c)
  }
  const mark = new Map<string, 1 | 2>()
  const visit = (id: string, trail: Array<string>) => {
    const state = mark.get(id)
    if (state === 2) return
    if (state === 1) {
      issues.push(
        issue(
          'INTEGRITY_ERROR',
          `Surface "${surfaceId}" has a cycle: ${[...trail, id].join(' -> ')}.`,
          [surfaceId, id],
        ),
      )
      return
    }
    const comp = byId.get(id)
    if (!comp) return
    mark.set(id, 1)
    for (const childId of childIdsOfComponent(comp)) {
      visit(childId, [...trail, id])
    }
    mark.set(id, 2)
  }
  for (const id of byId.keys()) visit(id, [])
}

export interface ValidateA2uiResult {
  readonly messages: Array<A2uiMessage>
  readonly issues: Array<A2uiIssue>
  readonly warnings: Array<A2uiIssue>
}

export function validateA2uiMessages(
  input: unknown,
  options?: A2uiAdapterOptions,
): ValidateA2uiResult {
  const list = normalizeA2uiInput(input)
  if (!list || list.length === 0) {
    return {
      messages: [],
      issues: [
        issue('TYPE_MISMATCH', 'Expected a non-empty list of A2UI messages.'),
      ],
      warnings: [],
    }
  }

  const expectedVersion: A2uiVersion | undefined = options?.version
  const catalogs = resolveCatalogs(options)
  const strictCatalog = options?.strictCatalog ?? false
  const allIssues: Array<A2uiIssue> = []
  const surfaceCatalogs = new Map<string, string | undefined>()
  const surfaceComponents = new Map<string, Map<string, A2uiComponent>>()

  list.forEach((raw, index) => {
    const path = [index]
    if (!isRecord(raw)) {
      allIssues.push(
        issue('TYPE_MISMATCH', 'Each A2UI message must be an object.', path),
      )
      return
    }

    const version = raw.version
    if (version !== '1.0' && version !== 'v0.9') {
      allIssues.push(
        issue(
          'VALIDATION_FAILED',
          `Unsupported or missing A2UI version "${String(version)}" (expected "1.0" or "v0.9").`,
          [index, 'version'],
        ),
      )
      return
    }
    if (expectedVersion && version !== expectedVersion) {
      allIssues.push(
        issue(
          'VALIDATION_FAILED',
          `Expected A2UI version "${expectedVersion}", got "${version}".`,
          [index, 'version'],
        ),
      )
      return
    }

    const allowedKinds = version === 'v0.9' ? V09_KINDS : V1_KINDS
    const presentKinds = allowedKinds.filter((k) => k in raw)
    if (presentKinds.length !== 1) {
      allIssues.push(
        issue(
          'VALIDATION_FAILED',
          `Message must have exactly one of: ${allowedKinds.join(', ')}.`,
          path,
        ),
      )
      return
    }

    const kind = presentKinds[0]
    if (!kind) return
    const body = raw[kind]
    const at = [index, kind]
    if (!isRecord(body)) {
      allIssues.push(issue('TYPE_MISMATCH', `"${kind}" must be an object.`, at))
      return
    }

    switch (kind) {
      case 'createSurface': {
        if (typeof body.surfaceId !== 'string' || body.surfaceId.length === 0) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"surfaceId" is required.', [
              ...at,
              'surfaceId',
            ]),
          )
          return
        }
        const surfaceId = body.surfaceId
        const catalogId =
          typeof body.catalogId === 'string'
            ? body.catalogId
            : version === '1.0'
              ? (catalogs[0]?.catalogId ?? basicCatalog.catalogId)
              : undefined
        surfaceCatalogs.set(surfaceId, catalogId)
        if (body.dataModel !== undefined && !isRecord(body.dataModel)) {
          allIssues.push(
            issue('TYPE_MISMATCH', '"dataModel" must be an object.', [
              ...at,
              'dataModel',
            ]),
          )
        }
        if (body.components !== undefined) {
          if (!Array.isArray(body.components) || body.components.length === 0) {
            allIssues.push(
              issue(
                'VALIDATION_FAILED',
                '"components" must be a non-empty array.',
                [...at, 'components'],
              ),
            )
          } else {
            const compMap = new Map<string, A2uiComponent>()
            body.components.forEach((c, ci) => {
              validateComponent(
                c,
                [...at, 'components', ci],
                catalogId,
                catalogs,
                strictCatalog,
                allIssues,
              )
              if (isRecord(c) && typeof c.id === 'string') {
                compMap.set(c.id, c as A2uiComponent)
              }
            })
            surfaceComponents.set(surfaceId, compMap)
          }
        }
        break
      }
      case 'updateComponents': {
        if (typeof body.surfaceId !== 'string' || body.surfaceId.length === 0) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"surfaceId" is required.', [
              ...at,
              'surfaceId',
            ]),
          )
          return
        }
        if (!Array.isArray(body.components) || body.components.length === 0) {
          allIssues.push(
            issue(
              'VALIDATION_FAILED',
              '"components" must be a non-empty array.',
              [...at, 'components'],
            ),
          )
          return
        }
        const catalogId = surfaceCatalogs.get(body.surfaceId)
        const compMap =
          surfaceComponents.get(body.surfaceId) ??
          new Map<string, A2uiComponent>()
        body.components.forEach((c, ci) => {
          validateComponent(
            c,
            [...at, 'components', ci],
            catalogId,
            catalogs,
            strictCatalog,
            allIssues,
          )
          if (isRecord(c) && typeof c.id === 'string') {
            compMap.set(c.id, c as A2uiComponent)
          }
        })
        surfaceComponents.set(body.surfaceId, compMap)
        break
      }
      case 'updateDataModel': {
        if (typeof body.surfaceId !== 'string' || body.surfaceId.length === 0) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"surfaceId" is required.', [
              ...at,
              'surfaceId',
            ]),
          )
        }
        if (
          body.path !== undefined &&
          (typeof body.path !== 'string' ||
            (body.path !== '' && !body.path.startsWith('/')))
        ) {
          allIssues.push(
            issue('VALIDATION_FAILED', '"path" must be a JSON Pointer.', [
              ...at,
              'path',
            ]),
          )
        } else if (
          typeof body.path === 'string' &&
          isUnsafeA2uiDataPath(body.path)
        ) {
          allIssues.push(
            issue(
              'VALIDATION_FAILED',
              '"path" must not contain "__proto__", "constructor", or "prototype".',
              [...at, 'path'],
            ),
          )
        }
        if (!('value' in body)) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"value" is required.', [...at, 'value']),
          )
        }
        break
      }
      case 'deleteSurface': {
        if (typeof body.surfaceId !== 'string' || body.surfaceId.length === 0) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"surfaceId" is required.', [
              ...at,
              'surfaceId',
            ]),
          )
        } else {
          surfaceCatalogs.delete(body.surfaceId)
          surfaceComponents.delete(body.surfaceId)
        }
        break
      }
      case 'callRendererFunction': {
        if (
          typeof body.functionCallId !== 'string' ||
          body.functionCallId.length === 0
        ) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"functionCallId" is required.', [
              ...at,
              'functionCallId',
            ]),
          )
        }
        if (
          !isRecord(body.callFunction) ||
          typeof body.callFunction['@call'] !== 'string'
        ) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"callFunction.@call" is required.', [
              ...at,
              'callFunction',
            ]),
          )
        }
        break
      }
      case 'agentFunctionResponse': {
        if (
          typeof body.functionCallId !== 'string' ||
          body.functionCallId.length === 0
        ) {
          allIssues.push(
            issue('MISSING_REQUIRED', '"functionCallId" is required.', [
              ...at,
              'functionCallId',
            ]),
          )
        }
        if ('value' in body === 'error' in body) {
          allIssues.push(
            issue(
              'VALIDATION_FAILED',
              'agentFunctionResponse requires exactly one of "value" or "error".',
              at,
            ),
          )
        }
        break
      }
    }
  })

  for (const [surfaceId, compMap] of surfaceComponents) {
    validateCycles(surfaceId, [...compMap.values()], allIssues)
  }

  const errors = allIssues.filter((i) => i.severity !== 'warning')
  const warnings = allIssues.filter((i) => i.severity === 'warning')
  if (errors.length > 0) {
    return { messages: [], issues: errors, warnings }
  }
  return {
    messages: list as Array<A2uiMessage>,
    issues: [],
    warnings,
  }
}
