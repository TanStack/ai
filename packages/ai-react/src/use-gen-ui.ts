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

function matchingActivityParts(
  messages: ReadonlyArray<GenUIMessageLike>,
  activityTypes: ReadonlyArray<string>,
): Array<unknown> {
  const typeSet = new Set(activityTypes)
  const parts: Array<unknown> = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (!message) continue
    for (let j = 0; j < message.parts.length; j++) {
      const part = message.parts[j]
      if (
        part !== null &&
        typeof part === 'object' &&
        'type' in part &&
        part.type === 'activity' &&
        'activityType' in part &&
        typeof part.activityType === 'string' &&
        typeSet.has(part.activityType)
      ) {
        parts.push(part)
      }
    }
  }
  return parts
}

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
  const sendActivityTypes = options.adapter.client?.sendActivityTypes

  const prevPartsRef = useRef<Array<unknown> | null>(null)
  const prevKeyRef = useRef<string | undefined>(undefined)
  const prevSurfacesRef = useRef<Array<InferGenUISurface<TAdapter>> | null>(
    null,
  )

  return useMemo(() => {
    if (sendActivityTypes && sendActivityTypes.length > 0) {
      const nextParts = matchingActivityParts(messages, sendActivityTypes)
      const prevParts = prevPartsRef.current
      if (
        prevKeyRef.current === key &&
        prevParts !== null &&
        prevSurfacesRef.current !== null &&
        prevParts.length === nextParts.length
      ) {
        let same = true
        for (let i = 0; i < nextParts.length; i++) {
          if (prevParts[i] !== nextParts[i]) {
            same = false
            break
          }
        }
        if (same) return prevSurfacesRef.current
      }
      prevPartsRef.current = nextParts
      prevKeyRef.current = key
      const extracted =
        nextParts.length === 0
          ? (EMPTY_SURFACES as Array<InferGenUISurface<TAdapter>>)
          : genUiSurfaces({ adapter: adapterRef.current, messages })
      prevSurfacesRef.current =
        extracted.length === 0
          ? (EMPTY_SURFACES as Array<InferGenUISurface<TAdapter>>)
          : extracted
      return prevSurfacesRef.current
    }

    const extracted = genUiSurfaces({ adapter: adapterRef.current, messages })
    return extracted.length === 0
      ? (EMPTY_SURFACES as Array<InferGenUISurface<TAdapter>>)
      : extracted
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `adapter` is read through `adapterRef`; `key` tracks its identity
  }, [messages, key, sendActivityTypes])
}
