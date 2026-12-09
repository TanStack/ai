import { test, expect } from './fixtures'

/**
 * Wire-format verification for `claude-sonnet-5-5` model options.
 *
 * `/api/anthropic-sonnet-5-5-wire` runs `chat()` on `claude-sonnet-5-5` with
 * `reasoning: 'medium'` and a provider tool, through a custom `fetch` that
 * records the Messages request. The adapter sends the level as
 * `output_config.effort`. With `?reasoning=off` it sends `between_tools`.
 */
type WireResponse = {
  ok: boolean
  error?: string
  capturedRequests: Array<Record<string, unknown> | null>
  capturedHeaders?: Array<Record<string, string>>
  capturedBetaHeaders?: Array<string | null>
}

test.describe('anthropic — claude-sonnet-5-5 model options wire format', () => {
  test('the request carries output_config.effort and the provider tool', async ({
    request,
  }) => {
    const res = await request.post('/api/anthropic-sonnet-5-5-wire')
    expect(res.ok()).toBe(true)
    const payload = (await res.json()) as WireResponse
    expect(payload.error).toBeUndefined()
    expect(payload.ok).toBe(true)

    expect(payload.capturedRequests).toHaveLength(1)
    const body = payload.capturedRequests[0]
    expect(body?.['model']).toBe('claude-sonnet-5-5')
    expect(body?.['output_config']).toEqual({ effort: 'medium' })
    expect(body?.['max_tokens']).toBe(1024)
    expect(body?.['tools']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'web_search_20250305' }),
      ]),
    )
    expect(payload.capturedHeaders?.[0]?.['anthropic-beta']).toContain(
      'thinking-binding-controls-2026-08-01',
    )
  })

  test('reasoning off sends between_tools and no binding beta', async ({
    request,
  }) => {
    const res = await request.post(
      '/api/anthropic-sonnet-5-5-wire?reasoning=off',
    )
    expect(res.ok()).toBe(true)
    const payload = (await res.json()) as WireResponse
    expect(payload.error).toBeUndefined()
    expect(payload.ok).toBe(true)

    expect(payload.capturedRequests).toHaveLength(1)
    const body = payload.capturedRequests[0]
    expect(body?.['thinking']).toEqual({ type: 'between_tools' })
    expect(body).not.toHaveProperty('output_config')
    expect(
      payload.capturedHeaders?.[0]?.['anthropic-beta'] ?? '',
    ).not.toContain('thinking-binding-controls-2026-08-01')
  })

  // #2376: the model refuses `thinking: disabled`, so `off` sends its lowest
  // setting, `between_tools`, with no other thinking field, no effort, and no
  // thinking-binding beta.
  test('reasoning off sends between_tools alone', async ({ request }) => {
    const res = await request.post(
      '/api/anthropic-sonnet-5-5-wire?reasoning=off',
    )
    expect(res.ok()).toBe(true)
    const payload = (await res.json()) as WireResponse
    expect(payload.error).toBeUndefined()
    expect(payload.ok).toBe(true)

    expect(payload.capturedRequests).toHaveLength(1)
    const body = payload.capturedRequests[0]
    expect(body?.['model']).toBe('claude-sonnet-5-5')
    expect(body?.['thinking']).toEqual({ type: 'between_tools' })
    expect(body).not.toHaveProperty('output_config')
    expect(payload.capturedBetaHeaders?.[0] ?? '').not.toContain(
      'thinking-binding-controls',
    )
  })

  // #1703: the model rejects non-default sampling, so summarize must not send
  // its default temperature.
  test('summarize sends no sampling parameters', async ({ request }) => {
    const res = await request.post(
      '/api/anthropic-sonnet-5-5-wire?activity=summarize',
    )
    expect(res.ok()).toBe(true)
    const payload = (await res.json()) as WireResponse
    expect(payload.error).toBeUndefined()
    expect(payload.ok).toBe(true)

    expect(payload.capturedRequests).toHaveLength(1)
    const body = payload.capturedRequests[0]
    expect(body?.['model']).toBe('claude-sonnet-5-5')
    expect(body?.['max_tokens']).toBe(64)
    expect(body).not.toHaveProperty('temperature')
    expect(body).not.toHaveProperty('top_p')
    expect(body).not.toHaveProperty('top_k')
  })
})
