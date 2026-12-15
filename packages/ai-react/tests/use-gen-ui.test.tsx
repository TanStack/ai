import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { defineGenUIAdapter } from '@tanstack/ai'
import { useGenUi } from '../src/index'

function isCustomPart(
  part: unknown,
): part is { activityType: 'custom'; content: { x: number } } {
  return (
    typeof part === 'object' &&
    part !== null &&
    'activityType' in part &&
    part.activityType === 'custom'
  )
}

describe('useGenUi', () => {
  it('memoizes adapter client extraction across re-renders with new adapter instances', () => {
    let calls = 0
    const makeAdapter = (version: string) =>
      defineGenUIAdapter({
        name: 'custom',
        key: `custom:${version}`,
        client: {
          extractSurfaces(messages) {
            calls++
            return messages
              .flatMap((m) => m.parts.filter(isCustomPart))
              .map((part, index) => ({
                id: `custom-${index}`,
                status: 'ready',
                document: part.content,
                issues: [],
                extra: { version },
              }))
          },
        },
      })

    const messages = [
      {
        parts: [
          { type: 'activity', activityType: 'custom', content: { x: 1 } },
        ],
      },
    ]

    const { result, rerender } = renderHook(
      ({ version }) => useGenUi({ adapter: makeAdapter(version), messages }),
      { initialProps: { version: 'v1' } },
    )

    expect(result.current).toEqual([
      {
        id: 'custom-0',
        status: 'ready',
        document: { x: 1 },
        issues: [],
        extra: { version: 'v1' },
      },
    ])
    expect(calls).toBe(1)

    // Same key and same messages -> memoized
    rerender({ version: 'v1' })
    expect(calls).toBe(1)

    // Key changed -> re-extracted
    rerender({ version: 'v2' })
    expect(result.current[0]?.extra).toEqual({ version: 'v2' })
    expect(calls).toBe(2)
  })
})
