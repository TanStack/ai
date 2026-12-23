import type {
  GenUIAdapter,
  GenUIMessageLike,
  InferGenUISurface,
} from '@tanstack/ai/client'

export interface GenUiSurfacesOptions<
  TAdapter extends GenUIAdapter<any, any> = GenUIAdapter<any, any>,
> {
  /** The Generative UI adapter used to extract surfaces (e.g., `a2ui()`). */
  readonly adapter: TAdapter
  /** The chat transcript (for example `useChat().messages`). */
  readonly messages: ReadonlyArray<GenUIMessageLike>
}

/**
 * Extract Generative UI surfaces from a chat transcript using a client-capable
 * {@link GenUIAdapter}. Pure function of `messages`.
 */
export function genUiSurfaces<TAdapter extends GenUIAdapter<any, any>>(
  options: GenUiSurfacesOptions<TAdapter>,
): Array<InferGenUISurface<TAdapter>> {
  const { adapter, messages } = options
  if (!adapter.client) {
    throw new TypeError(
      `GenUI adapter "${adapter.name}" does not support client surface extraction.`,
    )
  }
  return adapter.client.extractSurfaces(messages) as Array<
    InferGenUISurface<TAdapter>
  >
}
