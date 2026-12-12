import { describe, expect, it, vi } from 'vitest'
import { chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { z } from 'zod'
import { createAnthropicChatWithClient } from '../src'
import type { ReasoningRequest, Tool } from '@tanstack/ai'
import type { AnthropicChatModel } from '../src/model-meta'

const logger = resolveDebugOption(false)

function textStream(text: string) {
  return (async function* () {
    yield {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }
    yield {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    }
    yield { type: 'content_block_stop', index: 0 }
    yield {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 5 },
    }
    yield { type: 'message_stop' }
  })()
}

const lookup: Tool = {
  name: 'lookup',
  description: 'Look up a word',
  inputSchema: z.object({ word: z.string() }),
}

/** Run one call and return the request body it sent. */
async function send(
  model: AnthropicChatModel,
  reasoning: ReasoningRequest | undefined,
  extra: { tools?: Array<Tool>; modelOptions?: Record<string, unknown> } = {},
) {
  const create = vi.fn().mockResolvedValue(textStream('ok'))
  const adapter = createAnthropicChatWithClient(model, {
    beta: { messages: { create } },
  })
  for await (const _chunk of adapter.chatStream({
    threadId: 'thread-1',
    logger,
    model,
    messages: [{ role: 'user', content: 'hi' }],
    ...(reasoning ? { reasoning } : {}),
    ...(extra.tools ? { tools: extra.tools } : {}),
    ...(extra.modelOptions ? { modelOptions: extra.modelOptions } : {}),
  })) {
    // Drain the stream.
  }
  const [body] = create.mock.calls[0] ?? []
  return body as Record<string, any>
}

const on = (level: ReasoningRequest['level']): ReasoningRequest => ({
  level,
  summary: true,
})

const dropBlock = {
  prefix_mismatch_behavior: 'drop_block',
} as const

const BINDING_BETA = 'thinking-binding-controls-2026-08-01'

