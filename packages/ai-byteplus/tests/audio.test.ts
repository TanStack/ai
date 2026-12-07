import { describe, expect, it, vi } from 'vitest'
import { generateAudio } from '@tanstack/ai'
import { createBytePlusAudio } from '../src/adapters/audio'
import type { BytePlusAudioResult } from '../src/adapters/audio'

const BASE_URL = 'https://ark.test/api/v3'
const MODEL = 'dola-seed-audio-1-5-261128'

const RESPONSE = {
  id: 'req-1',
  model: MODEL,
  output_format: 'mp3',
  audio_config: { sample_rate: 44100 },
  content: { audios: [{ url: 'https://cdn.test/a.mp3' }] },
  usage: { duration_ms: 5000, final_duration_ms: 5200 },
}

function audioFetch(body: unknown = RESPONSE, status = 200) {
  return vi.fn<typeof fetch>().mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
}

function adapterWith(fetchImpl: typeof fetch) {
  return createBytePlusAudio(MODEL, 'ark-key', {
    baseURL: BASE_URL,
    fetch: fetchImpl,
  })
}

function sentRequest(fetchMock: ReturnType<typeof audioFetch>) {
  const [url, init] = fetchMock.mock.calls[0] ?? []
  return {
    url: String(url),
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  }
}

describe('BytePlusAudioAdapter', () => {
  it('posts the prompt to /contents/generations with the Ark key', async () => {
    const fetchMock = audioFetch()
    const result = await generateAudio({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      prompt: 'A calm voice says hello.',
      modelOptions: { output_format: 'mp3', watermark: true },
    })

    const { url, headers, body } = sentRequest(fetchMock)
    expect(url).toBe(`${BASE_URL}/contents/generations`)
    expect(headers.get('Authorization')).toBe('Bearer ark-key')
    expect(body).toEqual({
      model: MODEL,
      content: [{ type: 'text', text: 'A calm voice says hello.' }],
      output_format: 'mp3',
      watermark: true,
    })

    // The audio stays a URL. `final_duration_ms` is the delivered length.
    expect(result.audio).toEqual({
      url: 'https://cdn.test/a.mp3',
      contentType: 'audio/mpeg',
      duration: 5.2,
    })
    expect(result.id).toBe('req-1')
    // `duration_ms` is the billed length.
    expect(result.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      billed: { quantity: 5, unit: 'seconds' },
    })
  })

  it('appends modelOptions.content after the text part', async () => {
    const fetchMock = audioFetch()
    await generateAudio({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      prompt: 'Use the voice from the reference.',
      modelOptions: {
        content: [
          {
            type: 'audio_url',
            audio_url: { url: 'speaker://some_voice' },
            role: 'reference_audio',
          },
        ],
      },
    })

    expect(sentRequest(fetchMock).body.content).toEqual([
      { type: 'text', text: 'Use the voice from the reference.' },
      {
        type: 'audio_url',
        audio_url: { url: 'speaker://some_voice' },
        role: 'reference_audio',
      },
    ])
  })

  it('sends no text part for dubbing and returns every artifact', async () => {
    const content = {
      audios: [{ url: 'https://cdn.test/dub.wav' }],
      subtitles: [{ format: 'srt', url: 'https://cdn.test/dub.srt' }],
      video_url: 'https://cdn.test/dub.mp4',
    }
    const fetchMock = audioFetch({ content })
    const result: BytePlusAudioResult = await generateAudio({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      prompt: '',
      modelOptions: {
        content: [
          {
            type: 'video_url',
            video_url: { url: 'https://x/in.mp4' },
            role: 'dubbing_video',
          },
        ],
        dubbing_config: { target_language: 'ja' },
        include: ['video_url', 'subtitles.srt'],
      },
    })

    const { body } = sentRequest(fetchMock)
    expect(body.content).toHaveLength(1)
    expect(body.dubbing_config).toEqual({ target_language: 'ja' })
    expect(result.content).toEqual(content)
    // No format came back, so the documented default applies.
    expect(result.audio.contentType).toBe('audio/wav')
  })

  it('throws the Ark error of a failed response', async () => {
    const fetchMock = audioFetch(
      { error: { code: 'ModelNotOpen', message: 'not activated' } },
      404,
    )
    await expect(
      generateAudio({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        prompt: 'hi',
      }),
    ).rejects.toThrow(/audio generation failed \(404 ModelNotOpen\)/)
  })

  it('throws on an error object inside a 200, and on a 200 with no audio', async () => {
    await expect(
      generateAudio({
        threadId: 'thread-1',
        adapter: adapterWith(
          audioFetch({ error: { code: 'Sensitive', message: 'blocked' } }),
        ),
        prompt: 'hi',
      }),
    ).rejects.toThrow(/200 Sensitive\): blocked/)

    await expect(
      generateAudio({
        threadId: 'thread-1',
        adapter: adapterWith(audioFetch({ content: { audios: [] } })),
        prompt: 'hi',
      }),
    ).rejects.toThrow(/returned no audio/)
  })
})
