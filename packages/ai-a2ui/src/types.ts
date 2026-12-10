export type A2uiVersion = '1.0' | 'v0.9'

export type A2uiBinding =
  | { readonly '@path': string }
  | { readonly path: string }

export interface A2uiFunctionCall {
  readonly '@call': string
  readonly args?: Record<string, unknown>
  readonly catalogId?: string
}

export interface A2uiCheckRule {
  readonly condition: A2uiBinding | A2uiFunctionCall
  readonly message?: string
}

export interface A2uiAccessibility {
  readonly label?: unknown
  readonly description?: unknown
  readonly live?: 'off' | 'polite' | 'assertive'
  readonly hidden?: unknown
}

export type A2uiAction =
  | {
      readonly event: {
        readonly name: string
        readonly userMessage?: unknown
        readonly context?: Record<string, unknown>
      }
    }
  | {
      readonly functionCall: A2uiFunctionCall
    }

export interface A2uiComponent {
  readonly id: string
  readonly component: string
  readonly child?: string
  readonly children?:
    | ReadonlyArray<string>
    | { readonly componentId: string; readonly path: string }
  readonly tabItems?: ReadonlyArray<{
    readonly title?: unknown
    readonly child: string
  }>
  readonly tabs?: ReadonlyArray<{
    readonly title?: unknown
    readonly child: string
  }>
  readonly action?: A2uiAction
  readonly '@catalogId'?: string
  readonly '@accessibility'?: A2uiAccessibility
  readonly '@metadata'?: Record<string, unknown>
  readonly '@checks'?: ReadonlyArray<A2uiCheckRule>
  readonly [prop: string]: unknown
}

export interface A2uiCreateSurfaceMessage {
  readonly version: A2uiVersion
  readonly createSurface: {
    readonly surfaceId: string
    readonly catalogId?: string
    readonly root?: string
    readonly sendDataModel?: boolean
    readonly components?: ReadonlyArray<A2uiComponent>
    readonly dataModel?: Record<string, unknown>
    readonly metadata?: Record<string, unknown>
  }
}

export interface A2uiUpdateComponentsMessage {
  readonly version: A2uiVersion
  readonly updateComponents: {
    readonly surfaceId: string
    readonly components: ReadonlyArray<A2uiComponent>
  }
}

export interface A2uiUpdateDataModelMessage {
  readonly version: A2uiVersion
  readonly updateDataModel: {
    readonly surfaceId: string
    readonly path?: string
    readonly value: unknown
  }
}

export interface A2uiDeleteSurfaceMessage {
  readonly version: A2uiVersion
  readonly deleteSurface: {
    readonly surfaceId: string
  }
}

export interface A2uiFunctionResponse {
  readonly functionCallId: string
  readonly value?: unknown
  readonly error?: {
    readonly code: string
    readonly message: string
  }
}

export interface A2uiCallRendererFunctionMessage {
  readonly version: '1.0'
  readonly callRendererFunction: {
    readonly surfaceId?: string
    readonly functionCallId: string
    readonly callFunction: A2uiFunctionCall & { readonly catalogId: string }
  }
}

export interface A2uiAgentFunctionResponseMessage {
  readonly version: '1.0'
  readonly agentFunctionResponse: A2uiFunctionResponse
}

export type A2uiMessage =
  | A2uiCreateSurfaceMessage
  | A2uiUpdateComponentsMessage
  | A2uiUpdateDataModelMessage
  | A2uiDeleteSurfaceMessage
  | A2uiCallRendererFunctionMessage
  | A2uiAgentFunctionResponseMessage

export interface A2uiActionMessage {
  readonly version: '1.0'
  readonly action: {
    readonly name: string
    readonly surfaceId: string
    readonly sourceComponentId: string
    readonly timestamp: string
    readonly userMessage?: string
    readonly context: Record<string, unknown>
    readonly metadata?: Record<string, unknown>
  }
}

export interface A2uiCatalogComponent {
  readonly description?: string
  readonly properties?: Record<string, unknown>
  readonly required?: ReadonlyArray<string>
  readonly childProps?:
    | ReadonlyMap<string, 'one' | 'many'>
    | Record<string, 'one' | 'many'>
  readonly checkable?: boolean
  readonly allowedParents?: ReadonlyArray<string>
  readonly allowedChildren?: ReadonlyArray<string>
}

export interface A2uiCatalog {
  readonly catalogId: string
  readonly title?: string
  readonly description?: string
  readonly instructions?: string
  readonly components?: Record<string, Record<string, unknown>>
  readonly functions?: Record<string, Record<string, unknown>>
  readonly $defs?: Record<string, Record<string, unknown>>
  readonly metadata?: Record<string, unknown>
}

export interface A2uiIssue {
  readonly code: string
  readonly message: string
  readonly path?: ReadonlyArray<string | number>
  readonly severity?: 'error' | 'warning'
}

/** One live A2UI surface reconstructed from the chat transcript. */
export interface A2uiSurface {
  readonly surfaceId: string
  readonly version: A2uiVersion
  readonly catalogId?: string
  readonly root?: string
  readonly sendDataModel?: boolean
  readonly metadata?: Record<string, unknown>
  readonly components: ReadonlyArray<A2uiComponent>
  readonly dataModel?: Record<string, unknown>
  /**
   * Ordered A2UI messages received for this surface (`createSurface`,
   * `updateComponents`, `updateDataModel`, `callRendererFunction`,
   * `agentFunctionResponse`). Feed these directly to a stateful A2UI renderer
   * or `A2uiSurfaceStore.applyContainer(surface.operations)`.
   */
  readonly operations: ReadonlyArray<A2uiMessage>
  /**
   * Folded snapshot of the surface's current state as compliant A2UI message(s)
   * (`[createSurface]` for 1.0, or `[createSurface, updateComponents, updateDataModel]` for v0.9).
   */
  readonly document: ReadonlyArray<A2uiMessage>
  readonly calls: ReadonlyArray<A2uiCallRendererFunctionMessage>
  readonly responses: ReadonlyArray<A2uiAgentFunctionResponseMessage>
  readonly issues: ReadonlyArray<A2uiIssue>
}

export interface A2uiActivityContent {
  readonly a2ui_operations: ReadonlyArray<A2uiMessage>
}

export interface A2uiAdapterOptions {
  /**
   * Protocol version the model is prompted and validated to emit.
   * Client extraction always reads both `'1.0'` and `'v0.9'`.
   * Default `'1.0'`.
   */
  readonly version?: A2uiVersion
  /**
   * Custom A2UI catalogs to allow and document alongside (or instead of) the
   * A2UI 1.0 Basic Catalog. The first catalog is used as the default catalogId.
   */
  readonly catalogs?: ReadonlyArray<A2uiCatalog>
  /**
   * Reject components whose names are not in any configured catalog.
   * Default `false` (unknown components emit a warning unless `strictCatalog` is `true`,
   * allowing custom/BYOC components seamlessly).
   */
  readonly strictCatalog?: boolean
  /** Default render tool name when not overridden in `genUI({ toolName })`. Default `'render_ui'`. */
  readonly toolName?: string
}
