import { chat, streamToText } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { afterEach, expect, it, vi } from 'vitest'
import { canSearch, sourcePlan } from './research-sources.server'

const search = { query: 'Squid hearts', domain: 'example.org' }
const url = 'https://ocean.example.org/squid'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('allows search only from a local peer in development', () => {
  expect(canSearch(undefined)).toBe(false)
  expect(canSearch('192.0.2.1')).toBe(false)
  for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    expect(canSearch(peer)).toBe(true)
  }
  vi.stubEnv('DEV', false)
  expect(canSearch('127.0.0.1')).toBe(false)
})

it('hands the parent only matching sources and keeps chat history out of search', async () => {
  vi.stubEnv('CONTEXT_DEV_API_KEY', 'fixture-key')
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      results: [
        { title: 'Squid', url, description: 'Three hearts.' },
        { url: 'https://notexample.org/fish' },
        { url: 'https://user@example.org' },
        { url: 'javascript:alert(1)' },
      ],
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const subagents = sourcePlan({
    domain: search.domain,
    query: [
      { type: 'text', text: 'Squid' },
      { type: 'image', text: 'not a question' },
      { type: 'text', text: ' hearts' },
    ],
  })
  if (subagents instanceof Response) throw new Error('Invalid plan')
  expect(fetch).not.toHaveBeenCalled()
  const adapter = fakeText()
  let messages = ''
  adapter.setResponses([
    ({ request }) => {
      messages = JSON.stringify(request.messages)
      return { text: 'Three.' }
    },
  ])
  const stream = chat({
    threadId: 'sea',
    messages: [
      { role: 'user', content: 'Private history' },
      { role: 'user', content: search.query },
    ],
    adapter,
    subagents,
  })
  await streamToText(stream)
  expect(messages).toContain(url)
  expect(messages).toContain('Three hearts.')
  expect(messages).not.toMatch(/fixture-key|notexample|user@|javascript:/)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith('https://api.context.dev/v1/search', {
    method: 'POST',
    redirect: 'error',
    signal: expect.any(AbortSignal),
    headers: {
      Authorization: 'Bearer fixture-key',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: search.query,
      limit: 5,
      index: { id: 'web', includeDomains: ['example.org'], languages: ['en'] },
    }),
  })
})

it('rejects invalid input and missing credentials before calling fetch', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubEnv('CONTEXT_DEV_API_KEY', '')
  expect(sourcePlan(search)).toMatchObject({ status: 503 })
  vi.stubEnv('CONTEXT_DEV_API_KEY', 'fixture-key')
  for (const invalid of [
    null,
    { ...search, domain: 'https://example.org' },
    { ...search, domain: 'example.org.' },
    { ...search, query: 'x'.repeat(501) },
    { ...search, query: [null, { type: 'image' }] },
    {
      ...search,
      query: [
        { type: 'text', text: 'x'.repeat(500) },
        { type: 'text', text: 'y' },
      ],
    },
  ]) {
    expect(sourcePlan(invalid)).toMatchObject({ status: 400 })
  }
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  new Response('fixture-key', { status: 429 }),
  new Response('fixture-key'),
  Response.json({ results: [{ url, title: 'fixture-key' }] }),
])(
  'does not retry or share response errors with the parent',
  async (response) => {
    vi.stubEnv('CONTEXT_DEV_API_KEY', 'fixture-key')
    const fetch = vi.fn().mockResolvedValue(response)
    vi.stubGlobal('fetch', fetch)
    const subagents = sourcePlan(search)
    if (subagents instanceof Response) throw new Error('Invalid plan')
    const adapter = fakeText()
    const stream = chat({
      threadId: 'errors',
      messages: [{ role: 'user', content: search.query }],
      adapter,
      subagents,
    })
    await expect(streamToText(stream)).rejects.toThrow(
      /^(Source search failed|Invalid search response)\.$/,
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)
