import { test, expect } from './fixtures'

interface WireMessage {
  role: string
  text: string
}

test.describe('harness: continue after a partial answer', () => {
  test('a stream that fails in the middle continues its partial text', async ({
    request,
  }) => {
    const res = await request.post('/api/harness-continue')
    expect(res.ok()).toBe(true)
    const result: {
      error?: string
      text: string
      deltas: Array<string>
      requests: Array<Array<WireMessage>>
    } = await res.json()
    expect(result.error ?? null).toBeNull()

    expect(result.text).toBe('Hello world')
    // session.onEvent saw the streamed text of both model calls.
    expect(result.deltas.join('')).toBe('Hello world')
    expect(result.requests).toHaveLength(2)
    const [prompt, partial, note] = result.requests[1]!
    expect(prompt).toEqual({
      role: 'user',
      text: '[harness-continue] say hello world',
    })
    expect(partial).toEqual({ role: 'assistant', text: 'Hello wor' })
    expect(note!.role).toBe('user')
    expect(note!.text).toContain('Continue from the exact point')
  })

  test('a recovered answer that a deploy cut hides the continue note in the view', async ({
    request,
  }) => {
    const res = await request.post('/api/harness-continue-recovered')
    expect(res.ok()).toBe(true)
    const result: {
      error?: string
      outcome: string
      transcript: Array<WireMessage & { synthetic: boolean }>
      viewMessages: Array<WireMessage>
    } = await res.json()
    expect(result.error ?? null).toBeNull()
    expect(result.outcome).toBe('completed')

    // The transcript keeps the cut answer and the note, marked synthetic.
    expect(
      result.transcript.map(({ role, synthetic }) => [role, synthetic]),
    ).toEqual([
      ['user', false],
      ['assistant', false],
      ['user', true],
      ['assistant', false],
    ])
    // The view shows the user's prompt and the answer, not the note.
    expect(
      result.viewMessages.filter((message) => message.role === 'user'),
    ).toEqual([
      { role: 'user', text: '[harness-continue-recovered] say hello world' },
    ])
  })
})
