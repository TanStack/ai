import { expect, test } from './fixtures'

// fixtures/abort/basic.json streams slowly, so a 300 ms timeout must end the
// run first with a TimeoutError and route middleware to onAbort (not onError).
test.describe('chat() timeout', () => {
  test('streaming chat rejects with TimeoutError and fires onAbort once', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const started = Date.now()
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'stream',
        timeout: 300,
        aimockPort,
        testId,
      },
    })
    const result = (await response.json()) as {
      timedOut: boolean
      errorName?: string
      errorMessage?: string
      abortInfos: Array<{ reason?: string; cancelRequested?: boolean }>
      errorCount: number
      finishCount: number
    }
    const elapsed = Date.now() - started

    expect(result.timedOut).toBe(true)
    expect(result.errorName).toBe('TimeoutError')
    expect(result.errorMessage).toContain('timed out')
    expect(result.abortInfos).toHaveLength(1)
    expect(result.abortInfos[0]?.reason).toContain('timed out')
    expect(result.abortInfos[0]?.cancelRequested).toBe(false)
    expect(result.errorCount).toBe(0)
    expect(result.finishCount).toBe(0)
    expect(elapsed).toBeGreaterThanOrEqual(250)
    expect(elapsed).toBeLessThan(5000)
  })

  test('SSE response ends with RUN_ERROR at the timeout', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const started = Date.now()
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'sse',
        timeout: 300,
        aimockPort,
        testId,
      },
    })
    const body = await response.text()
    const elapsed = Date.now() - started

    expect(body).toContain('RUN_ERROR')
    expect(body).not.toContain('RUN_FINISHED')
    expect(elapsed).toBeGreaterThanOrEqual(250)
    expect(elapsed).toBeLessThan(5000)
  })
})
