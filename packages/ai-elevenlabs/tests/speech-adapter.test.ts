import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TTSOptions } from '@tanstack/ai'

const convertMock = vi.fn()
const convertWithTimestampsMock = vi.fn()
const dialogueConvertMock = vi.fn()
const dialogueConvertWithTimestampsMock = vi.fn()
const getAllVoicesMock = vi.fn()

// The adapters build their client with `createElevenLabsClient`.
vi.mock('../src/client', () => ({
  createElevenLabsClient: () => ({
    textToSpeech: {
      convert: convertMock,
      convertWithTimestamps: convertWithTimestampsMock,
    },
    textToDialogue: {
      convert: dialogueConvertMock,
      convertWithTimestamps: dialogueConvertWithTimestampsMock,
    },
    voices: { getAll: getAllVoicesMock },
  }),
}))

import {
  elevenlabsSpeech,
  type ElevenLabsSpeechProviderOptions,
} from '../src/adapters/speech'

function makeLogger() {
  return {
    request: vi.fn(),
    response: vi.fn(),
    provider: vi.fn(),
    errors: vi.fn(),
  } as unknown as TTSOptions['logger']
}

function makeStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

describe('elevenlabsSpeech adapter', () => {
  beforeEach(() => {
    convertMock.mockReset()
    convertWithTimestampsMock.mockReset()
    dialogueConvertMock.mockReset()
    dialogueConvertWithTimestampsMock.mockReset()
  })

  it('forwards text + modelId + voiceId to the SDK and returns base64', async () => {
    convertMock.mockResolvedValue(makeStream(new Uint8Array([1, 2, 3])))
    const adapter = elevenlabsSpeech('eleven_multilingual_v2', {
      apiKey: 'test-key',
    })

    const result = await adapter.generateSpeech({
      model: 'eleven_multilingual_v2',
      text: 'Hello there',
      voice: 'voice-1',
      logger: makeLogger(),
    })

    expect(convertMock).toHaveBeenCalledTimes(1)
    const [voiceId, body] = convertMock.mock.calls[0]!
    expect(voiceId).toBe('voice-1')
    expect(body).toMatchObject({
      text: 'Hello there',
      model_id: 'eleven_multilingual_v2',
    })
    expect(result).toMatchObject({
      model: 'eleven_multilingual_v2',
      audio: Buffer.from([1, 2, 3]).toString('base64'),
      format: 'mp3',
      contentType: 'audio/mpeg',
    })
    expect(result.id).toMatch(/^elevenlabs-/)
  })

  it('prefers options.voice over modelOptions.voiceId', async () => {
    convertMock.mockResolvedValue(makeStream(new Uint8Array()))
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

    await adapter.generateSpeech({
      model: 'eleven_v3',
      text: 'hi',
      voice: 'explicit-voice',
      modelOptions: { voiceId: 'fallback-voice' },
      logger: makeLogger(),
    })

    expect(convertMock.mock.calls[0]![0]).toBe('explicit-voice')
  })

  it('falls back to modelOptions.voiceId when options.voice is missing', async () => {
    convertMock.mockResolvedValue(makeStream(new Uint8Array()))
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

    await adapter.generateSpeech({
      model: 'eleven_v3',
      text: 'hi',
      modelOptions: { voiceId: 'fallback-voice' },
      logger: makeLogger(),
    })

    expect(convertMock.mock.calls[0]![0]).toBe('fallback-voice')
  })

  it('throws when no voice is provided', async () => {
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })
    const logger = makeLogger()

    await expect(
      adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'hi',
        logger,
      }),
    ).rejects.toThrow(/requires a voice/i)
    expect(logger.errors).toHaveBeenCalled()
  })

  it('translates TTSOptions.format to the closest ElevenLabs outputFormat', async () => {
    convertMock.mockResolvedValue(makeStream(new Uint8Array()))
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

    const result = await adapter.generateSpeech({
      model: 'eleven_v3',
      text: 'hi',
      voice: 'v',
      format: 'pcm',
      logger: makeLogger(),
    })

    expect(convertMock.mock.calls[0]![2].output_format).toBe('pcm_44100')
    expect(result.format).toBe('pcm')
    expect(result.contentType).toBe('audio/pcm')
  })

  it('merges voiceSettings and promotes options.speed', async () => {
    convertMock.mockResolvedValue(makeStream(new Uint8Array()))
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

    await adapter.generateSpeech({
      model: 'eleven_v3',
      text: 'hi',
      voice: 'v',
      speed: 1.25,
      modelOptions: {
        voiceSettings: { stability: 0.4, similarityBoost: 0.6 },
      },
      logger: makeLogger(),
    })

    expect(convertMock.mock.calls[0]![1].voice_settings).toEqual({
      stability: 0.4,
      similarity_boost: 0.6,
      speed: 1.25,
    })
  })

  it('wraps PCM samples in a 44.1 kHz, 16-bit mono WAV container', async () => {
    const samples = Buffer.from([0, 0, 255, 127, 0, 128, 255, 255])
    convertMock.mockResolvedValue(
      new ReadableStream({
        start(controller) {
          controller.enqueue(samples.subarray(0, 3))
          controller.enqueue(samples.subarray(3))
          controller.close()
        },
      }),
    )
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })
    const result = await adapter.generateSpeech({
      model: 'eleven_v3',
      text: 'hi',
      voice: 'v',
      format: 'wav',
      logger: makeLogger(),
    })

    expect(convertMock.mock.calls[0]![2].output_format).toBe('pcm_44100')
    expect(result).toMatchObject({ format: 'wav', contentType: 'audio/wav' })
    const wav = Buffer.from(result.audio, 'base64')
    expect(wav.length).toBe(44 + samples.length)
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8)
    expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ')
    expect(wav.readUInt32LE(16)).toBe(16)
    expect(wav.readUInt16LE(20)).toBe(1)
    expect(wav.readUInt16LE(22)).toBe(1)
    expect(wav.readUInt32LE(24)).toBe(44100)
    expect(wav.readUInt32LE(28)).toBe(88200)
    expect(wav.readUInt16LE(32)).toBe(2)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.toString('ascii', 36, 40)).toBe('data')
    expect(wav.readUInt32LE(40)).toBe(samples.length)
    expect(wav.subarray(44)).toEqual(samples)
  })

  it.each(['aac', 'flac'] as const)(
    'rejects %s before calling the SDK',
    async (format) => {
      convertMock.mockResolvedValue(
        makeStream(new Uint8Array([255, 251, 144, 0])),
      )
      const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })
      await expect(
        adapter.generateSpeech({
          model: 'eleven_v3',
          text: 'hi',
          voice: 'v',
          format,
          logger: makeLogger(),
        }),
      ).rejects.toThrow(
        `ElevenLabs TTS does not support format '${format}'. Use mp3, pcm, opus, or wav.`,
      )
      expect(convertMock).not.toHaveBeenCalled()
    },
  )

  it.each(['wav', 'aac', 'flac'] as const)(
    'keeps explicit outputFormat precedence over %s',
    async (format) => {
      const bytes = new Uint8Array([1, 2, 3])
      convertMock.mockResolvedValue(makeStream(bytes))
      const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })
      const result = await adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'hi',
        voice: 'v',
        format,
        modelOptions: { outputFormat: 'mp3_22050_32' },
        logger: makeLogger(),
      })
      expect(convertMock.mock.calls[0]![2].output_format).toBe('mp3_22050_32')
      expect(result).toMatchObject({
        format: 'mp3',
        contentType: 'audio/mpeg',
        audio: Buffer.from(bytes).toString('base64'),
      })
    },
  )

  it('reports SDK errors through logger.errors', async () => {
    convertMock.mockRejectedValue(new Error('boom'))
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })
    const logger = makeLogger()

    await expect(
      adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'hi',
        voice: 'v',
        logger,
      }),
    ).rejects.toThrow('boom')
    expect(logger.errors).toHaveBeenCalledWith(
      'elevenlabs.generateSpeech fatal',
      expect.objectContaining({ source: 'elevenlabs.generateSpeech' }),
    )
  })

  describe('endpoint branching', () => {
    const TURNS = [
      { text: 'Knock knock', voice: 'voice-a' },
      { text: 'Who is there?', voice: 'voice-b' },
    ]

    it('sends turns to textToDialogue.convert', async () => {
      dialogueConvertMock.mockResolvedValue(makeStream(new Uint8Array([7])))
      const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

      const result = await adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'Knock knock\nWho is there?',
        turns: TURNS,
        logger: makeLogger(),
      })

      expect(convertMock).not.toHaveBeenCalled()
      expect(dialogueConvertMock.mock.calls[0]![0]).toMatchObject({
        model_id: 'eleven_v3',
        inputs: [
          { text: 'Knock knock', voice_id: 'voice-a' },
          { text: 'Who is there?', voice_id: 'voice-b' },
        ],
      })
      expect(result.audio).toBe(Buffer.from([7]).toString('base64'))
    })

    it('sends turns + timestamps to textToDialogue.convertWithTimestamps and maps the timings', async () => {
      dialogueConvertWithTimestampsMock.mockResolvedValue({
        audioBase64: 'QUJD',
        alignment: {
          characters: ['h', 'i', '!'],
          characterStartTimesSeconds: [0, 0.1, 0.2],
          characterEndTimesSeconds: [0.1, 0.2, 0.3],
        },
        voiceSegments: [
          {
            voiceId: 'voice-a',
            startTimeSeconds: 0,
            endTimeSeconds: 0.2,
            characterStartIndex: 0,
            characterEndIndex: 2,
            dialogueInputIndex: 0,
          },
          {
            voiceId: 'voice-b',
            startTimeSeconds: 0.2,
            endTimeSeconds: 0.3,
            characterStartIndex: 2,
            characterEndIndex: 3,
            dialogueInputIndex: 1,
          },
        ],
      })
      const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

      const result = await adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'hi!',
        turns: TURNS,
        timestamps: true,
        logger: makeLogger(),
      })

      expect(dialogueConvertMock).not.toHaveBeenCalled()
      expect(result.audio).toBe('QUJD')
      expect(result.alignment).toEqual({
        unit: 'character',
        texts: ['h', 'i', '!'],
        startSeconds: [0, 0.1, 0.2],
        endSeconds: [0.1, 0.2, 0.3],
      })
      // `text` per segment is sliced out of the character array, so a caller
      // can label a turn without re-deriving the indices.
      expect(result.segments).toEqual([
        {
          startSeconds: 0,
          endSeconds: 0.2,
          turnIndex: 0,
          voice: 'voice-a',
          text: 'hi',
        },
        {
          startSeconds: 0.2,
          endSeconds: 0.3,
          turnIndex: 1,
          voice: 'voice-b',
          text: '!',
        },
      ])
    })

    it('sends a single voice + timestamps to textToSpeech.convertWithTimestamps', async () => {
      convertWithTimestampsMock.mockResolvedValue({
        audioBase64: 'QUJD',
        alignment: {
          characters: ['h', 'i'],
          characterStartTimesSeconds: [0, 0.1],
          characterEndTimesSeconds: [0.1, 0.2],
        },
      })
      const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

      const result = await adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'hi',
        voice: 'voice-a',
        timestamps: true,
        logger: makeLogger(),
      })

      expect(convertMock).not.toHaveBeenCalled()
      const [voiceId, body] = convertWithTimestampsMock.mock.calls[0]!
      expect(voiceId).toBe('voice-a')
      expect(body).toMatchObject({ text: 'hi', model_id: 'eleven_v3' })
      expect(result.alignment?.unit).toBe('character')
      // Only the dialogue endpoint reports voice segments.
      expect(result.segments).toBeUndefined()
    })

    it('wraps timestamped pcm in WAV when format is wav', async () => {
      convertWithTimestampsMock.mockResolvedValue({
        audioBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
      })
      const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

      const result = await adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'hi',
        voice: 'voice-a',
        format: 'wav',
        timestamps: true,
        logger: makeLogger(),
      })

      expect(convertWithTimestampsMock.mock.calls[0]![2].output_format).toBe(
        'pcm_44100',
      )
      const bytes = Buffer.from(result.audio, 'base64')
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
      expect([...bytes.subarray(44)]).toEqual([1, 2, 3, 4])
      expect(result.format).toBe('wav')
    })

    it('does not need a voice when turns carry their own', async () => {
      dialogueConvertMock.mockResolvedValue(makeStream(new Uint8Array()))
      const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

      await expect(
        adapter.generateSpeech({
          model: 'eleven_v3',
          text: 'Knock knock\nWho is there?',
          turns: TURNS,
          logger: makeLogger(),
        }),
      ).resolves.toBeDefined()
    })

    it('declares its dialogue and timestamp capabilities', () => {
      expect(
        elevenlabsSpeech('eleven_v3', { apiKey: 'k' }).capabilities,
      ).toEqual({ maxSpeakers: 10, timestamps: true })
    })
  })
})

