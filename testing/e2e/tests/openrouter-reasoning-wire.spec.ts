import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from './fixtures'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

type JournalEntry = {
  headers?: Record<string, string>
  body: {
    reasoning?: Record<string, unknown>
  } | null
}

test.describe('openrouter — reasoning wire format', () => {
  test('sends the reasoning of a recorded Claude stream back with the tool result (#2191)', async ({
    request,
  }) => {
    // The expected block, read from the recording without the adapter.
    const fragments = fs
      .readFileSync(
        path.resolve(
          __dirname,
          '../fixtures/openrouter-reasoning-replay/claude-haiku-tool-call.sse',
        ),
        'utf8',
      )
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .flatMap(
        (line) =>
          JSON.parse(line.slice(6)).choices?.[0]?.delta?.reasoning_details ??
          [],
      )
    const signature = fragments.find((f) => f.signature)?.signature
    expect(fragments.length).toBeGreaterThan(1)
    expect(signature).toEqual(expect.any(String))

    const response = await request.post(
      '/api/openrouter-reasoning-wire?replay=recorded',
    )
    expect(response.ok()).toBe(true)
    const { requests, errors, text } = await response.json()
    expect(errors).toEqual([])
    // The recorded text of the first call, then the second call's reply.
    expect(text).toMatch(/Boston.*Done$/)
    expect(requests).toHaveLength(2)
    const assistant = requests[1].messages[1]
    expect(assistant.tool_calls).toMatchObject([
      { type: 'function', function: { name: 'lookup' } },
    ])
    expect(assistant.reasoning_details).toEqual([
      {
        type: 'reasoning.text',
        index: 0,
        format: 'anthropic-claude-v1',
        text: fragments.map((f) => f.text ?? '').join(''),
        signature,
      },
    ])
    expect(requests[1].messages[2]).toMatchObject({ role: 'tool' })
  })

  for (const replay of [
    'details',
    'text',
    'malformed',
    'fallback',
    'conflict',
    'null-entry',
  ] as const) {
    test(`handles ${replay} reasoning on the next tool iteration (#2191)`, async ({
      request,
    }) => {
      const response = await request.post(
        `/api/openrouter-reasoning-wire?replay=${replay}`,
      )
      expect(response.ok()).toBe(true)
      const { requests, errors, text } = await response.json()
      expect(errors).toEqual([])
      expect(text).toBe('Done')
      expect(requests).toHaveLength(2)
      expect(requests[1].messages).toEqual([
        { role: 'user', content: 'Look up Boston' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_lookup',
              type: 'function',
              function: { name: 'lookup', arguments: '{"city":"Boston"}' },
            },
          ],
          ...(replay === 'details'
            ? {
                reasoning_details: [
                  {
                    type: 'reasoning.text',
                    index: 0,
                    id: 'reason-1',
                    format: 'anthropic-claude-v1',
                    text: 'Look up Boston',
                    signature: 'opaque-signature',
                  },
                  {
                    type: 'reasoning.encrypted',
                    index: 1,
                    data: 'opaque-reasoning',
                  },
                  {
                    type: 'reasoning.summary',
                    id: 'summary-1',
                    summary: 'Use the city',
                  },
                ],
              }
            : replay === 'text'
              ? { reasoning: 'Look up Boston' }
              : {}),
        },
        { role: 'tool', tool_call_id: 'call_lookup', content: 'Boston' },
      ])
    })
  }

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
