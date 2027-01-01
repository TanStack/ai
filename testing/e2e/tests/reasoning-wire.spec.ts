import { test, expect } from './fixtures'
import type { APIRequestContext } from '@playwright/test'

/**
 * Wire-format check for `chat({ reasoning: { level: 'medium' } })`.
 *
 * `/api/reasoning-wire` records the raw OpenAI and Anthropic request bodies
 * with `wrapFetch`, because aimock's journal normalizes them. For Gemini, the
 * `/reasoning-wire-gemini` mount answers only when the thinking config is
 * right, so the answer text is the proof.
 */
type WireResponse = {
  ok: boolean
  error?: string
  text?: string
  bodies: Array<Record<string, unknown>>
}

async function run(
  request: APIRequestContext,
  provider: string,
  testId: string,
): Promise<WireResponse> {
  const res = await request.post(
    `/api/reasoning-wire?provider=${provider}&testId=${encodeURIComponent(testId)}`,
  )
  expect(res.ok()).toBe(true)
  const payload = (await res.json()) as WireResponse
  expect(payload.error).toBeUndefined()
  expect(payload.ok).toBe(true)
  return payload
}

test.describe('chat({ reasoning }) — wire format', () => {
  test('extendAdapter maps a custom OpenAI effort', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'custom-openai', testId)
    expect(bodies[0]?.['model']).toBe('custom-openai')
    expect(bodies[0]?.['reasoning']).toEqual({
      effort: 'high',
      summary: 'auto',
    })
  })

  test('extendAdapter sends a custom Gemini thinking level', async ({
    request,
    testId,
  }) => {
    const { text } = await run(request, 'custom-gemini', testId)
    expect(text).toBe('Thinking config accepted')
  })

  test('openai sends reasoning.effort with a summary', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'openai', testId)
    expect(bodies[0]?.['model']).toBe('o3')
    expect(bodies[0]?.['reasoning']).toEqual({
      effort: 'medium',
      summary: 'auto',
    })
  })

  test('openai sends reasoning.effort for gpt-6.1-terra', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'openai-terra', testId)
    expect(bodies[0]?.['model']).toBe('gpt-6.1-terra')
    expect(bodies[0]?.['reasoning']).toEqual({
      effort: 'medium',
      summary: 'auto',
    })
    expect(bodies[0]?.['include']).toEqual(['reasoning.encrypted_content'])
  })

  test('openai-compatible sends reasoning_effort from the reasoning option', async ({
    request,
    testId,
  }) => {
    const { bodies, text } = await run(request, 'openai-compatible', testId)
    expect(bodies[0]?.['model']).toBe('deepseek-reasoner')
    expect(bodies[0]?.['reasoning_effort']).toBe('medium')
    expect(text).toContain('Fender Stratocaster')
  })

  test('anthropic sends budget thinking for a budget model', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'anthropic', testId)
    expect(bodies[0]?.['model']).toBe('claude-sonnet-4-5')
    expect(bodies[0]?.['thinking']).toEqual({
      type: 'enabled',
      budget_tokens: 8192,
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    })
    expect(bodies[0]?.['max_tokens']).toBeGreaterThan(8192)
  })

  test('anthropic sends output_config.effort for Claude 4.6', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'anthropic-adaptive', testId)
    expect(bodies[0]?.['model']).toBe('claude-sonnet-4-6')
    expect(bodies[0]?.['thinking']).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    })
    expect(bodies[0]?.['output_config']).toEqual({ effort: 'medium' })
    expect(bodies[0]).not.toHaveProperty('effort')
  })

  test('grok sends no reasoning for a model with no levels', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'grok', testId)
    expect(bodies[0]?.['model']).toBe('xai/grok-4.20-reasoning')
    expect(bodies[0]).not.toHaveProperty('reasoning')
  })

  test('gemini sends a thinking budget with includeThoughts', async ({
    request,
    testId,
  }) => {
    const { text } = await run(request, 'gemini', testId)
    expect(text).toBe('Thinking config accepted')
  })

  test('gemini sends a thinking level for gemini-4-argon', async ({
    request,
    testId,
  }) => {
    const { text } = await run(request, 'gemini-argon', testId)
    expect(text).toBe('Thinking config accepted')
  })
})
