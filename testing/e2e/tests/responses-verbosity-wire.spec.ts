import { test, expect } from './fixtures'
import type { APIRequestContext } from '@playwright/test'

/**
 * Issue #2291: the OpenAI Responses API reads verbosity only from
 * `text.verbosity`. The adapter must move `modelOptions.verbosity` there, and
 * keep it when an `outputSchema` adds `text.format`.
 *
 * `/api/responses-verbosity-wire` records the raw request bodies with
 * `wrapFetch`, because aimock's journal normalizes them.
 */
type WireResponse = {
  ok: boolean
  error?: string
  bodies: Array<Record<string, unknown>>
}

async function run(
  request: APIRequestContext,
  mode: string,
  testId: string,
): Promise<WireResponse> {
  const res = await request.post(
    `/api/responses-verbosity-wire?mode=${mode}&testId=${encodeURIComponent(testId)}`,
  )
  expect(res.ok()).toBe(true)
  const payload = (await res.json()) as WireResponse
  expect(payload.error).toBeUndefined()
  expect(payload.ok).toBe(true)
  expect(payload.bodies.length).toBeGreaterThan(0)
  for (const body of payload.bodies) {
    expect(body).not.toHaveProperty('verbosity')
    expect(body['text']).toMatchObject({ verbosity: 'low' })
  }
  return payload
}

test.describe('OpenAI Responses verbosity — wire format', () => {
  test('chat sends text.verbosity, not a root verbosity', async ({
    request,
    testId,
  }) => {
    await run(request, 'chat', testId)
  })

  test('structured output keeps text.verbosity next to text.format', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'structured', testId)
    expect(bodies.at(-1)?.['text']).toMatchObject({
      verbosity: 'low',
      format: { type: 'json_schema' },
    })
  })

  test('streamed structured output keeps text.verbosity next to text.format', async ({
    request,
    testId,
  }) => {
    const { bodies } = await run(request, 'structured-stream', testId)
    expect(bodies.at(-1)?.['text']).toMatchObject({
      verbosity: 'low',
      format: { type: 'json_schema' },
    })
  })
})
