export {
  toolCacheMiddleware,
  type ToolCacheMiddlewareOptions,
  type ToolCacheStorage,
  type ToolCacheEntry,
} from './tool-cache'

export {
  contentGuardMiddleware,
  type ContentGuardMiddlewareOptions,
  type ContentGuardRule,
  type ContentFilteredInfo,
} from './content-guard'

export {
  genUI,
  defineGenUIAdapter,
  type GenUIAdapter,
  type GenUIClientAdapter,
  type GenUIMessageLike,
  type GenUIOptions,
  type GenUIServerAdapter,
  type GenUIServerSession,
  type GenUISurface,
  type GenUISurfaceIssue,
  type GenUISurfaceStatus,
  type GenUIToolConfig,
  type InferGenUISurface,
} from './gen-ui'

// otelMiddleware is exported from the dedicated subpath
// `@tanstack/ai/middlewares/otel` so that importing the main middlewares barrel
// does not eagerly require `@opentelemetry/api` (which is an optional peer
// dependency).
