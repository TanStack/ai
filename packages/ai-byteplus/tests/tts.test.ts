import { describe, expect, it, vi } from 'vitest'
import { generateSpeech } from '@tanstack/ai'
import {
  BYTEPLUS_TTS_MAX_OUTPUT_SECONDS,
  BYTEPLUS_TTS_MAX_REFERENCES,
  BytePlusTTSAdapter,
  createBytePlusSpeech,
  toDurationSeconds,
  toSpeechRate,
} from '../src/adapters/tts'
import type { Logger } from '@tanstack/ai'
import type { BytePlusTTSResult } from '../src/audio/tts-provider-options'

const BASE_URL = 'https://voice.test'

/**
 * Captures what the adapter routes through `logger.warn`. Passed as
 * `debug: { logger }`, which turns every category on — including the `errors`
 * category that gates `warn`.
 */
function captureLogger(): Logger & { warnings: Array<string> } {
  const warnings: Array<string> = []
  return {
    warnings,
    debug: () => {},
    info: () => {},
    warn: (message: string) => {
      warnings.push(message)
    },
    error: () => {},
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

// A fresh `Response` per call — a `Response` body can only be read once, so a
// shared instance breaks any test that fetches twice.
function ttsFetch(
  body: unknown = { audio: 'QUJD', duration: 1.5 },
  status = 200,
) {
  return vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(jsonResponse(body, status)))
}

function adapterWith(
  fetchImpl: typeof fetch,
  defaultHeaders?: Record<string, string>,
) {
  return new BytePlusTTSAdapter('seed-audio-1.0', {
    apiKey: 'voice-key',
    baseURL: BASE_URL,
    fetch: fetchImpl,
    ...(defaultHeaders && { defaultHeaders }),
  })
}

function lastRequest(fetchMock: ReturnType<typeof ttsFetch>) {
  const call = fetchMock.mock.calls.at(-1)
  if (!call) throw new Error('fetch was not called')
  const [url, init] = call
  return {
    url: String(url),
    init: init as RequestInit,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  }
}

describe('BytePlusTTSAdapter', () => {
  it('posts to /api/v3/tts/create with the Seed Speech key and default speaker', async () => {
    const fetchMock = ttsFetch()
    const result: BytePlusTTSResult = await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      text: 'welcome to the guitar store',
    })

    const { url, init, headers, body } = lastRequest(fetchMock)
    expect(url).toBe(`${BASE_URL}/api/v3/tts/create`)
    expect(init.method).toBe('POST')
    expect(headers.get('x-api-key')).toBe('voice-key')
    expect(headers.get('content-type')).toBe('application/json')
    // Seed Speech uses X-Api-Key, never an Ark-style bearer token.
    expect(headers.get('authorization')).toBeNull()

    // `text_prompt` (not `text`) and the voice inside `references` are both
    // load-bearing: a top-level `speaker` is silently ignored by the server,
    // and `text` belongs to the /tts/unidirectional endpoint.
    expect(body).toEqual({
      model: 'seed-audio-1.0',
      text_prompt: 'welcome to the guitar store',
      references: [{ speaker: 'en_female_stokie_uranus_bigtts' }],
      audio_config: { format: 'mp3', sample_rate: 24000 },
    })
    expect(body.speaker).toBeUndefined()

    expect(result.model).toBe('seed-audio-1.0')
    expect(result.audio).toBe('QUJD')
    expect(result.format).toBe('mp3')
    expect(result.contentType).toBe('audio/mpeg')
    expect(result.duration).toBe(1.5)
    expect(result.id).toMatch(/^byteplus-/)
  })

  it('sends a per-request X-Api-Request-Id', async () => {
    const fetchMock = ttsFetch()
    await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      text: 'hi',
    })
    const first = lastRequest(fetchMock).headers.get('x-api-request-id')
    expect(first).toBeTruthy()

    await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      text: 'hi',
    })
    expect(lastRequest(fetchMock).headers.get('x-api-request-id')).not.toBe(
      first,
    )
  })

  it('sends TTSOptions.voice as speaker and lets modelOptions.speaker win', async () => {
    // Deliberately synthetic ids — the adapter passes `speaker` through
    // verbatim, and inventing plausible-looking BytePlus voice ids in a test
    // is how they end up copied into docs as if they were real.
    const fetchMock = ttsFetch()
    await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      text: 'hi',
      voice: 'test-voice-from-options',
    })
    expect(lastRequest(fetchMock).body.references).toEqual([
      { speaker: 'test-voice-from-options' },
    ])

    await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      text: 'hi',
      voice: 'test-voice-from-options',
      modelOptions: { speaker: 'test-voice-from-model-options' },
    })
    expect(lastRequest(fetchMock).body.references).toEqual([
      { speaker: 'test-voice-from-model-options' },
    ])
  })

  it('lets an explicit references array replace the speaker entry', async () => {
    const fetchMock = ttsFetch()
    await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      text: 'say it like @Audio1',
      voice: 'test-voice-from-options',
      modelOptions: {
        references: [{ audio_url: 'https://example.com/clip.wav' }],
      },
    })
    expect(lastRequest(fetchMock).body.references).toEqual([
      { audio_url: 'https://example.com/clip.wav' },
    ])
  })

  // The endpoint takes an object here, not the boolean the field looked like.
  describe('watermark', () => {
    it('normalizes `true` to the audible marker', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        modelOptions: { watermark: true },
      })
      expect(lastRequest(fetchMock).body.watermark).toEqual({
        aigc_watermark: true,
      })
    })

    it('normalizes `false` to the audible marker off', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        modelOptions: { watermark: false },
      })
      expect(lastRequest(fetchMock).body.watermark).toEqual({
        aigc_watermark: false,
      })
    })

    it('forwards an explicit config unchanged', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        modelOptions: {
          watermark: {
            aigc_metadata: { enable: true, content_producer: 'guitar-store' },
          },
        },
      })
      expect(lastRequest(fetchMock).body.watermark).toEqual({
        aigc_metadata: { enable: true, content_producer: 'guitar-store' },
      })
    })

    it('omits watermark when unset', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(lastRequest(fetchMock).body).not.toHaveProperty('watermark')
    })
  })

  describe('format mapping', () => {
    it.each([
      ['mp3', 'mp3', 'audio/mpeg'],
      ['wav', 'wav', 'audio/wav'],
      ['pcm', 'pcm', 'audio/L16;rate=24000'],
      ['opus', 'ogg_opus', 'audio/ogg;codecs=opus'],
    ] as const)('maps %s to %s', async (requested, wireFormat, contentType) => {
      const fetchMock = ttsFetch()
      const result = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        format: requested,
      })
      expect(lastRequest(fetchMock).body.audio_config.format).toBe(wireFormat)
      expect(result.format).toBe(wireFormat)
      expect(result.contentType).toBe(contentType)
    })

    it.each(['aac', 'flac'] as const)(
      'falls back to mp3 for unsupported format %s and warns',
      async (requested) => {
        const fetchMock = ttsFetch()
        const logger = captureLogger()
        const result = await generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          format: requested,
          debug: { logger },
        })
        expect(lastRequest(fetchMock).body.audio_config.format).toBe('mp3')
        expect(result.format).toBe('mp3')
        expect(
          logger.warnings.some(
            (w) => w.includes(requested) && w.includes('falling back to mp3'),
          ),
        ).toBe(true)
      },
    )

    it('lets modelOptions.format override the generic format', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        format: 'mp3',
        modelOptions: { format: 'ogg_opus' },
      })
      expect(lastRequest(fetchMock).body.audio_config.format).toBe('ogg_opus')
    })

    it('reports the caller sample rate in the pcm content type', async () => {
      const fetchMock = ttsFetch()
      const result = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        format: 'pcm',
        modelOptions: { sample_rate: 48000 },
      })
      expect(lastRequest(fetchMock).body.audio_config.sample_rate).toBe(48000)
      expect(result.contentType).toBe('audio/L16;rate=48000')
    })

    it('always sends an explicit sample_rate rather than trusting the server default', async () => {
      // The documented default (40000) is not a value the endpoint accepts,
      // so omitting the field is never safe.
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(lastRequest(fetchMock).body.audio_config.sample_rate).toBe(24000)
    })
  })

  describe('speed → speech_rate', () => {
    it.each([
      [0.25, -50],
      [0.5, -50],
      [0.75, -25],
      [1, 0],
      [1.5, 50],
      [2, 100],
      [4, 100],
    ])('maps speed %s to speech_rate %s', (speed, expected) => {
      expect(toSpeechRate(speed)).toBe(expected)
    })

    it('rejects a NaN speed instead of sending speech_rate as null', () => {
      expect(() => toSpeechRate(Number.NaN)).toThrow(
        'BytePlus speech speed must be a number (received NaN)',
      )
    })

    it('still clamps an infinite speed to the documented maximum', () => {
      expect(toSpeechRate(Number.POSITIVE_INFINITY)).toBe(100)
    })

    it('rejects a NaN speed on the request path', async () => {
      const fetchMock = ttsFetch()
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          speed: Number.NaN,
        }),
      ).rejects.toThrow('BytePlus speech speed must be a number')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('rejects an explicit NaN speech_rate', async () => {
      const fetchMock = ttsFetch()
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          modelOptions: { speech_rate: Number.NaN },
        }),
      ).rejects.toThrow('BytePlus speech_rate must be a number')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('forwards the derived speech_rate on the request', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        speed: 1.25,
      })
      expect(lastRequest(fetchMock).body.audio_config.speech_rate).toBe(25)
    })

    it('omits speech_rate when no speed is given', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(
        lastRequest(fetchMock).body.audio_config.speech_rate,
      ).toBeUndefined()
    })

    it('warns when the speed clamps outside the documented 0.5×–2× range', async () => {
      const logger = captureLogger()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(ttsFetch()),
        text: 'hi',
        speed: 4,
        debug: { logger },
      })
      expect(
        logger.warnings.some(
          (w) => w.includes('4×') && w.includes('clamping speech_rate'),
        ),
      ).toBe(true)
    })

    it('does not warn for a speed inside the documented range', async () => {
      const logger = captureLogger()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(ttsFetch()),
        text: 'hi',
        speed: 1.5,
        debug: { logger },
      })
      expect(logger.warnings).toHaveLength(0)
    })

    it('lets an explicit modelOptions.speech_rate win over speed', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        speed: 2,
        modelOptions: { speech_rate: -10 },
      })
      expect(lastRequest(fetchMock).body.audio_config.speech_rate).toBe(-10)
    })
  })

  it('forwards pitch, loudness and subtitle options inside audio_config', async () => {
    const subtitle = {
      sentences: [{ text: 'hi', start_time: 0, end_time: 200 }],
      words: [{ text: 'hi', start_time: 0, end_time: 200 }],
    }
    const fetchMock = ttsFetch({
      audio: 'QUJD',
      duration: 2,
      original_duration: 2,
      url: 'https://voice.test/out.mp3',
      subtitle,
    })
    const result: BytePlusTTSResult = await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock),
      text: 'hi',
      modelOptions: {
        pitch_rate: -3,
        loudness_rate: 20,
        enable_subtitle: true,
      },
    })

    const { body } = lastRequest(fetchMock)
    expect(body.audio_config.pitch_rate).toBe(-3)
    expect(body.audio_config.loudness_rate).toBe(20)
    // enable_subtitle is the sixth member of audio_config, not a top-level
    // field — at the top level the server ignores it.
    expect(body.audio_config.enable_subtitle).toBe(true)
    expect(body.enable_subtitle).toBeUndefined()

    // Subtitle timings stay in milliseconds while the durations are seconds.
    expect(result.subtitle).toEqual(subtitle)
    expect(result.url).toBe('https://voice.test/out.mp3')
  })

  describe('durations', () => {
    it('reports duration and original_duration as seconds', async () => {
      const fetchMock = ttsFetch({
        audio: 'QUJD',
        duration: 12.5,
        original_duration: 10,
      })
      const result: BytePlusTTSResult = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(result.duration).toBe(12.5)
      expect(result.originalDuration).toBe(10)
    })

    it('passes a slowed clip longer than the 120s cap straight through', async () => {
      // A 120s (billed) clip at speech_rate -50 plays for 240s. Rescaling it
      // as if it were milliseconds — which an earlier heuristic did — would
      // corrupt it to 0.24s.
      const fetchMock = ttsFetch({
        audio: 'QUJD',
        duration: BYTEPLUS_TTS_MAX_OUTPUT_SECONDS * 2,
        original_duration: BYTEPLUS_TTS_MAX_OUTPUT_SECONDS,
      })
      const result: BytePlusTTSResult = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        speed: 0.5,
      })
      expect(result.duration).toBe(240)
      expect(result.originalDuration).toBe(BYTEPLUS_TTS_MAX_OUTPUT_SECONDS)
    })

    it.each([
      [12.5, 12.5],
      [BYTEPLUS_TTS_MAX_OUTPUT_SECONDS + 1, 121],
      [0, undefined],
      [-5, undefined],
      [Number.NaN, undefined],
      [undefined, undefined],
    ])('toDurationSeconds(%s) is %s', (raw, expected) => {
      expect(toDurationSeconds(raw)).toBe(expected)
    })

    it('coerces string durations and drops unusable ones', async () => {
      const stringDuration = ttsFetch({ audio: 'QUJD', duration: '3.2' })
      expect(
        (
          await generateSpeech({
            threadId: 'thread-1',
            adapter: adapterWith(stringDuration),
            text: 'hi',
          })
        ).duration,
      ).toBe(3.2)

      const missing = ttsFetch({ audio: 'QUJD' })
      expect(
        (
          await generateSpeech({
            threadId: 'thread-1',
            adapter: adapterWith(missing),
            text: 'hi',
          })
        ).duration,
      ).toBeUndefined()
    })
  })

  describe('dialogue turns', () => {
    it('maps turns to references and a role-structured text_prompt', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        turns: [
          { text: 'Knock knock.', voice: 'test-voice-a' },
          { text: 'Who is there?', voice: 'test-voice-b' },
          { text: 'Seed.', voice: 'test-voice-a' },
        ],
      })

      const { body } = lastRequest(fetchMock)
      // One reference per distinct voice, in first-appearance order, and each
      // line cites its voice by that 1-based position.
      expect(body.references).toEqual([
        { speaker: 'test-voice-a' },
        { speaker: 'test-voice-b' },
      ])
      expect(body.text_prompt).toBe(
        '@Audio1: Knock knock.\n@Audio2: Who is there?\n@Audio1: Seed.',
      )
    })

    it('rejects more distinct voices than references allows', async () => {
      const fetchMock = ttsFetch()
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          turns: [
            { text: 'a', voice: 'v1' },
            { text: 'b', voice: 'v2' },
            { text: 'c', voice: 'v3' },
            { text: 'd', voice: 'v4' },
          ],
        }),
      ).rejects.toThrow(
        `byteplus accepts at most ${BYTEPLUS_TTS_MAX_REFERENCES} distinct voices per request; received 4.`,
      )
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('lets modelOptions.references override the turn-derived ones', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        turns: [{ text: 'hi', voice: 'test-voice-a' }],
        modelOptions: { references: [{ audio_url: 'https://example.test/a' }] },
      })

      const { body } = lastRequest(fetchMock)
      expect(body.references).toEqual([{ audio_url: 'https://example.test/a' }])
      // The prompt still carries the markers — they address references
      // positionally, so a caller-supplied array lines up with them.
      expect(body.text_prompt).toBe('@Audio1: hi')
    })
  })

  describe('timestamps', () => {
    const SUBTITLE = {
      text: 'hi there',
      sentences: [{ text: 'hi there', start_time: 0, end_time: 1200 }],
      words: [
        { text: 'hi', start_time: 0, end_time: 400 },
        { text: 'there', start_time: 400, end_time: 1200 },
      ],
    }

    it('sets audio_config.enable_subtitle', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi there',
        timestamps: true,
      })
      expect(lastRequest(fetchMock).body.audio_config.enable_subtitle).toBe(
        true,
      )
    })

    it('is off unless asked for', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(
        lastRequest(fetchMock).body.audio_config.enable_subtitle,
      ).toBeUndefined()
    })

    it('lets an explicit modelOptions.enable_subtitle:false win', async () => {
      const fetchMock = ttsFetch()
      await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        timestamps: true,
        modelOptions: { enable_subtitle: false },
      })
      expect(lastRequest(fetchMock).body.audio_config.enable_subtitle).toBe(
        false,
      )
    })

    it('maps words to alignment and sentences to segments, in seconds', async () => {
      const fetchMock = ttsFetch({
        audio: 'QUJD',
        duration: 1.2,
        subtitle: SUBTITLE,
      })
      const result: BytePlusTTSResult = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi there',
        timestamps: true,
      })

      // Subtitle times are milliseconds on a response whose `duration` is
      // seconds — the adapter is the only place that conversion happens.
      expect(result.alignment).toEqual({
        unit: 'word',
        texts: ['hi', 'there'],
        startSeconds: [0, 0.4],
        endSeconds: [0.4, 1.2],
      })
      expect(result.segments).toEqual([
        { startSeconds: 0, endSeconds: 1.2, text: 'hi there' },
      ])
      // The raw block stays put for callers already reading it.
      expect(result.subtitle).toEqual(SUBTITLE)
    })

    it('drops subtitle entries that carry no timings', async () => {
      const fetchMock = ttsFetch({
        audio: 'QUJD',
        subtitle: { words: [{ text: 'hi' }], sentences: [] },
      })
      const result: BytePlusTTSResult = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        timestamps: true,
      })
      expect(result.alignment).toBeUndefined()
      expect(result.segments).toBeUndefined()
    })

    it('returns no alignment when the response has no subtitle', async () => {
      const fetchMock = ttsFetch()
      const result: BytePlusTTSResult = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
        timestamps: true,
      })
      expect(result.alignment).toBeUndefined()
      expect(result.segments).toBeUndefined()
    })
  })

  describe('errors', () => {
    it('surfaces the numeric Seed Speech error envelope on a 401', async () => {
      const fetchMock = ttsFetch(
        { code: 45000010, message: 'Invalid X-Api-Key' },
        401,
      )
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          debug: false,
        }),
      ).rejects.toThrow(
        'BytePlus Seed Speech text-to-speech failed (401 45000010): Invalid X-Api-Key',
      )
    })

    it('rejects a 200 carrying a non-zero code even when audio is present', async () => {
      const fetchMock = ttsFetch({
        code: 45000010,
        message: 'Invalid X-Api-Key',
        audio: 'QUJD',
        duration: 1.5,
      })
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          debug: false,
        }),
      ).rejects.toThrow(
        'BytePlus Seed Speech text-to-speech failed (200 45000010): Invalid X-Api-Key',
      )
    })

    it('accepts a 200 that reports code 0', async () => {
      const fetchMock = ttsFetch({ code: 0, audio: 'QUJD', duration: 1.5 })
      const result = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(result.audio).toBe('QUJD')
    })

    // Only the *error* envelope was verified live; the success envelope is
    // docs-derived. A string-typed code must not slip through as success —
    // `readStringField` already renders both forms in the error message, so
    // requiring a number here would have returned a failed 200 as valid audio.
    it('rejects a 200 whose non-zero code arrives as a string', async () => {
      const fetchMock = ttsFetch({
        code: '45000010',
        message: 'Invalid X-Api-Key',
        audio: 'QUJD',
        duration: 1.5,
      })
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          debug: false,
        }),
      ).rejects.toThrow(/45000010/)
    })

    it('accepts a 200 whose success code arrives as the string "0"', async () => {
      const fetchMock = ttsFetch({ code: '0', audio: 'QUJD', duration: 1.5 })
      const result = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(result.audio).toBe('QUJD')
    })

    it('accepts a 200 that omits code entirely', async () => {
      const fetchMock = ttsFetch({ audio: 'QUJD', duration: 1.5 })
      const result = await generateSpeech({
        threadId: 'thread-1',
        adapter: adapterWith(fetchMock),
        text: 'hi',
      })
      expect(result.audio).toBe('QUJD')
    })

    // An empty string is a *well-formed* success envelope carrying nothing to
    // play, so it needs its own message — reusing the envelope-error phrasing
    // ("failed (200)") gives no hint that the adapter is the one rejecting it.
    it('rejects a success envelope whose audio is an empty string', async () => {
      const fetchMock = ttsFetch({ code: 0, audio: '', duration: 1.5 })
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          debug: false,
        }),
      ).rejects.toThrow(/success response with no audio/)
    })

    it('fails when a 200 response carries no audio', async () => {
      const fetchMock = ttsFetch({ code: 45000151, message: 'Quota exceeded' })
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          debug: false,
        }),
      ).rejects.toThrow(
        'BytePlus Seed Speech text-to-speech failed (200 45000151): Quota exceeded',
      )
    })

    it('keeps non-JSON error bodies diagnosable', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response('<html>502</html>', { status: 502 }))
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: adapterWith(fetchMock),
          text: 'hi',
          debug: false,
        }),
      ).rejects.toThrow('<html>502</html>')
    })
  })

  it('merges configured default headers into the request', async () => {
    const fetchMock = ttsFetch()
    await generateSpeech({
      threadId: 'thread-1',
      adapter: adapterWith(fetchMock, { 'X-Test-Id': 'abc' }),
      text: 'hi',
    })
    expect(lastRequest(fetchMock).headers.get('x-test-id')).toBe('abc')
  })

  it('createBytePlusSpeech wires the explicit key through', async () => {
    const fetchMock = ttsFetch()
    const adapter = createBytePlusSpeech('seed-audio-1.0', 'explicit-key', {
      baseURL: BASE_URL,
      fetch: fetchMock,
    })
    await generateSpeech({ threadId: 'thread-1', adapter, text: 'hi' })
    expect(lastRequest(fetchMock).headers.get('x-api-key')).toBe('explicit-key')
  })
})

