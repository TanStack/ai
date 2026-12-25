import { test, expect } from './fixtures'

/**
 * Ollama takes base64 in `images` and does not fetch URLs. A base64 `data:`
 * URL source must reach Ollama as its base64 payload, and a remote URL must
 * fail before any request instead of as Ollama's "illegal base64 data" 400.
 */
test.describe('ollama — url image sources', () => {
  test('a data: URL is sent as its base64 payload', async ({ request }) => {
    const res = await request.post('/api/ollama-image-url', {
      data: { url: 'data:image/png;base64,iVBORw0KGgo=' },
    })
    const { ok, received, error } = (await res.json()) as {
      ok: boolean
      received: Array<string>
      error?: string
    }
    expect(error ?? null).toBeNull()
    expect(ok).toBe(true)
    expect(received).toEqual(['iVBORw0KGgo='])
  })

  test('a remote URL fails before reaching Ollama', async ({ request }) => {
    const res = await request.post('/api/ollama-image-url', {
      data: { url: 'https://example.com/guitar.jpg' },
    })
    const { ok, received, error } = (await res.json()) as {
      ok: boolean
      received: Array<string>
      error?: string
    }
    expect(ok).toBe(false)
    expect(received).toEqual([])
    expect(error).toMatch(/ollama does not fetch image URLs/)
  })
})
