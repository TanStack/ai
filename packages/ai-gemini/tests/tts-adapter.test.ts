import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateSpeech } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'

import {
  GeminiTTSAdapter,
  createGeminiSpeech,
  geminiSpeech,
} from '../src/adapters/tts'
import { GEMINI_SINGLE_VOICE_TTS_MODELS } from '../src/model-meta'

const mockGenerateContent = vi.fn()

vi.mock('../src/client', () => {
  class GoogleGenAI {
    models = {
      generateContent: (...args: Array<unknown>) =>
        mockGenerateContent(...args),
    }
  }
  return {
    createGoogleGenAI: (options: { vertexai?: boolean }) =>
      Object.assign(new GoogleGenAI(), { vertexai: options.vertexai === true }),
  }
})

describe('Gemini TTS Adapter', () => {
  beforeEach(() => {
    mockGenerateContent.mockReset()
  })

  afterEach(() => {
    delete process.env['GOOGLE_API_KEY']
    delete process.env['GEMINI_API_KEY']
  })

  it('createGeminiSpeech returns a configured adapter', () => {
    const adapter = createGeminiSpeech(
      'gemini-2.5-flash-preview-tts',
      'explicit-key',
    )
    expect(adapter).toBeInstanceOf(GeminiTTSAdapter)
    expect(adapter.kind).toBe('tts')
    expect(adapter.name).toBe('gemini')
    expect(adapter.model).toBe('gemini-2.5-flash-preview-tts')
  })

  it('geminiSpeech reads the API key from the environment', () => {
    process.env['GOOGLE_API_KEY'] = 'env-key'
    const adapter = geminiSpeech('gemini-2.5-flash-preview-tts')
    expect(adapter.model).toBe('gemini-2.5-flash-preview-tts')
  })

  it('defaults to a single-speaker Kore voice and returns the audio payload', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/wav',
                  data: 'BASE64AUDIO',
                },
              },
            ],
          },
        },
      ],
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    const result = await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'Hello friend',
    })

    expect(mockGenerateContent).toHaveBeenCalledTimes(1)
    const args = mockGenerateContent.mock.calls[0]![0]
    expect(args.model).toBe('gemini-2.5-flash-preview-tts')
    expect(args.config.responseModalities).toEqual(['AUDIO'])
    expect(
      args.config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    ).toBe('Kore')

    expect(result.audio).toBe('BASE64AUDIO')
    expect(result.format).toBe('wav')
    expect(result.contentType).toBe('audio/wav')
  })

  it('surfaces token usage from usageMetadata', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [
              { inlineData: { mimeType: 'audio/wav', data: 'BASE64AUDIO' } },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 5,
        candidatesTokenCount: 15,
        totalTokenCount: 20,
      },
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    const result = await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'Hello friend',
    })

    expect(result.usage).toEqual({
      promptTokens: 5,
      completionTokens: 15,
      totalTokens: 20,
    })
  })

  it('forwards multi-speaker and system-instruction options', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'audio/wav', data: 'B' } }],
          },
        },
      ],
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')

    await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'Joe: hello\nJane: hi',
      modelOptions: {
        systemInstruction: 'Speak calmly',
        languageCode: 'en-US',
        multiSpeakerVoiceConfig: {
          speakerVoiceConfigs: [
            {
              speaker: 'Joe',
              voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } },
            },
            {
              speaker: 'Jane',
              voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
            },
          ],
        },
      },
    })

    const args = mockGenerateContent.mock.calls[0]![0]
    // systemInstruction lives inside `config`, not at the top level —
    // @google/genai only reads it off GenerateContentConfig.
    expect(args.config.systemInstruction).toBe('Speak calmly')
    expect(args.systemInstruction).toBeUndefined()
    expect(args.config.speechConfig.languageCode).toBe('en-US')
    expect(
      args.config.speechConfig.multiSpeakerVoiceConfig.speakerVoiceConfigs,
    ).toHaveLength(2)
    // multi-speaker path must not set single-speaker voiceConfig
    expect(args.config.speechConfig.voiceConfig).toBeUndefined()
  })

  it('sends only a non-empty speechMetadata.style on the text part', async () => {
    mockGenerateContent.mockResolvedValue({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'audio/wav', data: 'B' } }],
          },
        },
      ],
    })
    const adapter = createGeminiSpeech('gemini-3.8-flash-tts', 'key')
    const withExtraField = { style: 'whispered, nervous', speaker: 'Joe' }

    await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'Hi',
      modelOptions: { speechMetadata: withExtraField },
    })
    await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'Hi',
      modelOptions: { speechMetadata: { style: '' } },
    })
    await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'Hi',
      modelOptions: { speechMetadata: {} },
    })
    await generateSpeech({ threadId: 'thread-1', adapter, text: 'Hi' })

    const parts = mockGenerateContent.mock.calls.map(
      ([args]) => args.contents[0].parts,
    )
    expect(parts).toStrictEqual([
      [{ text: 'Hi', speechMetadata: { style: 'whispered, nervous' } }],
      [{ text: 'Hi' }],
      [{ text: 'Hi' }],
      [{ text: 'Hi' }],
    ])
  })

  it('rejects speechMetadata.style on Vertex AI before the request', async () => {
    const adapter = new GeminiTTSAdapter(
      { vertexai: true },
      'gemini-3.8-flash-tts',
    )

    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter,
        text: 'Hi',
        modelOptions: { speechMetadata: { style: 'calm' } },
      }),
    ).rejects.toThrow(
      'speechMetadata.style is not supported on Vertex AI or Gemini Enterprise yet',
    )
    // `style` is rejected here, so the error must not point to it.
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter,
        text: 'Hi',
        // @ts-expect-error The type has no `systemInstruction` for these models.
        modelOptions: { systemInstruction: 'Speak calmly' },
      }),
    ).rejects.toThrow(
      'Vertex AI and Gemini Enterprise have no speech style option for this model yet.',
    )
    expect(mockGenerateContent).not.toHaveBeenCalled()

    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'audio/wav', data: 'B' } }],
          },
        },
      ],
    })
    await generateSpeech({ threadId: 'thread-1', adapter, text: 'Hi' })
    expect(mockGenerateContent).toHaveBeenCalledOnce()
  })

  it('rejects systemInstruction on the Gemini 3.8 TTS models before the request', async () => {
    for (const model of GEMINI_SINGLE_VOICE_TTS_MODELS) {
      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter: createGeminiSpeech(model, 'key'),
          text: 'Hi',
          // @ts-expect-error The type has no `systemInstruction` for these models.
          modelOptions: { systemInstruction: 'Speak calmly' },
        }),
      ).rejects.toThrow(
        `Gemini TTS model "${model}" does not support systemInstruction. Put the delivery style in modelOptions.speechMetadata.style.`,
      )
    }
    expect(mockGenerateContent).not.toHaveBeenCalled()
  })

  it('rejects multiSpeakerVoiceConfig without turns on Gemini 3.8 TTS', async () => {
    await expect(
      generateSpeech({
        threadId: 'thread-1',
        adapter: createGeminiSpeech('gemini-3.8-flash-tts', 'key'),
        text: 'Joe: hello\nJane: hi',
        modelOptions: {
          multiSpeakerVoiceConfig: {
            speakerVoiceConfigs: [
              {
                speaker: 'Joe',
                voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } },
              },
              {
                speaker: 'Jane',
                voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
              },
            ],
          },
        },
      }),
    ).rejects.toThrow(/Pass `turns` for multi-speaker speech/)
    expect(mockGenerateContent).not.toHaveBeenCalled()
  })

  it('honors TTSOptions.voice as a fallback for the prebuilt voice', async () => {
    // Regression: the adapter used to ignore `options.voice` and hard-code
    // 'Kore' even when the caller asked for something else.
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'audio/wav', data: 'B' } }],
          },
        },
      ],
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'hi',
      voice: 'Puck',
    })

    const args = mockGenerateContent.mock.calls[0]![0]
    expect(
      args.config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    ).toBe('Puck')
  })

  it('wraps raw audio/L16 PCM output in a WAV container', async () => {
    // Regression: Gemini TTS returns raw 16-bit LE PCM with
    // `mimeType: audio/L16;codec=pcm;rate=24000`. The adapter must prepend
    // a RIFF header and normalize the response so the result is playable.
    const pcmBase64 = Buffer.from(new Uint8Array([1, 2, 3, 4])).toString(
      'base64',
    )
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/L16;codec=pcm;rate=24000',
                  data: pcmBase64,
                },
              },
            ],
          },
        },
      ],
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    const result = await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'hi',
    })

    expect(result.format).toBe('wav')
    expect(result.contentType).toBe('audio/wav')
    const decoded = Buffer.from(result.audio as string, 'base64')
    expect(decoded.slice(0, 4).toString('ascii')).toBe('RIFF')
    expect(decoded.slice(8, 12).toString('ascii')).toBe('WAVE')
    // sample rate (little-endian uint32 at offset 24) should match 24000
    expect(decoded.readUInt32LE(24)).toBe(24000)
  })

  it('throws when the response has no audio part', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [{ content: { parts: [{ text: 'no audio' }] } }],
    })
    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    await expect(
      generateSpeech({ threadId: 'thread-1', adapter, text: 'hi' }),
    ).rejects.toThrow(/No audio data/)
  })

  it('throws when the response has no candidate parts', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [{ content: { parts: [] } }],
    })
    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    await expect(
      generateSpeech({ threadId: 'thread-1', adapter, text: 'hi' }),
    ).rejects.toThrow(/No audio output/)
  })

  it('attaches usage to the error when the response has no audio', async () => {
    const usageMetadata = {
      promptTokenCount: 5,
      candidatesTokenCount: 0,
      totalTokenCount: 5,
    }
    for (const parts of [[], [{ text: 'no audio' }]]) {
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts } }],
        usageMetadata,
      })
      const error = await createGeminiSpeech(
        'gemini-2.5-flash-preview-tts',
        'key',
      )
        .generateSpeech({
          model: 'gemini-2.5-flash-preview-tts',
          text: 'hi',
          logger: resolveDebugOption(false),
        })
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({
        usage: { promptTokens: 5, completionTokens: 0, totalTokens: 5 },
      })
    }
  })

  it('rejects an unknown voice with a descriptive error', async () => {
    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    await expect(
      // Cast to bypass the compile-time GeminiTTSVoice union — we want to
      // exercise the runtime validation path.
      generateSpeech({
        threadId: 'thread-1',
        adapter,
        text: 'hi',
        voice: 'NotARealVoice' as never,
      }),
    ).rejects.toThrow(/Invalid Gemini TTS voice "NotARealVoice"/)
  })

  it('propagates channel count from the PCM mime type into the WAV header', async () => {
    // Regression: the WAV wrapper used to ignore the parsed channels value
    // and always emit mono, corrupting stereo PCM output.
    const pcmBase64 = Buffer.from(
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    ).toString('base64')
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/L16;codec=pcm;rate=48000;channels=2',
                  data: pcmBase64,
                },
              },
            ],
          },
        },
      ],
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    const result = await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'stereo',
    })

    const decoded = Buffer.from(result.audio as string, 'base64')
    // Channels field is a little-endian uint16 at offset 22 of the fmt chunk.
    expect(decoded.readUInt16LE(22)).toBe(2)
    // Sample rate at offset 24 should match the parsed value.
    expect(decoded.readUInt32LE(24)).toBe(48000)
  })

  it('throws on unsupported PCM bit depth rather than producing a corrupt WAV', async () => {
    const pcmBase64 = Buffer.from(new Uint8Array([1, 2, 3, 4])).toString(
      'base64',
    )
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/L24;codec=pcm;rate=48000',
                  data: pcmBase64,
                },
              },
            ],
          },
        },
      ],
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    await expect(
      generateSpeech({ threadId: 'thread-1', adapter, text: 'hi' }),
    ).rejects.toThrow(/Unsupported PCM bit depth 24/)
  })

  it('strips mime parameters when deriving the format for non-PCM responses', async () => {
    // Regression: `audio/ogg;codec=opus` used to produce a bogus
    // `format: 'ogg;codec=opus'` because the adapter split on '/' only.
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/ogg;codec=opus',
                  data: 'OGGBASE64',
                },
              },
            ],
          },
        },
      ],
    })

    const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
    const result = await generateSpeech({
      threadId: 'thread-1',
      adapter,
      text: 'hi',
    })

    expect(result.format).toBe('ogg')
    expect(result.contentType).toBe('audio/ogg;codec=opus')
  })

  describe('dialogue turns', () => {
    function audioResponse() {
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'audio/wav', data: 'B' } }],
            },
          },
        ],
      })
    }

    it('builds the speaker config and the labelled prompt from turns', async () => {
      audioResponse()
      const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')

      await generateSpeech({
        threadId: 'thread-1',
        adapter,
        turns: [
          { text: 'hello', voice: 'Puck' },
          { text: 'hi', voice: 'Kore' },
          { text: 'bye', voice: 'Puck' },
        ],
      })

      const args = mockGenerateContent.mock.calls[0]![0]
      // Gemini names speakers in the prompt, so the voice name doubles as the
      // speaker label rather than the caller inventing one.
      expect(args.contents[0].parts[0].text).toBe(
        'Puck: hello\nKore: hi\nPuck: bye',
      )
      expect(
        args.config.speechConfig.multiSpeakerVoiceConfig.speakerVoiceConfigs,
      ).toEqual([
        {
          speaker: 'Puck',
          voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } },
        },
        {
          speaker: 'Kore',
          voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
        },
      ])
      expect(args.config.speechConfig.voiceConfig).toBeUndefined()
    })

    it('rejects a turn whose voice is not a Gemini voice', async () => {
      const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')

      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter,
          turns: [{ text: 'hello', voice: 'Alice' }],
        }),
      ).rejects.toThrow(/Invalid Gemini TTS voice "Alice"/)
      expect(mockGenerateContent).not.toHaveBeenCalled()
    })

    it('rejects a third speaker before the request leaves the process', async () => {
      const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')

      await expect(
        generateSpeech({
          threadId: 'thread-1',
          adapter,
          turns: [
            { text: 'a', voice: 'Puck' },
            { text: 'b', voice: 'Kore' },
            { text: 'c', voice: 'Zephyr' },
          ],
        }),
      ).rejects.toThrow(/at most 2 distinct voices per request; received 3/)
      expect(mockGenerateContent).not.toHaveBeenCalled()
    })

    it('rejects dialogue on the Gemini 3.8 TTS models before the request', async () => {
      for (const model of GEMINI_SINGLE_VOICE_TTS_MODELS) {
        const adapter = createGeminiSpeech(model, 'key')
        expect(adapter.capabilities).toEqual({})

        // No `maxSpeakers`, so the generateSpeech activity rejects `turns`.
        await expect(
          generateSpeech({
            threadId: 'thread-1',
            adapter,
            turns: [{ text: 'hello', voice: 'Puck' }],
          }),
        ).rejects.toThrow('gemini cannot generate dialogue')
        await expect(
          generateSpeech({
            threadId: 'thread-1',
            adapter,
            text: 'Joe: hello',
            modelOptions: {
              // @ts-expect-error The type has no `multiSpeakerVoiceConfig` for these models.
              multiSpeakerVoiceConfig: {
                speakerVoiceConfigs: [
                  {
                    speaker: 'Joe',
                    voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } },
                  },
                ],
              },
            },
          }),
        ).rejects.toThrow(
          `Gemini TTS model "${model}" does not support multiSpeakerVoiceConfig`,
        )
      }
      expect(mockGenerateContent).not.toHaveBeenCalled()
    })

    it('declares two speakers and no timestamps', () => {
      const adapter = createGeminiSpeech('gemini-2.5-flash-preview-tts', 'key')
      expect(adapter.capabilities).toEqual({ maxSpeakers: 2 })
    })
  })
})
