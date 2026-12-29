import { describe, expect, it } from 'vitest'
import { chat } from '@tanstack/ai'
import { createOpenAIClient } from '../src/client'
import type { OpenAIClientLike } from '../src/client'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'
import type { AdapterYieldChunk, StreamChunk } from '@tanstack/ai'

const logger = resolveDebugOption(false)
const model = 'gpt-5.5'

class Completions extends OpenAIBaseChatCompletionsTextAdapter<string> {}
class Responses extends OpenAIBaseResponsesTextAdapter<string> {}

const apis = [
  {
    api: 'Chat Completions',
    adapter: (client: OpenAIClientLike) =>
      new Completions(model, 'openai', client),
  },
  {
    api: 'Responses',
    adapter: (client: OpenAIClientLike) =>
      new Responses(model, 'openai', client),
  },
]

const schema = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
}

const streams = [
  {
    name: 'chatStream',
    run: (
      instance:
        | OpenAIBaseChatCompletionsTextAdapter<string>
        | OpenAIBaseResponsesTextAdapter<string>,
    ) =>
      instance.chatStream({
        threadId: 'thread-1',
        logger,
        model,
        messages: [{ role: 'user', content: 'Hi' }],
      }),
  },
  {
    name: 'structuredOutputStream',
    run: (
      instance:
        | OpenAIBaseChatCompletionsTextAdapter<string>
        | OpenAIBaseResponsesTextAdapter<string>,
    ) =>
      instance.structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          logger,
          model,
          messages: [{ role: 'user', content: 'Hi' }],
        },
        outputSchema: schema,
      }),
  },
]

const cases = apis.flatMap((a) => streams.map((s) => ({ ...a, ...s })))

describe.each(cases)('$api adapter $name on a 429', ({ adapter, run }) => {
  /** Runs one call that gets a 429 with `headers`. Gives back its RUN_ERROR. */
  async function runError(headers: Record<string, string>) {
    const client = createOpenAIClient({
      apiKey: 'test-key',
      maxRetries: 0,
      fetch: async () =>
        Response.json(
          { error: { message: 'Rate limit reached', type: 'rate_limit' } },
          { status: 429, headers },
        ),
    })
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of run(adapter(client))) {
      chunks.push(chunk)
    }
    return chunks.find((chunk) => chunk.type === 'RUN_ERROR')
  }

  it('puts retry-after on the RUN_ERROR as retryAfterMs', async () => {
    expect(await runError({ 'retry-after': '7' })).toMatchObject({
      retryAfterMs: 7000,
    })
  })

  it('prefers retry-after-ms over retry-after', async () => {
    expect(
      await runError({ 'retry-after-ms': '1500', 'retry-after': '7' }),
    ).toMatchObject({ retryAfterMs: 1500 })
  })

  it('puts the status, error type, and x-request-id on the RUN_ERROR', async () => {
    expect(await runError({ 'x-request-id': 'req_abc' })).toMatchObject({
      code: '429',
      status: 429,
      errorType: 'rate_limit',
      requestId: 'req_abc',
    })
  })
})

describe.each(apis)(
  '$api adapter structuredOutputStream on a caller abort',
  ({ adapter }) => {
    it('omits retryAfterMs and HTTP error details on RUN_ERROR', async () => {
      const controller = new AbortController()
      const client = createOpenAIClient({
        apiKey: 'test-key',
        maxRetries: 0,
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(
                Object.assign(
                  new DOMException('The operation was aborted.', 'AbortError'),
                  {
                    status: 429,
                    type: 'rate_limit',
                    requestID: 'req_abort',
                    headers: new Headers({ 'retry-after': '7' }),
                  },
                ),
              ),
            )
          }),
      })
      setTimeout(() => controller.abort(), 10)
      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter(client).structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          logger,
          model,
          messages: [{ role: 'user', content: 'Hi' }],
          request: { signal: controller.signal },
        },
        outputSchema: schema,
      })) {
        chunks.push(chunk)
      }
      const runError = chunks.find((chunk) => chunk.type === 'RUN_ERROR')
      expect(runError).toMatchObject({
        type: 'RUN_ERROR',
        code: 'aborted',
        metadata: { tanstack: { stopReason: 'aborted' } },
      })
      expect(runError).not.toHaveProperty('retryAfterMs')
      expect(runError).not.toHaveProperty('status')
      expect(runError).not.toHaveProperty('errorType')
      expect(runError).not.toHaveProperty('requestId')
    })
  },
)

describe.each([
  {
    api: 'Chat Completions',
    adapter: (client: OpenAIClientLike) =>
      new Completions(model, 'openai', client),
    modelOptions: { response_format: { type: 'json_object' } },
  },
  {
    api: 'Responses',
    adapter: (client: OpenAIClientLike) =>
      new Responses(model, 'openai', client),
    modelOptions: { text: { format: { type: 'json_object' } } },
  },
])(
  '$api adapter through chat({ outputSchema }) on a 429',
  ({ adapter, modelOptions }) => {
    function makeClient() {
      return createOpenAIClient({
        apiKey: 'test-key',
        maxRetries: 0,
        fetch: async () =>
          Response.json(
            { error: { message: 'Rate limit reached', type: 'rate_limit' } },
            {
              status: 429,
              headers: { 'retry-after': '7', 'x-request-id': 'req_abc' },
            },
          ),
      })
    }

    it('keeps status, retryAfterMs, errorType, and requestId on streamed RUN_ERROR', async () => {
      const chunks: Array<StreamChunk> = []
      for await (const chunk of chat({
        adapter: adapter(makeClient()),
        threadId: 'thread-1',
        messages: [{ role: 'user', content: 'Hi' }],
        outputSchema: schema,
        modelOptions,
        stream: true,
      })) {
        chunks.push(chunk)
      }
      expect(chunks.find((c) => c.type === 'RUN_ERROR')).toMatchObject({
        type: 'RUN_ERROR',
        code: '429',
        metadata: {
          tanstack: {
            status: 429,
            retryAfterMs: 7000,
            errorType: 'rate_limit',
            requestId: 'req_abc',
          },
        },
      })
    })

    it('keeps status, retryAfterMs, errorType, and requestId on rejected Error', async () => {
      await expect(
        chat({
          adapter: adapter(makeClient()),
          threadId: 'thread-1',
          messages: [{ role: 'user', content: 'Hi' }],
          outputSchema: schema,
          modelOptions,
        }),
      ).rejects.toMatchObject({
        code: '429',
        status: 429,
        retryAfterMs: 7000,
        errorType: 'rate_limit',
        requestId: 'req_abc',
      })
    })
  },
)
