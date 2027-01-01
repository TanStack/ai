import { describe, expect, it, vi } from 'vitest'
import { EventType } from '../src/types'
import { summarize } from '../src/activities/summarize'
import { ChatStreamSummarizeAdapter } from '../src/activities/summarize/chat-stream-summarize'
import { resolveDebugOption } from '../src/logger/resolve'
import type { ChatStreamCapable } from '../src/activities/summarize/chat-stream-summarize'
import type { StreamChunk } from '../src/types'

const logger = resolveDebugOption(false)

function textAdapter(chunks: ReadonlyArray<StreamChunk>): ChatStreamCapable {
  return {
    chatStream(): AsyncIterable<StreamChunk> {
      return (async function* () {
        for (const chunk of chunks) yield chunk
      })()
    },
  }
}

function specRunStarted(model: string): StreamChunk {
  return {
    type: EventType.RUN_STARTED,
    threadId: 'thread-1',
    runId: 'run-1',
    timestamp: 1,
    metadata: { tanstack: { model } },
  }
}

function specTextStart(model: string): StreamChunk {
  return {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'msg-1',
    role: 'assistant',
    timestamp: 1,
    metadata: { tanstack: { model } },
  }
}

function specDelta(delta: string): StreamChunk {
  return {
    type: EventType.TEXT_MESSAGE_CONTENT,
    messageId: 'msg-1',
    delta,
    timestamp: 1,
  }
}

function specRunFinished(options?: {
  model?: string
  usage?: Array<{
    model?: string
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
  }>
  leftover?: Record<string, unknown>
}): StreamChunk {
  const tanstack: Record<string, unknown> = {
    finishReason: 'stop',
  }
  if (options?.model !== undefined) tanstack.model = options.model
  if (options?.leftover !== undefined) tanstack.usage = options.leftover
  return {
    type: EventType.RUN_FINISHED,
    threadId: 'thread-1',
    runId: 'run-1',
    timestamp: 1,
    ...(options?.usage !== undefined ? { usage: options.usage } : {}),
    metadata: { tanstack },
  } as StreamChunk
}

