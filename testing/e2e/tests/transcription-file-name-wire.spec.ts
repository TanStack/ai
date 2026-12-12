import { test, expect } from './fixtures'

/**
 * A transcription API tells the format of an upload from its file name and
 * type, so a recording sent as a Blob or a data URL must be named after its
 * media type. `/api/transcription-file-name-wire/run` transcribes recordings
 * with each adapter against an endpoint that answers with the name and type
 * it got.
 */
test.describe('transcription — the file name of an upload on the wire', () => {
  test('names a Blob and a data URL after their media type', async ({
    request,
  }) => {
    const response = await request.post('/api/transcription-file-name-wire/run')
    expect(response.ok()).toBe(true)
    const result = (await response.json()) as {
      error?: string
      uploads: Record<string, Record<string, string>>
    }
    expect(result.error ?? null).toBeNull()

    const expected = {
      'webm-blob': 'audio.webm audio/webm;codecs=opus',
      'mp4-blob': 'audio.mp4 audio/mp4',
      'm4a-data-url': 'audio.m4a audio/x-m4a',
    }
    expect(result.uploads).toEqual({
      openai: expected,
      groq: expected,
      lovable: expected,
    })
  })
})
