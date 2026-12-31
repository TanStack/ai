import { describe, expect, it } from 'vitest'
import { translateThreadEvents } from '../src/stream/translate'
import type { GrokBuildStreamEvent } from '../src/stream/sdk-types'
import type { AdapterYieldChunk } from '@tanstack/ai'

async function collect(
  events: Array<GrokBuildStreamEvent>,
  expectStructuredOutput = false,
): Promise<Array<AdapterYieldChunk>> {
  async function* source() {
    for (const event of events) yield event
  }
  let n = 0
  const out: Array<AdapterYieldChunk> = []
  for await (const chunk of translateThreadEvents(source(), {
    model: 'grok-build',
    runId: 'run-1',
    threadId: 'thread-1',
    genId: () => `gen-${++n}`,
    ...(expectStructuredOutput ? { expectStructuredOutput: true } : {}),
  })) {
    out.push(chunk)
  }
  return out
}

describe('translateThreadEvents (native grok streaming-json)', () => {
  it('streams thought, text, and end into AG-UI chunks', async () => {
    const chunks = await collect([
      { type: 'thought', data: 'Thinking' },
      { type: 'text', data: 'Hello' },
      { type: 'text', data: ' world' },
      {
        type: 'end',
        stopReason: 'EndTurn',
        sessionId: 'sess-abc',
        requestId: 'req-1',
      },
    ])

    const reasoning = chunks
      .filter((c) => c.type === 'REASONING_MESSAGE_CONTENT')
      .map((c) => (c as { delta?: string }).delta ?? '')
      .join('')
    expect(reasoning).toBe('Thinking')

    const text = chunks
      .filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
      .map((c) => (c as { delta?: string }).delta ?? '')
      .join('')
    expect(text).toBe('Hello world')

    expect(chunks.some((c) => c.type === 'RUN_FINISHED')).toBe(true)
    expect(
      chunks.some(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'grok-build.session-id',
      ),
    ).toBe(true)
  })

  it('emits cumulative content alongside incremental deltas across text chunks', async () => {
    const chunks = await collect([
      { type: 'text', data: 'Hello' },
      { type: 'text', data: ' ' },
      { type: 'text', data: 'world' },
      {
        type: 'end',
        stopReason: 'EndTurn',
        sessionId: 'sess-abc',
        requestId: 'req-1',
      },
    ])

    const textChunks = chunks.filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
    expect(textChunks.map((c) => (c as { delta?: string }).delta)).toEqual([
      'Hello',
      ' ',
      'world',
    ])
    expect(textChunks.map((c) => (c as { content?: string }).content)).toEqual([
      'Hello',
      'Hello ',
      'Hello world',
    ])
  })

  it('emits structured-output events from accumulated text when expected', async () => {
    const chunks = await collect(
      [
        { type: 'text', data: '{"ok":true}' },
        {
          type: 'end',
          stopReason: 'EndTurn',
          sessionId: 'sess-so',
          requestId: 'req-1',
        },
      ],
      true,
    )
    const complete = chunks.find(
      (c) => c.type === 'CUSTOM' && c.name === 'structured-output.complete',
    )
    expect(complete).toBeDefined()
    if (complete?.type === 'CUSTOM') {
      expect(complete.value).toEqual(
        expect.objectContaining({ object: { ok: true } }),
      )
    }
  })

  it('emits RUN_ERROR when expected structured text is not JSON', async () => {
    const chunks = await collect(
      [
        { type: 'text', data: 'not json' },
        {
          type: 'end',
          stopReason: 'EndTurn',
          sessionId: 'sess-so',
          requestId: 'req-1',
        },
      ],
      true,
    )
    expect(chunks.some((c) => c.type === 'RUN_ERROR')).toBe(true)
  })

  it('surfaces native error events as RUN_ERROR', async () => {
    const chunks = await collect([{ type: 'error', message: 'bad model' }])
    expect(chunks.some((c) => c.type === 'RUN_ERROR')).toBe(true)
    const err = chunks.find((c) => c.type === 'RUN_ERROR') as {
      message?: string
    }
    expect(err.message).toBe('bad model')
  })

  it('maps cached_input_tokens to cachedTokens on turn.completed usage', async () => {
    const chunks = await collect([
      {
        type: 'turn.completed',
        usage: {
          input_tokens: 100,
          cached_input_tokens: 40,
          output_tokens: 20,
        },
      },
    ])
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      usage: {
        promptTokens: 100,
        completionTokens: 20,
        totalTokens: 120,
        promptTokensDetails: { cachedTokens: 40 },
      },
    })
  })
})