describe('Anthropic chat({ reasoning }) request shape', () => {
  it('sends no thinking fields without a reasoning request', async () => {
    const body = await send('claude-opus-5-5', undefined)
    expect(body).not.toHaveProperty('thinking')
    expect(body).not.toHaveProperty('effort')
    expect(body).not.toHaveProperty('output_config')
  })

  it('adaptive models: adaptive thinking with output_config.effort', async () => {
    const body = await send('claude-opus-5-5', on('xhigh'))
    expect(body.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: dropBlock,
    })
    expect(body.output_config).toEqual({ effort: 'xhigh' })
    expect(body.betas).toEqual([BINDING_BETA])
    expect(body).not.toHaveProperty('effort')
  })

  it('omits the thinking text when summary is false', async () => {
    const body = await send('claude-opus-5-5', {
      level: 'high',
      summary: false,
    })
    expect(body.thinking).toEqual({
      type: 'adaptive',
      display: 'omitted',
      block_binding: dropBlock,
    })
  })

  it.each(['claude-opus-4-6', 'claude-sonnet-4-6'] as const)(
    '%s: adaptive thinking with output_config.effort',
    async (model) => {
      const body = await send(model, on('low'))
      expect(body.thinking).toEqual({
        type: 'adaptive',
        display: 'summarized',
        block_binding: dropBlock,
      })
      expect(body.output_config).toEqual({ effort: 'low' })
      expect(body).not.toHaveProperty('effort')
    },
  )

  it('Claude 4.6 with budgetTokens: budget thinking', async () => {
    const body = await send('claude-opus-4-6', {
      level: 'high',
      summary: true,
      budgetTokens: 5000,
    })
    expect(body.thinking).toEqual({
      type: 'enabled',
      budget_tokens: 5000,
      block_binding: dropBlock,
    })
    expect(body).not.toHaveProperty('effort')
  })

  it('Claude Opus 4.5: effort levels but no adaptive thinking, so a budget', async () => {
    const body = await send('claude-opus-4-5', on('medium'))
    expect(body.thinking).toEqual({
      type: 'enabled',
      budget_tokens: 8192,
      block_binding: dropBlock,
    })
    expect(body).not.toHaveProperty('output_config')
  })

  it('budget models: the level picks the budget, and max_tokens grows past it', async () => {
    const body = await send('claude-haiku-4-5', on('medium'), {
      modelOptions: { max_tokens: 4000 },
    })
    expect(body.thinking).toEqual({
      type: 'enabled',
      budget_tokens: 8192,
      block_binding: dropBlock,
    })
    expect(body.max_tokens).toBe(8193)
  })

  it('budget thinking with tools turns on the interleaved-thinking beta', async () => {
    const body = await send('claude-haiku-4-5', on('low'), { tools: [lookup] })
    expect(body.thinking).toEqual({
      type: 'enabled',
      budget_tokens: 2048,
      block_binding: dropBlock,
    })
    expect(body.betas).toEqual([
      'interleaved-thinking-2025-05-14',
      BINDING_BETA,
    ])
  })

  it('off disables thinking', async () => {
    const body = await send('claude-sonnet-5', on('off'))
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body).not.toHaveProperty('output_config')
    expect(body.betas ?? []).not.toContain(BINDING_BETA)
  })

  it('claude-sonnet-5-5 off sends between_tools with no binding fields', async () => {
    const body = await send('claude-sonnet-5-5', {
      level: 'off',
      summary: false,
    })
    expect(body.thinking).toEqual({ type: 'between_tools' })
    expect(body).not.toHaveProperty('output_config')
    expect(body.betas ?? []).not.toContain(BINDING_BETA)
    const low = await send('claude-sonnet-5-5', on('low'))
    expect(low.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: dropBlock,
    })
    expect(low.output_config).toEqual({ effort: 'low' })
    expect(low.betas).toEqual([BINDING_BETA])
    const withFallback = await send(
      'claude-sonnet-5-5',
      { level: 'off', summary: false },
      { modelOptions: { fallbacks: 'default' } },
    )
    expect(withFallback.thinking).toEqual({ type: 'between_tools' })
    expect(withFallback.fallbacks).toBe('default')
    expect(withFallback.betas).toEqual(['server-side-fallback-2026-07-01'])
  })

  it.each([true, false])(
    'claude-sonnet-5-5: off sends between_tools alone (summary %s)',
    async (summary) => {
      const body = await send('claude-sonnet-5-5', { level: 'off', summary })
      expect(body.thinking).toEqual({ type: 'between_tools' })
      expect(body).not.toHaveProperty('output_config')
      expect(body.betas ?? []).not.toContain(BINDING_BETA)
    },
  )

  it('an anthropic-beta request header keeps the binding beta', async () => {
    // The SDK lets a request header replace its `betas` header. Without the
    // binding beta, Anthropic rejects `thinking.block_binding` with a 400.
    const create = vi.fn().mockResolvedValue(textStream('ok'))
    const adapter = createAnthropicChatWithClient('claude-sonnet-5-5', {
      beta: { messages: { create } },
    })
    for await (const _chunk of adapter.chatStream({
      threadId: 'thread-1',
      logger,
      model: 'claude-sonnet-5-5',
      messages: [{ role: 'user', content: 'hi' }],
      reasoning: on('medium'),
      request: { headers: { 'anthropic-beta': 'my-beta-2026-01-01' } },
    })) {
      // Drain the stream.
    }
    const [, options] = create.mock.calls[0] ?? []
    expect(options.headers['anthropic-beta']).toBe(
      `${BINDING_BETA},my-beta-2026-01-01`,
    )
  })

  it('Claude Haiku 5.5: adaptive thinking up to xhigh, and off disables it', async () => {
    const xhigh = await send('claude-haiku-5-5', on('xhigh'))
    expect(xhigh.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: dropBlock,
    })
    expect(xhigh.output_config).toEqual({ effort: 'xhigh' })
    const off = await send('claude-haiku-5-5', on('off'))
    expect(off.thinking).toEqual({ type: 'disabled' })
    expect(off).not.toHaveProperty('output_config')
  })

  it('clamps a level the model does not have', async () => {
    // claude-opus-4-8 has no `minimal`: it clamps up to `low`.
    const minimal = await send('claude-opus-4-8', on('minimal'))
    expect(minimal.output_config).toEqual({ effort: 'low' })
    // claude-fable-5 cannot stop thinking: `off` clamps up to `low`.
    const off = await send('claude-fable-5', on('off'))
    expect(off.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: dropBlock,
    })
    expect(off.output_config).toEqual({ effort: 'low' })
  })

  it('keeps the effort beside the structured-output format', async () => {
    const create = vi
      .fn()
      .mockResolvedValue(textStream(JSON.stringify({ word: 'hi' })))
    const result = await chat({
      threadId: 'thread-1',
      adapter: createAnthropicChatWithClient('claude-opus-5-5', {
        beta: { messages: { create } },
      }),
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: z.object({ word: z.string() }),
      reasoning: 'high',
    })
    expect(result).toEqual({ word: 'hi' })
    const [body] = create.mock.calls[0] ?? []
    expect(body.output_config).toMatchObject({
      effort: 'high',
      format: { type: 'json_schema' },
    })
  })

  it('warns once when the model is not in the reasoning table', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const model = 'claude-sonnet-4-6-20261101' as AnthropicChatModel
    const body = await send(model, on('high'))
    await send(model, on('high'))
    await send('claude-opus-5-5', on('high'))
    expect(body).not.toHaveProperty('thinking')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain(model)
    warn.mockRestore()
  })
})
