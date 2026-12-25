import { useMemo, useRef } from 'react'
import { genUiSurfaces } from '@tanstack/ai-client'
import type {
  GenUIAdapter,
  GenUIMessageLike,
  InferGenUISurface,
} from '@tanstack/ai-client'

export interface UseGenUiOptions<
  TAdapter extends GenUIAdapter<any, any> = GenUIAdapter<any, any>,
> {
  /** The Generative UI adapter used to read surfaces (e.g., `a2ui()`). */
  readonly adapter: TAdapter
  /** The chat transcript, for example `useChat().messages`. */
  readonly messages: ReadonlyArray<GenUIMessageLike>
}

const EMPTY_SURFACES: Array<any> = []

/**
 * Memoized React hook that extracts surfaces emitted by `genUI({ adapter })`
 * from `useChat().messages`.
 *
 * ```tsx
 * const { messages } = useChat({ threadId, connection })
 * const surfaces = useGenUi({ adapter: a2ui(), messages })
 * ```
 */
export function useGenUi<TAdapter extends GenUIAdapter<any, any>>(
  options: UseGenUiOptions<TAdapter>,
): Array<InferGenUISurface<TAdapter>> {
  // Adapter factories (e.g., `a2ui()`) often allocate a fresh object per render.
  // Key memoization on `adapter.key ?? adapter.name` so inline usage stays cheap.
  const adapterRef = useRef(options.adapter)
  adapterRef.current = options.adapter
  const key = options.adapter.key ?? options.adapter.name
  const { messages } = options

  return useMemo(() => {
    // `sendActivityTypes` is the list the server must send. Extraction is the
    // adapter's `extractSurfaces`, which can read any part.
    const extracted = genUiSurfaces({ adapter: adapterRef.current, messages })
    return extracted.length === 0
      ? (EMPTY_SURFACES as Array<InferGenUISurface<TAdapter>>)
      : extracted
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `adapter` is read through `adapterRef`; `key` tracks its identity
  }, [messages, key])
}