describe('elevenlabsSpeech option validation', () => {
  beforeEach(() => {
    convertMock.mockReset()
    convertWithTimestampsMock.mockReset()
    dialogueConvertMock.mockReset()
    dialogueConvertWithTimestampsMock.mockReset()
  })

  function generate(
    modelOptions: ElevenLabsSpeechProviderOptions,
    speed?: number,
  ) {
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })
    return adapter.generateSpeech({
      model: 'eleven_v3',
      text: 'hi',
      voice: 'v',
      ...(speed !== undefined ? { speed } : {}),
      modelOptions,
      logger: makeLogger(),
    })
  }

  it('rejects a NaN stability instead of sending it as JSON null', async () => {
    await expect(
      generate({ voiceSettings: { stability: Number.NaN } }),
    ).rejects.toThrow(/voiceSettings\.stability.*between 0 and 1/)
    expect(convertMock).not.toHaveBeenCalled()
  })

  it('rejects out-of-range voice settings', async () => {
    await expect(
      generate({ voiceSettings: { similarityBoost: 1.5 } }),
    ).rejects.toThrow(/voiceSettings\.similarityBoost/)
    await expect(generate({ voiceSettings: { style: -0.1 } })).rejects.toThrow(
      /voiceSettings\.style/,
    )
    await expect(
      generate({ voiceSettings: { stability: Number.POSITIVE_INFINITY } }),
    ).rejects.toThrow(/voiceSettings\.stability/)
    expect(convertMock).not.toHaveBeenCalled()
  })

  it('rejects a non-finite or non-positive speed', async () => {
    await expect(generate({}, Number.NaN)).rejects.toThrow(/speed/)
    await expect(generate({ voiceSettings: { speed: 0 } })).rejects.toThrow(
      /voiceSettings\.speed/,
    )
    expect(convertMock).not.toHaveBeenCalled()
  })

  it('rejects a fractional or out-of-range seed', async () => {
    await expect(generate({ seed: 1.5 })).rejects.toThrow(/seed/)
    await expect(generate({ seed: -1 })).rejects.toThrow(/seed/)
    await expect(generate({ seed: 4294967296 })).rejects.toThrow(/seed/)
    expect(convertMock).not.toHaveBeenCalled()
  })

  it('rejects an out-of-range optimizeStreamingLatency', async () => {
    await expect(generate({ optimizeStreamingLatency: 5 })).rejects.toThrow(
      /optimizeStreamingLatency/,
    )
    await expect(generate({ optimizeStreamingLatency: 1.5 })).rejects.toThrow(
      /optimizeStreamingLatency/,
    )
    expect(convertMock).not.toHaveBeenCalled()
  })

  it('rejects more than three stitching request IDs', async () => {
    await expect(
      generate({ previousRequestIds: ['a', 'b', 'c', 'd'] }),
    ).rejects.toThrow(/previousRequestIds.*at most 3/)
    await expect(
      generate({ nextRequestIds: ['a', 'b', 'c', 'd'] }),
    ).rejects.toThrow(/nextRequestIds.*at most 3/)
    expect(convertMock).not.toHaveBeenCalled()
  })

  it('rejects a NaN stability on the dialogue endpoint too', async () => {
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })
    await expect(
      adapter.generateSpeech({
        model: 'eleven_v3',
        text: 'hi',
        turns: [{ text: 'hi', voice: 'v' }],
        modelOptions: { voiceSettings: { stability: Number.NaN } },
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/voiceSettings\.stability/)
    expect(dialogueConvertMock).not.toHaveBeenCalled()
  })

  it('accepts boundary values and forwards them', async () => {
    convertMock.mockResolvedValue(makeStream(new Uint8Array()))
    await generate({
      voiceSettings: {
        stability: 0,
        similarityBoost: 1,
        style: 0,
        useSpeakerBoost: false,
      },
      seed: 4294967295,
      optimizeStreamingLatency: 4,
      previousRequestIds: ['a', 'b', 'c'],
    })
    expect(convertMock).toHaveBeenCalledTimes(1)
    const body = convertMock.mock.calls[0]![1]
    expect(body.seed).toBe(4294967295)
    expect(body.voice_settings).toMatchObject({
      stability: 0,
      similarity_boost: 1,
      style: 0,
      use_speaker_boost: false,
    })
    expect(convertMock.mock.calls[0]![2].optimize_streaming_latency).toBe(4)
  })
})

