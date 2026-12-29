import { test, expect } from './fixtures'

test.describe('openai video expires_at handling', () => {
  test('converts Unix-second expires_at to a Date on generation:result', async ({
    request,
  }) => {
    const res = await request.post(
      '/api/openai-video-expires-at?scenario=seconds',
    )
    expect(res.ok()).toBe(true)
    expect(await res.json()).toEqual({
      url: 'https://cdn.example/video.mp4',
      hasExpiresAt: true,
      expiresAt: '2025-12-29T09:20:00.000Z',
    })
  })

  test('omits expiresAt when OpenAI returns expires_at: null', async ({
    request,
  }) => {
    const res = await request.post('/api/openai-video-expires-at?scenario=null')
    expect(res.ok()).toBe(true)
    expect(await res.json()).toEqual({
      url: 'https://cdn.example/video.mp4',
      hasExpiresAt: false,
      expiresAt: null,
    })
  })
})
