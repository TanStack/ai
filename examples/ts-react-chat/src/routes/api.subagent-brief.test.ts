import { fakeText } from '@tanstack/ai/testing'
import { openaiText } from '@tanstack/ai-openai'
import { afterEach, expect, it, vi } from 'vitest'
import { Route } from './api.subagent-brief'

vi.mock('@tanstack/react-start/server', () => ({
  getRequestIP: () => '127.0.0.1',
}))
vi.mock('@tanstack/ai-openai', () => ({
  openaiText: vi.fn(() => {
    const adapter = fakeText()
    adapter.setResponses([{ text: 'Three hearts.' }])
    return adapter
  }),
}))

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const origin = 'http://localhost:3000'

async function post(from: string | undefined, searchDomain?: string) {
  const request = new Request(`${origin}/api/subagent-brief`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(from && { Origin: from }),
    },
    body: JSON.stringify({
      runId: 'site-origin',
      threadId: 'sea',
      tools: [],
      context: [],
      forwardedProps: { searchDomain },
      messages: [{ id: 'm1', role: 'user', content: 'Squid hearts' }],
    }),
  })
  const handlers = Route.options.server?.handlers
  if (typeof handlers !== 'object' || typeof handlers.POST !== 'function') {
    throw new Error('Missing POST handler')
  }
  const response = await handlers.POST({
    request,
    params: {},
    context: undefined,
    pathname: '/api/subagent-brief',
    next: vi.fn(),
  })
  if (!(response instanceof Response)) throw new Error('Missing response')
  return { status: response.status, body: await response.text() }
}

it('only starts site search for the demo origin', async () => {
  vi.stubEnv('CONTEXT_DEV_API_KEY', 'fixture-key')
  const search = vi
    .fn()
    .mockResolvedValue(
      Response.json({ results: [{ url: 'https://example.org/squid' }] }),
    )
  vi.stubGlobal('fetch', search)
  const site = 'example.org'
  for (const from of [
    'http://localhost:3001',
    'https://other.example.org',
    'null',
    undefined,
  ]) {
    const result = await post(from, site)
    expect(result.status).toBe(403)
    expect(search).not.toHaveBeenCalled()
    expect(openaiText).not.toHaveBeenCalled()
  }
  const result = await post(origin, site)
  expect(result.status).toBe(200)
  expect(result.body).toContain('RUN_FINISHED')
  expect(search).toHaveBeenCalledTimes(1)
  expect(search).toHaveBeenCalledWith(
    'https://api.context.dev/v1/search',
    expect.objectContaining({ method: 'POST' }),
  )
})

it('does not require an origin for ordinary chat', async () => {
  const result = await post(undefined)
  expect(result.status).toBe(200)
  expect(result.body).toContain('RUN_FINISHED')
})