describe('elevenlabsSpeech listVoices', () => {
  beforeEach(() => {
    getAllVoicesMock.mockReset()
  })

  function makeCatalog() {
    return {
      voices: [
        {
          voiceId: 'premade-1',
          name: 'Rachel',
          category: 'premade',
          previewUrl: 'https://example.com/rachel.mp3',
          labels: { accent: 'american' },
        },
        {
          voiceId: 'designed-1',
          name: 'Irish Narrator',
          category: 'generated',
        },
        { voiceId: 'cloned-1', name: 'Me', category: 'cloned' },
        { voiceId: 'famous-1', name: 'Someone', category: 'famous' },
        { voiceId: 'mystery-1', name: 'Unknown', category: 'not-a-category' },
      ],
    }
  }

  it('normalizes the provider catalog', async () => {
    getAllVoicesMock.mockResolvedValue(makeCatalog())
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

    const { voices } = await adapter.listVoices()

    expect(voices[0]).toEqual({
      voiceId: 'premade-1',
      name: 'Rachel',
      origin: 'premade',
      previewUrl: 'https://example.com/rachel.mp3',
      labels: { accent: 'american' },
    })
    // 'famous' is a curated tier, so it reads as professional.
    expect(voices[3]).toMatchObject({
      voiceId: 'famous-1',
      origin: 'professional',
    })
    // An unrecognized category is dropped rather than guessed, so an origins
    // filter can never match it by accident.
    expect(voices[4]).toEqual({ voiceId: 'mystery-1', name: 'Unknown' })
  })

  it('filters to the voices this account made', async () => {
    getAllVoicesMock.mockResolvedValue(makeCatalog())
    const adapter = elevenlabsSpeech('eleven_v3', { apiKey: 'k' })

    const { voices } = await adapter.listVoices({
      origins: ['generated', 'cloned'],
    })

    expect(voices.map((voice) => voice.voiceId)).toEqual([
      'designed-1',
      'cloned-1',
    ])
  })
})
