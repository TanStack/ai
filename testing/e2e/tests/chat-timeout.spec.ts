import { expect, test } from './fixtures'

interface ChatTimeoutResult {
  timedOut: boolean
  errorName?: string
  errorMessage?: string
  abortInfos: Array<{
    reason?: string
    cancelRequested?: boolean
    timedOut?: boolean
  }>
  errorCount: number
  finishCount: number
}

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
    const result = (await response.json()) as ChatTimeoutResult
    const elapsed = Date.now() - started

    expect(result.timedOut).toBe(true)
    expect(result.errorName).toBe('TimeoutError')
    expect(result.errorMessage).toContain('timed out')
    expect(result.abortInfos).toHaveLength(1)
    expect(result.abortInfos[0]?.reason).toContain('timed out')
    expect(result.abortInfos[0]?.cancelRequested).toBe(false)
    expect(result.abortInfos[0]?.timedOut).toBe(true)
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

  test('non-streaming chat rejects with TimeoutError and fires onAbort once', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const started = Date.now()
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'non-streaming',
        timeout: 300,
        aimockPort,
        testId,
      },
    })
    const result = (await response.json()) as ChatTimeoutResult
    const elapsed = Date.now() - started

    expect(result.timedOut).toBe(true)
    expect(result.errorName).toBe('TimeoutError')
    expect(result.errorMessage).toContain('timed out')
    expect(result.abortInfos).toHaveLength(1)
    expect(result.abortInfos[0]?.reason).toContain('timed out')
    expect(result.abortInfos[0]?.cancelRequested).toBe(false)
    expect(result.abortInfos[0]?.timedOut).toBe(true)
    expect(result.errorCount).toBe(0)
    expect(result.finishCount).toBe(0)
    expect(elapsed).toBeGreaterThanOrEqual(250)
    expect(elapsed).toBeLessThan(5000)
  })

  test('non-streaming chat rejects with TimeoutError when MCP discovery stalls', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const started = Date.now()
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'mcp-stalled',
        timeout: 150,
        aimockPort,
        testId,
      },
    })
    const result = (await response.json()) as ChatTimeoutResult
    const elapsed = Date.now() - started

    expect(result.timedOut).toBe(true)
    expect(result.errorName).toBe('TimeoutError')
    expect(result.errorMessage).toContain('timed out')
    expect(result.abortInfos).toHaveLength(1)
    expect(result.abortInfos[0]?.reason).toContain('timed out')
    expect(result.abortInfos[0]?.cancelRequested).toBe(false)
    expect(result.abortInfos[0]?.timedOut).toBe(true)
    expect(result.errorCount).toBe(0)
    expect(result.finishCount).toBe(0)
    expect(elapsed).toBeGreaterThanOrEqual(120)
    expect(elapsed).toBeLessThan(5000)
  })

  test('non-streaming chat does not hang when MCP close() stalls on timeout', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const started = Date.now()
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'mcp-close-stalled',
        timeout: 200,
        aimockPort,
        testId,
      },
    })
    const result = (await response.json()) as ChatTimeoutResult
    const elapsed = Date.now() - started

    expect(result.timedOut).toBe(true)
    expect(result.errorName).toBe('TimeoutError')
    expect(result.errorMessage).toContain('timed out')
    expect(result.abortInfos).toHaveLength(1)
    expect(result.abortInfos[0]?.timedOut).toBe(true)
    expect(result.errorCount).toBe(0)
    expect(result.finishCount).toBe(0)
    expect(elapsed).toBeGreaterThanOrEqual(160)
    expect(elapsed).toBeLessThan(5000)
  })

  test('non-streaming chat propagates failing onFinish error instead of TimeoutError', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'finish-error-overrun',
        timeout: 400,
        aimockPort,
        testId,
      },
    })
    const result = (await response.json()) as ChatTimeoutResult

    expect(result.errorName).toBe('Error')
    expect(result.errorMessage).toBe('onFinish failed after deadline')
    expect(result.finishCount).toBe(1)
    expect(result.abortInfos).toHaveLength(0)
    expect(result.errorCount).toBe(0)
  })

  test('routed main propagates failing onFinish error when caller aborts inside onFinish', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'routed-main-finish-error',
        timeout: 400,
        aimockPort,
        testId,
      },
    })
    const result = (await response.json()) as ChatTimeoutResult

    expect(result.errorName).toBe('Error')
    expect(result.errorMessage).toBe('routed main onFinish failed')
    expect(result.finishCount).toBe(1)
    expect(result.abortInfos).toHaveLength(0)
    expect(result.errorCount).toBe(0)
  })

  test('routed main preserves provider error when caller aborts inside onError', async ({
    request,
    aimockPort,
    testId,
  }) => {
    const response = await request.post('/api/chat-timeout', {
      data: {
        provider: 'openai',
        mode: 'routed-main-provider-error',
        timeout: 400,
        aimockPort,
        testId,
      },
    })
    const result = (await response.json()) as ChatTimeoutResult

    expect(result.errorName).toBe('Error')
    expect(result.errorMessage).toBe('routed main provider failed')
    expect(result.errorCount).toBe(1)
    expect(result.abortInfos).toHaveLength(0)
    expect(result.finishCount).toBe(0)
  })
})
