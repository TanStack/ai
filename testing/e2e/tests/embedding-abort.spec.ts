import { mock } from 'node:test'
import { embed } from '@tanstack/ai'
import { createOpenaiEmbedding } from '@tanstack/ai-openai'
import { test, expect } from './fixtures'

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

test('an already canceled embed() skips the adapter', async ({
  aimockPort,
}) => {
  const adapter = createOpenaiEmbedding('text-embedding-3-small', 'sk-e2e', {
    baseURL: `http://127.0.0.1:${aimockPort}/v1`,
  })
  const create = mock.method(adapter, 'createEmbeddings')
  const reason = new Error('canceled')

  await expect(
    embed({
      adapter,
      input: 'a red guitar',
      abortSignal: AbortSignal.abort(reason),
    }),
  ).rejects.toBe(reason)
  expect(create.mock.callCount()).toBe(0)
})
