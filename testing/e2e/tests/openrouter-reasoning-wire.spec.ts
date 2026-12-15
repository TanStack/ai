import { test, expect } from './fixtures'

type JournalEntry = {
  headers?: Record<string, string>
  body: {
    reasoning?: Record<string, unknown>
  } | null
}

test.describe('openrouter — reasoning wire format', () => {
  for (const scenario of ['disabled', 'empty'] as const) {
    test(`${scenario} reasoning is normalized on the wire (#1006)`, async ({
      request,
      aimockPort,
      testId,
    }) => {
      const response = await request.post(
        `/api/openrouter-reasoning-wire?testId=${encodeURIComponent(testId)}&scenario=${scenario}`,
      )
      expect(response.ok()).toBe(true)
      expect(((await response.json()) as { ok: boolean }).ok).toBe(true)

      const journalResponse = await request.get(
        `http://127.0.0.1:${aimockPort}/v1/_requests`,
      )
      const entries = (await journalResponse.json()) as Array<JournalEntry>
      const captured = entries.find(
        (entry) => entry.headers?.['x-test-id'] === testId,
      )
      expect(captured).toBeDefined()
      expect(captured?.body).toEqual(expect.any(Object))

      if (scenario === 'disabled') {
        expect(captured?.body?.reasoning).toEqual({ effort: 'none' })
      } else {
        expect(captured?.body).not.toHaveProperty('reasoning')
      }
    })
  }

  test('interleaved reasoning reopens a fresh lifecycle without duplicating visible text (#2463)', async ({
    request,
  }) => {
    const response = await request.post(
      '/api/openrouter-reasoning-wire?scenario=interleaved',
    )
    expect(response.ok()).toBe(true)
    const payload = (await response.json()) as {
      ok: boolean
      error?: string
      events: Array<{
        type: string
        messageId?: string
        delta?: string
        content?: string
      }>
      parts: Array<{ type: string; content?: string }>
      content: string
    }
    if (!payload.ok) throw new Error(`Route failed: ${payload.error}`)

    let activeReasoningId: string | undefined
    const openedIds: Array<string> = []
    const closedIds: Array<string> = []
    for (const event of payload.events) {
      if (event.type === 'REASONING_START') {
        expect(activeReasoningId).toBeUndefined()
        activeReasoningId = event.messageId
        openedIds.push(event.messageId!)
      } else if (event.type === 'REASONING_MESSAGE_START') {
        expect(event.messageId).toBe(activeReasoningId)
      } else if (event.type === 'REASONING_MESSAGE_CONTENT') {
        expect(activeReasoningId).toBeDefined()
        expect(event.messageId).toBe(activeReasoningId)
      } else if (event.type === 'REASONING_MESSAGE_END') {
        expect(event.messageId).toBe(activeReasoningId)
      } else if (event.type === 'REASONING_END') {
        expect(event.messageId).toBe(activeReasoningId)
        closedIds.push(event.messageId!)
        activeReasoningId = undefined
      }
    }

    expect(activeReasoningId).toBeUndefined()
    expect(openedIds).toHaveLength(2)
    expect(closedIds).toEqual(openedIds)
    expect(openedIds[0]).not.toBe(openedIds[1])

    expect(payload.parts).toEqual([
      { type: 'thinking', content: 'Plan A' },
      { type: 'text', content: 'First. ' },
      { type: 'thinking', content: 'Check B' },
      { type: 'text', content: 'Second.' },
    ])
    expect(payload.content).toBe('First. Second.')
  })
})