describe('ChatStreamSummarizeAdapter — spec stream chunks', () => {
  it('accumulates summary from TEXT_MESSAGE_CONTENT.delta only', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specRunStarted('options-model'),
        specDelta('Hello'),
        specDelta(' world'),
        specRunFinished(),
      ]),
      'options-model',
      'openai',
    )

    const result = await adapter.summarize({
      threadId: 'thread-1',
      model: 'options-model',
      text: 'long text',
      logger,
    })

    expect(result.summary).toBe('Hello world')
  })

  it('reads model from metadata.tanstack on RUN_STARTED', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specRunStarted('started-model'),
        specDelta('ok'),
        specRunFinished(),
      ]),
      'options-model',
      'openai',
    )

    const result = await adapter.summarize({
      threadId: 'thread-1',
      model: 'options-model',
      text: 'long text',
      logger,
    })

    expect(result.model).toBe('started-model')
  })

  it('reads model from metadata.tanstack on TEXT_MESSAGE_START', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specTextStart('start-model'),
        specDelta('ok'),
        specRunFinished(),
      ]),
      'options-model',
      'openai',
    )

    const result = await adapter.summarize({
      threadId: 'thread-1',
      model: 'options-model',
      text: 'long text',
      logger,
    })

    expect(result.model).toBe('start-model')
  })

  it('reads model and usage from RUN_FINISHED spec usage[] + metadata.tanstack', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specRunStarted('started-model'),
        specDelta('ok'),
        specRunFinished({
          model: 'finished-model',
          usage: [
            {
              model: 'finished-model',
              inputTokens: 10,
              outputTokens: 5,
              totalTokens: 15,
            },
          ],
          leftover: { cost: 0.02 },
        }),
      ]),
      'options-model',
      'openai',
    )

    const result = await adapter.summarize({
      threadId: 'thread-1',
      model: 'options-model',
      text: 'long text',
      logger,
    })

    expect(result.model).toBe('finished-model')
    expect(result.usage).toEqual({
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      cost: 0.02,
    })
  })

  it('throws Error(message) from RUN_ERROR.message when nested error is absent', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specRunStarted('options-model'),
        {
          type: EventType.RUN_ERROR,
          timestamp: 1,
          message: 'provider exploded',
          code: 'provider-error',
        },
      ]),
      'options-model',
      'openai',
    )

    await expect(
      adapter.summarize({
        threadId: 'thread-1',
        model: 'options-model',
        text: 'long text',
        logger,
      }),
    ).rejects.toMatchObject({
      message: 'provider exploded',
      code: 'provider-error',
    })
  })

  it('keeps the HTTP status and retry details of a RUN_ERROR on the thrown error', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specRunStarted('options-model'),
        {
          type: EventType.RUN_ERROR,
          timestamp: 1,
          message: 'slow down',
          code: 'rate_limit_exceeded',
          rawEvent: { type: 'rate_limit_error' },
          status: 429,
          retryAfterMs: 2000,
          errorType: 'rate_limit_error',
          requestId: 'req-1',
        },
      ]),
      'options-model',
      'openai',
    )

    await expect(
      adapter.summarize({
        threadId: 'thread-1',
        model: 'options-model',
        text: 'long text',
        logger,
      }),
    ).rejects.toMatchObject({
      message: 'slow down',
      code: 'rate_limit_exceeded',
      rawEvent: { type: 'rate_limit_error' },
      status: 429,
      retryAfterMs: 2000,
      errorType: 'rate_limit_error',
      requestId: 'req-1',
    })
  })

  it('leaves status off the thrown error when the RUN_ERROR has none', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        { type: EventType.RUN_ERROR, timestamp: 1, message: 'boom' },
      ]),
      'options-model',
      'openai',
    )

    const error = await adapter
      .summarize({
        threadId: 'thread-1',
        model: 'options-model',
        text: 'long text',
        logger,
      })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(Error)
    expect(error).not.toHaveProperty('status')
  })

  it('does not log the provider error body when summarize() rejects', async () => {
    const errorLog = vi.fn()
    const rawEvent = { type: 'rate_limit_error', param: 'provider-body' }

    await expect(
      summarize({
        adapter: new ChatStreamSummarizeAdapter<string, object>(
          textAdapter([
            {
              type: EventType.RUN_ERROR,
              timestamp: 1,
              message: 'slow down',
              code: 'rate_limit_exceeded',
              rawEvent,
            },
          ]),
          'options-model',
          'openai',
        ),
        threadId: 'thread-1',
        text: 'long text',
        debug: {
          logger: {
            debug: vi.fn(),
            info: vi.fn(),
            warn: vi.fn(),
            error: errorLog,
          },
        },
      }),
    ).rejects.toMatchObject({ rawEvent })

    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('summarize activity failed'),
      {
        error: { message: 'slow down', code: 'rate_limit_exceeded' },
        source: 'summarize',
      },
    )
  })

  it('falls back to a summarize message when RUN_ERROR.message is empty', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([{ type: EventType.RUN_ERROR, timestamp: 1, message: '' }]),
      'options-model',
      'openai',
    )

    await expect(
      adapter.summarize({
        threadId: 'thread-1',
        model: 'options-model',
        text: 'long text',
        logger,
      }),
    ).rejects.toThrow('Summarization failed')
  })

  it('puts the usage of a RUN_ERROR on the thrown error', async () => {
    const usage = { promptTokens: 900, completionTokens: 64, totalTokens: 964 }
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specRunStarted('options-model'),
        specDelta('cut'),
        {
          type: EventType.RUN_ERROR,
          timestamp: 1,
          message: 'max_tokens',
          code: 'max_tokens',
          usage,
        },
      ]),
      'options-model',
      'anthropic',
    )

    await expect(
      adapter.summarize({
        threadId: 'thread-1',
        model: 'options-model',
        text: 'long text',
        maxLength: 64,
        logger,
      }),
    ).rejects.toMatchObject({ code: 'max_tokens', usage })
  })

  it('puts model on generation:result value, not as a CUSTOM extra', async () => {
    const adapter = new ChatStreamSummarizeAdapter(
      textAdapter([
        specRunStarted('started-model'),
        specDelta('ok'),
        specRunFinished({ model: 'finished-model' }),
      ]),
      'options-model',
      'openai',
    )

    const chunks: Array<StreamChunk> = []
    for await (const chunk of adapter.summarizeStream({
      threadId: 'thread-1',
      model: 'options-model',
      text: 'long text',
      logger,
    })) {
      chunks.push(chunk)
    }

    const resultChunk = chunks.find(
      (chunk) =>
        chunk.type === EventType.CUSTOM && chunk.name === 'generation:result',
    )
    expect(resultChunk).toBeDefined()
    expect(resultChunk).not.toHaveProperty('model')
    expect(resultChunk).toMatchObject({
      type: EventType.CUSTOM,
      name: 'generation:result',
      value: {
        model: 'finished-model',
        summary: 'ok',
      },
    })
  })
})
