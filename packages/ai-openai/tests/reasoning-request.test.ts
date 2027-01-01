import { describe, expect, it, vi } from 'vitest'
import { createModel, extendAdapter } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { OpenAITextAdapter } from '../src/adapters/text'
import { OpenAIChatCompletionsTextAdapter } from '../src/adapters/text-chat-completions'
import type { OpenAIChatModel } from '../src/model-meta'
import type { ReasoningRequest } from '@tanstack/ai'

const logger = resolveDebugOption(false)

/** The adapter, with its SDK client in reach, so a test can stub it. */
class TestAdapter<
  TModel extends OpenAIChatModel,
> extends OpenAITextAdapter<TModel> {
  get sdk() {
    return this.client
  }
}

async function* noEvents() {}

/** The `reasoning` field of the Responses request for one call. */
async function reasoningFor(
  model: OpenAIChatModel,
  reasoning: ReasoningRequest | undefined,
) {
  const adapter = new TestAdapter({ apiKey: 'test' }, model)
  const create = vi
    .spyOn(adapter.sdk.responses, 'create')
    .mockResolvedValue(noEvents())
  for await (const _chunk of adapter.chatStream({
    threadId: 'thread-1',
    logger,
    model,
    messages: [{ role: 'user', content: 'hi' }],
    ...(reasoning ? { reasoning } : {}),
  })) {
    // Drain the stream.
  }
  const [body] = create.mock.calls[0] ?? []
  return (body as Record<string, unknown>).reasoning
}

describe('OpenAI chat({ reasoning })', () => {
  it('sends the effort and asks for a summary', async () => {
    expect(
      await reasoningFor('gpt-5.2', { level: 'high', summary: true }),
    ).toEqual({
      effort: 'high',
      summary: 'auto',
    })
  })

  it('sends no summary when summary is false', async () => {
    expect(
      await reasoningFor('gpt-5.2', { level: 'low', summary: false }),
    ).toEqual({
      effort: 'low',
    })
  })

  it('sends none for off, on a model that can stop thinking', async () => {
    expect(
      await reasoningFor('gpt-5.2', { level: 'off', summary: true }),
    ).toEqual({
      effort: 'none',
    })
  })

  it('clamps a level the model does not have', async () => {
    // gpt-5.2 tops out at xhigh.
    expect(
      await reasoningFor('gpt-5.2', { level: 'max', summary: true }),
    ).toEqual({
      effort: 'xhigh',
      summary: 'auto',
    })
  })

  it('sends nothing without the option, or for a model that does not reason', async () => {
    expect(await reasoningFor('gpt-5.2', undefined)).toBeUndefined()
    expect(
      await reasoningFor('gpt-4.1', { level: 'high', summary: true }),
    ).toBeUndefined()
  })
})

describe('OpenAI Chat Completions chat({ reasoning })', () => {
  class ChatAdapter extends OpenAIChatCompletionsTextAdapter<OpenAIChatModel> {
    get sdk() {
      return this.client
    }
  }

  const makeChat = (model: OpenAIChatModel) =>
    new ChatAdapter({ apiKey: 'test' }, model)

  async function effortFor(
    adapter: Pick<ChatAdapter, 'sdk' | 'model' | 'chatStream'>,
  ) {
    const create = vi
      .spyOn(adapter.sdk.chat.completions, 'create')
      .mockResolvedValue(noEvents())
    for await (const _chunk of adapter.chatStream({
      threadId: 'thread-1',
      logger,
      model: adapter.model,
      messages: [{ role: 'user', content: 'hi' }],
      reasoning: { level: 'max', summary: true },
    })) {
      // Drain the stream.
    }
    return create.mock.calls[0]?.[0].reasoning_effort
  }

  it('sends reasoning_effort, clamped to the model levels', async () => {
    expect(await effortFor(makeChat('gpt-5.2'))).toBe('xhigh')
  })

  it('keeps custom levels local to each factory and leaves built-ins alone', async () => {
    const reasoning = { levels: { high: 'high' }, budget: false }
    const first = extendAdapter(makeChat, [
      createModel('custom', { reasoning }),
      createModel('plain', ['text']),
      createModel('gpt-4.1', { reasoning }),
      createModel('gpt-5.2', { reasoning }),
    ])
    const second = extendAdapter(makeChat, [
      createModel('custom', {
        reasoning: { levels: { low: 'low' }, budget: false },
      }),
    ])
    const adapter = first('custom')
    expect(await effortFor(second('custom'))).toBe('low')
    expect(await effortFor(adapter)).toBe('high')
    expect(await effortFor(first('plain'))).toBeUndefined()
    expect(await effortFor(first('gpt-4.1'))).toBeUndefined()
    expect(await effortFor(first('gpt-5.2'))).toBe('xhigh')
  })
})