describe('BytePlusTTSAdapter with dola-seed-tts-3.0', () => {
  function jsonl(...events: Array<unknown>): string {
    return events.map((event) => JSON.stringify(event)).join('\n') + '\n'
  }

  // 'AB' and 'CD', each with its own padding: the chunks must be decoded one
  // by one, not joined as text.
  const STREAM = jsonl(
    { event: 'ready', session_id: 's-1' },
    { event: 'audio', audio: 'QUI=' },
    {
      event: 'alignment',
      text: 'hi there',
      words: [
        { word: 'hi', startTime: 0, endTime: 0.2 },
        { word: 'there', startTime: 0.25, endTime: 0.6 },
      ],
    },
    { event: 'audio', audio: 'Q0Q=' },
    { event: 'final', is_final: true },
  )

  function tts3Fetch(body: string = STREAM, status = 200) {
    return vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response(body, { status })))
  }

  function tts3Adapter(fetchImpl: typeof fetch) {
    return createBytePlusSpeech('dola-seed-tts-3.0', 'voice-key', {
      baseURL: BASE_URL,
      fetch: fetchImpl,
    })
  }

  it('posts to the voice path and joins the audio chunks', async () => {
    const fetchMock = tts3Fetch()
    const result = await generateSpeech({
      threadId: 'thread-1',
      adapter: tts3Adapter(fetchMock),
      text: '[happy] hi there',
      timestamps: true,
    })

    const { url, headers, body } = lastRequest(fetchMock)
    expect(url).toBe(
      `${BASE_URL}/api/v3/text-to-speech/multi_female_stokie_v3_uranus_bigtts/streaming`,
    )
    expect(headers.get('X-Api-Key')).toBe('voice-key')
    expect(body).toEqual({
      text: '[happy] hi there',
      model_id: 'dola-seed-tts-3.0',
      output_format: { format: 'mp3', sample_rate: 24000 },
      enable_subtitle: true,
    })

    expect(result.audio).toBe('QUJDRA==')
    expect(result.contentType).toBe('audio/mpeg')
    // TTS 3.0 timings are already seconds.
    expect(result.alignment).toEqual({
      unit: 'word',
      texts: ['hi', 'there'],
      startSeconds: [0, 0.25],
      endSeconds: [0.2, 0.6],
    })
    expect(result.segments).toEqual([
      { startSeconds: 0, endSeconds: 0.6, text: 'hi there' },
    ])
  })

  it('maps voice, speed and format, and lets modelOptions win', async () => {
    const logger = captureLogger()
    const fetchMock = tts3Fetch()
    await generateSpeech({
      threadId: 'thread-1',
      adapter: tts3Adapter(fetchMock),
      text: 'ignored',
      voice: 'not/this one',
      speed: 3,
      format: 'wav',
      debug: { logger },
      modelOptions: {
        voice_id: 'my voice/1',
        ssml: '<speak>hi</speak>',
        language_code: 'en',
        bit_rate: 160000,
        voice_settings: { pitch: 2 },
      },
    })

    const { url, body } = lastRequest(fetchMock)
    expect(url).toContain('/text-to-speech/my%20voice%2F1/streaming')
    expect(body).toEqual({
      ssml: '<speak>hi</speak>',
      model_id: 'dola-seed-tts-3.0',
      language_code: 'en',
      output_format: { format: 'mp3', sample_rate: 24000, bit_rate: 160000 },
      voice_settings: { pitch: 2, speed: 2 },
    })
    expect(logger.warnings.join('\n')).toMatch(/does not support wav/)
    expect(logger.warnings.join('\n')).toMatch(/clamping to 2/)
  })

  it('rejects a NaN speed instead of sending speed as null', async () => {
    const fetchMock = tts3Fetch()
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter: tts3Adapter(fetchMock),
        text: 'hi',
        speed: Number.NaN,
      }),
    ).rejects.toThrow('BytePlus speech speed must be a number')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an explicit NaN voice_settings.speed', async () => {
    const fetchMock = tts3Fetch()
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter: tts3Adapter(fetchMock),
        text: 'hi',
        modelOptions: { voice_settings: { speed: Number.NaN } },
      }),
    ).rejects.toThrow('BytePlus voice_settings.speed must be a number')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('pins ogg_opus to 48000 Hz', async () => {
    const fetchMock = tts3Fetch()
    await generateSpeech({
      threadId: 'thread-1',
      adapter: tts3Adapter(fetchMock),
      text: 'hi',
      format: 'opus',
      modelOptions: { sample_rate: 16000 },
    })
    expect(lastRequest(fetchMock).body.output_format).toEqual({
      format: 'ogg_opus',
      sample_rate: 48000,
    })
  })

  it('reports the nested error of a failed response', async () => {
    const fetchMock = tts3Fetch(
      JSON.stringify({
        event: 'error',
        error: { type: 'not_found', code: 'voice_not_found', message: 'nope' },
      }),
      404,
    )
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter: tts3Adapter(fetchMock),
        text: 'hi',
      }),
    ).rejects.toThrow(/failed \(404 voice_not_found\): nope/)
  })

  it('throws on an error event inside a 200 stream, and skips a broken line', async () => {
    const broken = tts3Fetch(
      `not json\n${jsonl({ event: 'audio', audio: 'QUI=' }, { event: 'final' })}`,
    )
    const ok = await generateSpeech({
      threadId: 'thread-1',
      adapter: tts3Adapter(broken),
      text: 'hi',
    })
    expect(ok.audio).toBe('QUI=')

    const failing = tts3Fetch(
      jsonl(
        { event: 'audio', audio: 'QUI=' },
        { event: 'error', error: { code: 'internal_error', message: 'boom' } },
      ),
    )
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter: tts3Adapter(failing),
        text: 'hi',
      }),
    ).rejects.toThrow(/internal_error\): boom/)
  })

  it('throws when the stream ends before its final event', async () => {
    const cut = tts3Fetch(jsonl({ event: 'audio', audio: 'QUI=' }))
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter: tts3Adapter(cut),
        text: 'hi',
      }),
    ).rejects.toThrow(/ended before its final event/)
  })

  it('has no dialogue endpoint, so turns are rejected', async () => {
    const fetchMock = tts3Fetch()
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter: tts3Adapter(fetchMock),
        turns: [
          { voice: 'a', text: 'hi' },
          { voice: 'b', text: 'hello' },
        ],
      }),
    ).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
