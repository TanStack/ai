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

  it('calls extractSurfaces when sendActivityTypes match no parts', () => {
    const adapter = defineGenUIAdapter({
      name: 'text-surface',
      client: {
        sendActivityTypes: ['activity-only'],
        extractSurfaces(messages) {
          const texts: Array<{ content: string }> = []
          for (const message of messages) {
            for (const part of message.parts) {
              if (
                typeof part === 'object' &&
                part !== null &&
                'type' in part &&
                part.type === 'text' &&
                'content' in part &&
                typeof part.content === 'string'
              ) {
                texts.push({ content: part.content })
              }
            }
          }
          return texts.map((part, index) => ({
            id: `text-${index}`,
            status: 'ready' as const,
            document: { text: part.content },
            issues: [],
            extra: {},
          }))
        },
      },
    })
    const { result } = renderHook(() =>
      useGenUi({
        adapter,
        messages: [{ parts: [{ type: 'text', content: 'hi' }] }],
      }),
    )
    expect(result.current).toEqual([
      {
        id: 'text-0',
        status: 'ready',
        document: { text: 'hi' },
        issues: [],
        extra: {},
      },
    ])
  })
})
