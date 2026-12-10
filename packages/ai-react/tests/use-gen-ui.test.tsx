import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { defineGenUIAdapter } from '@tanstack/ai'
import { useGenUi } from '../src/index'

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
            return messages.flatMap((m) =>
              m.parts
                .filter(
                  (p: any) =>
                    p?.type === 'activity' && p.activityType === 'custom',
                )
                .map((p: any) => ({ version, data: p.content })),
            )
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

    expect(result.current).toEqual([{ version: 'v1', data: { x: 1 } }])
    expect(calls).toBe(1)

    // Same key and same messages -> memoized
    rerender({ version: 'v1' })
    expect(calls).toBe(1)

    // Key changed -> re-extracted
    rerender({ version: 'v2' })
    expect(result.current).toEqual([{ version: 'v2', data: { x: 1 } }])
    expect(calls).toBe(2)
  })
})
