import { test, expect } from './fixtures'

/**
 * Seed TTS 3.0 (`dola-seed-tts-3.0`) wire coverage. See
 * `api.byteplus-tts-3-wire.ts` for the mechanism and `answerTTS3` in
 * `global-setup.ts` for the mock.
 */
test.describe('byteplus — Seed TTS 3.0 wire', () => {
  test('dola-seed-tts-3.0 posts the streaming shape and joins the audio chunks', async ({
    request,
  }) => {
    const res = await request.post('/api/byteplus-tts-3-wire')
    expect(res.ok()).toBe(true)

    const body = (await res.json()) as {
      ok: boolean
      error?: string
      audio?: string
      format?: string
      contentType?: string
    }

    expect(body.error ?? null).toBeNull()
    expect(body.ok).toBe(true)
    expect(body.format).toBe('mp3')
    expect(body.contentType).toBe('audio/mpeg')
    // The mock sends its 12 fake mp3 bytes as two base64 chunks. Joined as
    // strings they would not decode to the same 12 bytes.
    expect(Buffer.from(body.audio ?? '', 'base64').toString('hex')).toBe(
      'fffb90000000000000000000',
    )
  })
})
