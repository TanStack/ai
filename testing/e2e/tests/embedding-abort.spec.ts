import { mock } from 'node:test'
import { embed } from '@tanstack/ai'
import { createOpenaiEmbedding } from '@tanstack/ai-openai'
import { test, expect } from './fixtures'

test('an already canceled embed skips the provider', async ({ request }) => {
  const response = await request.post('/api/embedding-abort?preAborted')
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({ canceled: true, calls: 0 })
})

test.describe('embed() timeout', () => {
  test('rejects and cancels the provider request', async ({
    request,
    testId,
  }) => {
    const response = await request.post(
      `/api/embedding-abort?testId=${encodeURIComponent(testId)}`,
    )
    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({
      errorName: 'TimeoutError',
      closedByClient: true,
    })
  })
})

test('embed() preserves cancellation when onStart aborts and throws', async ({
  aimockPort,
}) => {
  const adapter = createOpenaiEmbedding('text-embedding-3-small', 'sk-e2e', {
    baseURL: `http://127.0.0.1:${aimockPort}/v1`,
  })
  const controller = new AbortController()
  const reason = new Error('canceled')
  const onAbort = mock.fn()

  await expect(
    embed({
      adapter,
      input: 'a red guitar',
      abortSignal: controller.signal,
      timeout: 10_000,
      middleware: [
        {
          name: 'cancel',
          onStart: () => {
            controller.abort(reason)
            throw new Error('startup failed')
          },
          onAbort,
        },
      ],
    }),
  ).rejects.toBe(reason)
  expect(onAbort.mock.callCount()).toBe(1)
})
