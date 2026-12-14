import { describe, it, expect, vi } from 'vitest'
import { HarmBlockThreshold, HarmCategory, ThinkingLevel } from '@google/genai'
import { generateImage } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { GeminiImageAdapter, createGeminiImage } from '../src/adapters/image'
import {
  parseNativeImageSize,
  validatePrompt,
} from '../src/image/image-provider-options'

function interactionWithImages(
  data: string | Array<string>,
  extra: Record<string, unknown> = {},
) {
  const images = (Array.isArray(data) ? data : [data]).map((value) => ({
    type: 'image' as const,
    data: value,
    mime_type: 'image/png',
  }))
  return {
    id: 'int_test',
    status: 'completed',
    output_image: images.at(-1),
    steps: [{ type: 'model_output', content: images }],
    ...extra,
  }
}

/**
 * A native-path adapter whose `client.interactions.create` is stubbed, so
 * tests can assert the exact request handed to the SDK.
 */
function mockedNativeAdapter() {
  const mockCreate = vi.fn().mockResolvedValueOnce(interactionWithImages('out'))
  const adapter = createGeminiImage('gemini-3.1-flash-image', 'test-api-key')
  ;(
    adapter as unknown as {
      client: { interactions: { create: unknown } }
    }
  ).client = {
    interactions: { create: mockCreate },
  }
  return { adapter, mockCreate }
}

function stubCreate(adapter: object, mockCreate: ReturnType<typeof vi.fn>) {
  ;(
    adapter as unknown as {
      client: { interactions: { create: unknown } }
    }
  ).client = {
    interactions: { create: mockCreate },
  }
}

describe('Gemini Image Adapter', () => {
  describe('createGeminiImage', () => {
    it('creates an adapter with the provided API key', () => {
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      expect(adapter).toBeInstanceOf(GeminiImageAdapter)
      expect(adapter.kind).toBe('image')
      expect(adapter.name).toBe('gemini')
    })

    it('has the correct model', () => {
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      expect(adapter.model).toBe('gemini-3.1-flash-image')
    })
  })

  describe('validatePrompt', () => {
    it('rejects empty prompts', () => {
      expect(() =>
        validatePrompt({ prompt: '', model: 'gemini-3.1-flash-image' }),
      ).toThrow()
      expect(() =>
        validatePrompt({ prompt: '   ', model: 'gemini-3.1-flash-image' }),
      ).toThrow()
    })

    it('accepts non-empty prompts', () => {
      expect(() =>
        validatePrompt({ prompt: 'A cat', model: 'gemini-3.1-flash-image' }),
      ).not.toThrow()
    })
  })

  describe('parseNativeImageSize', () => {
    it('parses template literal sizes into components', () => {
      expect(parseNativeImageSize('16:9_4K')).toEqual({
        aspectRatio: '16:9',
        resolution: '4K',
      })
      expect(parseNativeImageSize('1:1_2K')).toEqual({
        aspectRatio: '1:1',
        resolution: '2K',
      })
      expect(parseNativeImageSize('21:9_1K')).toEqual({
        aspectRatio: '21:9',
        resolution: '1K',
      })
    })

    it('parses the per-model sizes, including a bare ratio with no resolution', () => {
      // 4:5 / 5:4 are documented for all four native models but were missing
      // from the old shared 8-ratio union; "512" is the wire token for the
      // 0.5K tier — not "512px", not "0.5K".
      expect(parseNativeImageSize('4:5_2K')).toEqual({
        aspectRatio: '4:5',
        resolution: '2K',
      })
      expect(parseNativeImageSize('5:4_1K')).toEqual({
        aspectRatio: '5:4',
        resolution: '1K',
      })
      expect(parseNativeImageSize('1:8_512')).toEqual({
        aspectRatio: '1:8',
        resolution: '512',
      })
      // A bare ratio has no resolution: it is absent, not defaulted.
      expect(parseNativeImageSize('16:9')).toEqual({ aspectRatio: '16:9' })
      expect(parseNativeImageSize('16:9')?.resolution).toBeUndefined()
    })

    it('returns undefined for invalid formats', () => {
      expect(parseNativeImageSize('1024x1024')).toBeUndefined()
      expect(parseNativeImageSize('invalid')).toBeUndefined()
      expect(parseNativeImageSize('4K')).toBeUndefined()
      // A trailing separator with no resolution is not a bare ratio.
      expect(parseNativeImageSize('16:9_')).toBeUndefined()
    })
  })

  describe('generateImages', () => {
    it('calls the Interactions API for Gemini image models', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('gemini-base64-image'))
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A futuristic city',
        size: '16:9_4K',
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: 'A futuristic city',
        stream: false,
        response_format: {
          type: 'image',
          aspect_ratio: '16:9',
          image_size: '4K',
        },
      })

      expect(result.id).toBe('int_test')
      expect(result.model).toBe('gemini-3.1-flash-image')
      expect(result.images).toHaveLength(1)
      expect(result.images[0]!.b64Json).toBe('gemini-base64-image')
    })

    it('routes Nano Banana 2 Lite (gemini-3.1-flash-lite-image) through the Interactions API', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('lite-base64-image'))
      const adapter = createGeminiImage(
        'gemini-3.1-flash-lite-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A red circle',
        // Flash Lite is 1K-only; 2K/4K are rejected at compile time.
        size: '1:1_1K',
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-lite-image',
        input: 'A red circle',
        stream: false,
        response_format: {
          type: 'image',
          aspect_ratio: '1:1',
          image_size: '1K',
        },
      })

      expect(result.model).toBe('gemini-3.1-flash-lite-image')
      expect(result.images).toHaveLength(1)
      expect(result.images[0]!.b64Json).toBe('lite-base64-image')
    })

    it('routes Nano Banana 2.1 (gemini-nano-banana-2.1) through the Interactions API', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('nb21-base64-image'))
      const adapter = createGeminiImage(
        'gemini-nano-banana-2.1',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A red circle',
        size: '8:1_4K',
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-nano-banana-2.1',
        input: 'A red circle',
        stream: false,
        response_format: {
          type: 'image',
          aspect_ratio: '8:1',
          image_size: '4K',
        },
      })

      expect(result.model).toBe('gemini-nano-banana-2.1')
      expect(result.images[0]!.b64Json).toBe('nb21-base64-image')
    })

    it('routes the GA id gemini-3.1-flash-image through Interactions and sends the 512 tier', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('ga-flash-image'))
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A tall banner',
        size: '1:8_512',
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: 'A tall banner',
        stream: false,
        response_format: {
          type: 'image',
          aspect_ratio: '1:8',
          image_size: '512',
        },
      })
      expect(result.images[0]!.b64Json).toBe('ga-flash-image')
    })

    it('routes the GA id gemini-3-pro-image through the Interactions API', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('ga-pro-image'))
      const adapter = createGeminiImage('gemini-3-pro-image', 'test-api-key')
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A portrait',
        size: '4:5_2K',
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3-pro-image',
        input: 'A portrait',
        stream: false,
        response_format: {
          type: 'image',
          aspect_ratio: '4:5',
          image_size: '2K',
        },
      })
      expect(result.images[0]!.b64Json).toBe('ga-pro-image')
    })

    it('surfaces token usage from the interaction (#330)', async () => {
      const mockCreate = vi.fn().mockResolvedValueOnce(
        interactionWithImages('img', {
          usage: {
            total_input_tokens: 12,
            total_output_tokens: 34,
            total_tokens: 46,
          },
        }),
      )
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A futuristic city',
      })

      expect(result.usage).toEqual({
        promptTokens: 12,
        completionTokens: 34,
        totalTokens: 46,
      })
    })

    it('calls interactions.create with image output and no size when none is provided', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('gemini-base64-image'))
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A simple sketch',
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: 'A simple sketch',
        stream: false,
        response_format: { type: 'image' },
      })

      expect(result.images).toHaveLength(1)
    })

    it('throws when Gemini returns no image parts at all', async () => {
      const mockCreate = vi.fn().mockResolvedValueOnce({
        id: 'int_empty',
        status: 'completed',
        steps: [{ type: 'model_output', content: [] }],
      })
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      await expect(
        generateImage({
          threadId: 'thread-1',
          adapter,
          prompt: 'A test prompt',
        }),
      ).rejects.toThrow(/returned no images/)
    })

    it('throws with the refusal text when Gemini returns only text parts', async () => {
      const mockCreate = vi.fn().mockResolvedValueOnce({
        id: 'int_text',
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: 'I cannot generate that image.' }],
          },
        ],
      })
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      await expect(
        generateImage({
          threadId: 'thread-1',
          adapter,
          prompt: 'A test prompt',
        }),
      ).rejects.toThrow(/I cannot generate that image/)
    })

    it('does not let modelOptions disable image output', async () => {
      // Regression: a wholesale modelOptions spread let a caller set
      // responseModalities to text only and silently disable images.
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A simple sketch',
        modelOptions: {
          responseModalities: ['TEXT'],
        } as unknown as never,
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.response_format).toEqual({ type: 'image' })
      expect(args).not.toHaveProperty('response_modalities')
    })

    it('augments prompt when numberOfImages > 1 for Gemini models', async () => {
      const mockCreate = vi.fn().mockResolvedValueOnce({
        id: 'int_many',
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [
              { type: 'image', data: 'img1' },
              { type: 'text', text: 'Here is the second image:' },
              { type: 'image', data: 'img2' },
            ],
          },
        ],
      })
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A futuristic city',
        numberOfImages: 3,
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: 'A futuristic city Generate 3 distinct images.',
        stream: false,
        response_format: { type: 'image' },
      })

      expect(result.images).toHaveLength(2)
      expect(result.images[0]!.b64Json).toBe('img1')
      expect(result.images[1]!.b64Json).toBe('img2')
    })

    it('does not augment prompt when numberOfImages is 1', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A simple sketch',
        numberOfImages: 1,
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: 'A simple sketch',
        stream: false,
        response_format: { type: 'image' },
      })
    })

    it('does not augment prompt when numberOfImages is undefined', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A simple sketch',
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: 'A simple sketch',
        stream: false,
        response_format: { type: 'image' },
      })
    })
  })

  describe('native modelOptions (Interactions API)', () => {
    const safetySettings = [
      {
        category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
        threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
      },
    ]

    it('translates safetySettings to Interactions snake_case', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A quiet harbour',
        modelOptions: { safetySettings },
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.safety_settings).toEqual([
        { type: 'hate_speech', threshold: 'block_only_high' },
      ])
    })

    it('rejects thinkingBudget', async () => {
      const { adapter } = mockedNativeAdapter()

      await expect(
        generateImage({
          threadId: 'thread-1',
          adapter,
          prompt: 'A quiet harbour',
          modelOptions: { thinkingConfig: { thinkingBudget: 512 } },
        }),
      ).rejects.toThrow(/thinkingBudget/)
    })

    it('maps thinkingLevel and includeThoughts onto generation_config', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A quiet harbour',
        modelOptions: {
          seed: 7,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.HIGH,
            includeThoughts: false,
          },
        },
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.generation_config).toEqual({
        seed: 7,
        thinking_level: 'high',
        thinking_summaries: 'none',
      })
    })

    it('forwards systemInstruction as a string', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A quiet harbour',
        modelOptions: { systemInstruction: 'Always render in watercolor.' },
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.system_instruction).toBe('Always render in watercolor.')
    })

    it('merges modelOptions.imageConfig over the size-derived format', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A quiet harbour',
        size: '16:9_4K',
        modelOptions: { imageConfig: { imageSize: '2K' } },
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.response_format).toEqual({
        type: 'image',
        aspect_ratio: '16:9',
        image_size: '2K',
      })
    })

    it('applies modelOptions.imageConfig when no size is given', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A quiet harbour',
        modelOptions: { imageConfig: { aspectRatio: '21:9' } },
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.response_format).toEqual({
        type: 'image',
        aspect_ratio: '21:9',
      })
    })

    it('forwards previous_interaction_id and store, and returns the server id', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'Make the water greener',
        modelOptions: {
          previous_interaction_id: 'int_prev',
          store: false,
        },
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: 'Make the water greener',
        stream: false,
        response_format: { type: 'image' },
        previous_interaction_id: 'int_prev',
        store: false,
      })
      expect(result.id).toBe('int_test')
    })

    it('returns the images with a local id when store is false and Gemini returns no interaction id', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('out', { id: undefined }))
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A red apple',
        modelOptions: { store: false },
      })

      expect(result.images).toHaveLength(1)
      expect(result.id).toEqual(expect.any(String))
      expect(result.id).not.toBe('')
    })

    it('still throws when a stored interaction comes back without an id', async () => {
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce(interactionWithImages('out', { id: undefined }))
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      await expect(
        generateImage({
          threadId: 'thread-1',
          adapter,
          prompt: 'A red apple',
        }),
      ).rejects.toThrow(/returned no id/)
    })

    it('passes abortSignal only when one is set', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()
      const controller = new AbortController()
      const logger = resolveDebugOption(false)

      await adapter.generateImages({
        model: 'gemini-3.1-flash-image',
        prompt: 'A quiet harbour',
        logger,
        abortSignal: controller.signal,
      })

      expect(mockCreate).toHaveBeenCalledWith(
        {
          model: 'gemini-3.1-flash-image',
          input: 'A quiet harbour',
          stream: false,
          response_format: { type: 'image' },
        },
        { signal: controller.signal },
      )
    })
  })

  describe('multimodal prompt (image-conditioned generation)', () => {
    const testLogger = resolveDebugOption(false)

    it('maps interleaved prompt parts onto interaction content in order', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: [
          { type: 'text', content: 'Not like this' },
          {
            type: 'image',
            source: { type: 'data', value: 'YmFk', mimeType: 'image/jpeg' },
          },
          { type: 'text', content: 'more like this' },
          {
            type: 'image',
            // Google Files API URIs pass through as uri (no fetch).
            source: {
              type: 'url',
              value:
                'https://generativelanguage.googleapis.com/v1beta/files/abc',
              mimeType: 'image/png',
            },
          },
        ],
      })

      expect(mockCreate).toHaveBeenCalledWith({
        model: 'gemini-3.1-flash-image',
        input: [
          { type: 'text', text: 'Not like this' },
          { type: 'image', data: 'YmFk', mime_type: 'image/jpeg' },
          { type: 'text', text: 'more like this' },
          {
            type: 'image',
            uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc',
            mime_type: 'image/png',
          },
        ],
        stream: false,
        response_format: { type: 'image' },
      })
    })

    it('passes arbitrary HTTPS URL sources through as uri without fetching (#907)', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: [
          { type: 'text', content: 'Edit this' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/photo.jpg' },
          },
        ],
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.input).toEqual([
        { type: 'text', text: 'Edit this' },
        {
          type: 'image',
          uri: 'https://example.com/photo.jpg',
          mime_type: 'image/jpeg',
        },
      ])
    })

    it('uses the provided mimeType for URL sources', async () => {
      const { adapter, mockCreate } = mockedNativeAdapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: [
          { type: 'text', content: 'Edit this' },
          {
            type: 'image',
            source: {
              type: 'url',
              value: 'https://example.com/photo.png',
              mimeType: 'image/png',
            },
          },
        ],
      })

      const args = mockCreate.mock.calls[0]![0]
      expect(args.input[1]).toEqual({
        type: 'image',
        uri: 'https://example.com/photo.png',
        mime_type: 'image/png',
      })
    })

    it('ignores thought-step images and keeps model_output images', async () => {
      const mockCreate = vi.fn().mockResolvedValueOnce({
        id: 'int_thought',
        status: 'completed',
        output_image: { type: 'image', data: 'final' },
        steps: [
          {
            type: 'thought',
            content: [{ type: 'image', data: 'scratch' }],
          },
          {
            type: 'model_output',
            content: [{ type: 'image', data: 'final' }],
          },
        ],
      })
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A red circle',
      })

      expect(result.images).toEqual([{ b64Json: 'final' }])
    })

    it('maps an image uri when no inline data is present', async () => {
      const mockCreate = vi.fn().mockResolvedValueOnce({
        id: 'int_uri',
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [
              {
                type: 'image',
                uri: 'https://example.com/out.png',
                mime_type: 'image/png',
              },
            ],
          },
        ],
      })
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A red circle',
      })

      expect(result.images).toEqual([
        { url: 'https://example.com/out.png', contentType: 'image/png' },
      ])
    })

    it('throws when the interaction does not complete', async () => {
      const mockCreate = vi.fn().mockResolvedValueOnce({
        id: 'int_fail',
        status: 'failed',
        steps: [],
      })
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )
      stubCreate(adapter, mockCreate)

      await expect(
        generateImage({
          threadId: 'thread-1',
          adapter,
          prompt: 'A red circle',
        }),
      ).rejects.toThrow(/failed/)
    })

    it('rejects video and audio prompt parts', async () => {
      const adapter = createGeminiImage(
        'gemini-3.1-flash-image',
        'test-api-key',
      )

      await expect(
        adapter.generateImages({
          model: 'gemini-3.1-flash-image',
          prompt: [
            { type: 'text', content: 'x' },
            {
              type: 'video',
              source: { type: 'url', value: 'https://example.com/v.mp4' },
            },
          ],
          logger: testLogger,
        }),
      ).rejects.toThrow(/video prompt parts/)

      await expect(
        adapter.generateImages({
          model: 'gemini-3.1-flash-image',
          prompt: [
            { type: 'text', content: 'x' },
            {
              type: 'audio',
              source: { type: 'url', value: 'https://example.com/a.mp3' },
            },
          ],
          logger: testLogger,
        }),
      ).rejects.toThrow(/audio prompt parts/)
    })

    it('attaches usage to the error when the interaction fails or has no image', async () => {
      const usage = {
        total_input_tokens: 12,
        total_output_tokens: 34,
        total_tokens: 46,
      }
      for (const interaction of [
        { id: 'int_failed', status: 'failed', usage },
        {
          id: 'int_empty',
          status: 'completed',
          steps: [{ type: 'model_output', content: [] }],
          usage,
        },
      ]) {
        const adapter = createGeminiImage(
          'gemini-3.1-flash-image',
          'test-api-key',
        )
        stubCreate(adapter, vi.fn().mockResolvedValueOnce(interaction))

        const error = await adapter
          .generateImages({
            model: 'gemini-3.1-flash-image',
            prompt: 'A red circle',
            logger: testLogger,
          })
          .catch((e: unknown) => e)

        expect(error).toBeInstanceOf(Error)
        expect(error).toMatchObject({
          usage: { promptTokens: 12, completionTokens: 34, totalTokens: 46 },
        })
      }
    })
  })
  describe('Nano Banana 3 (gemini-nano-banana-3)', () => {
    function nb3Adapter(response: unknown = interactionWithImages('out')) {
      const mockCreate = vi.fn().mockResolvedValueOnce(response)
      const adapter = createGeminiImage('gemini-nano-banana-3', 'test-api-key')
      stubCreate(adapter, mockCreate)
      return { adapter, mockCreate }
    }

    it('sends 8K, background, mime type, and image search on the wire', async () => {
      const { adapter, mockCreate } = nb3Adapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A brass compass icon',
        size: '8:1_8K',
        modelOptions: {
          imageConfig: { background: 'transparent', mimeType: 'image/png' },
          googleSearch: { imageSearch: true },
        },
      })

      const request = mockCreate.mock.calls[0]?.[0]
      expect(request.response_format).toEqual({
        type: 'image',
        aspect_ratio: '8:1',
        image_size: '8K',
        background: 'transparent',
        mime_type: 'image/png',
      })
      expect(request.tools).toEqual([
        { type: 'google_search', search_types: ['web_search', 'image_search'] },
      ])
    })

    it('sends web search only for googleSearch: true', async () => {
      const { adapter, mockCreate } = nb3Adapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'Weather chart for Paris',
        modelOptions: { googleSearch: true },
      })

      expect(mockCreate.mock.calls[0]?.[0].tools).toEqual([
        { type: 'google_search' },
      ])
    })

    it('upscales with an image-only input and no count instruction', async () => {
      const { adapter, mockCreate } = nb3Adapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: [
          {
            type: 'image',
            source: { type: 'data', value: 'aW1n', mimeType: 'image/jpeg' },
          },
        ],
        numberOfImages: 2,
        modelOptions: { imageConfig: { task: 'upscale', imageSize: '4K' } },
      })

      const request = mockCreate.mock.calls[0]?.[0]
      expect(request.input).toEqual([
        { type: 'image', data: 'aW1n', mime_type: 'image/jpeg' },
      ])
      expect(request.generation_config).toEqual({
        image_config: { task: 'upscale' },
      })
      expect(request.response_format).toEqual({
        type: 'image',
        image_size: '4K',
      })
    })

    it('marks the mask and the single other image as the base image', async () => {
      const { adapter, mockCreate } = nb3Adapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: [
          {
            type: 'image',
            source: { type: 'data', value: 'YmFzZQ==', mimeType: 'image/png' },
          },
          {
            type: 'image',
            source: { type: 'data', value: 'bWFzaw==', mimeType: 'image/png' },
            metadata: { role: 'mask' },
          },
          { type: 'text', content: 'Replace the mug' },
        ],
      })

      expect(mockCreate.mock.calls[0]?.[0].input).toEqual([
        {
          type: 'image',
          data: 'YmFzZQ==',
          mime_type: 'image/png',
          annotations: [
            { type: 'image_metadata', reference_type: 'base_image' },
          ],
        },
        {
          type: 'image',
          data: 'bWFzaw==',
          mime_type: 'image/png',
          annotations: [{ type: 'image_metadata', reference_type: 'mask' }],
        },
        { type: 'text', text: 'Replace the mug' },
      ])
    })

    it('leaves the base unmarked when a mask has several other images', async () => {
      const { adapter, mockCreate } = nb3Adapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: [
          {
            type: 'image',
            source: { type: 'data', value: 'YQ==', mimeType: 'image/png' },
          },
          {
            type: 'image',
            source: { type: 'data', value: 'Yg==', mimeType: 'image/png' },
          },
          {
            type: 'image',
            source: { type: 'data', value: 'bQ==', mimeType: 'image/png' },
            metadata: { role: 'mask' },
          },
          { type: 'text', content: 'Edit' },
        ],
      })

      const input = mockCreate.mock.calls[0]?.[0].input
      expect(input[0].annotations).toBeUndefined()
      expect(input[1].annotations).toBeUndefined()
      expect(input[2].annotations).toEqual([
        { type: 'image_metadata', reference_type: 'mask' },
      ])
    })

    it('sends video parts as video blocks', async () => {
      const { adapter, mockCreate } = nb3Adapter()

      await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: [
          {
            type: 'video',
            source: {
              type: 'url',
              value: 'https://www.youtube.com/watch?v=abc',
            },
          },
          { type: 'text', content: 'A poster for this video' },
        ],
      })

      expect(mockCreate.mock.calls[0]?.[0].input).toEqual([
        {
          type: 'video',
          uri: 'https://www.youtube.com/watch?v=abc',
          mime_type: 'video/mp4',
        },
        { type: 'text', text: 'A poster for this video' },
      ])
    })

    it('returns SVG content types, model text, and grounding', async () => {
      const { adapter } = nb3Adapter({
        id: 'int_svg',
        status: 'completed',
        steps: [
          { type: 'google_search_call', id: 'c1', arguments: {} },
          {
            type: 'google_search_result',
            call_id: 'c1',
            result: [{ search_suggestions: '<div>chips</div>' }],
          },
          {
            type: 'model_output',
            content: [
              {
                type: 'text',
                text: 'Here is your poster.',
                annotations: [
                  {
                    type: 'url_citation',
                    url: 'https://example.com/jazz',
                    title: 'Jazz',
                  },
                ],
              },
              {
                type: 'image',
                data: 'PHN2Zz4=',
                mime_type: 'image/svg+xml',
                annotations: [
                  {
                    type: 'url_citation',
                    url: 'https://example.com/sax',
                    image_url: 'https://example.com/sax.jpg',
                  },
                ],
              },
              { type: 'image', data: 'cG5n', mime_type: 'image/png' },
            ],
          },
        ],
      })

      const result = await generateImage({
        threadId: 'thread-1',
        adapter,
        prompt: 'A jazz poster',
        modelOptions: { imageConfig: { task: 'svg_layering' } },
      })

      expect(result.images).toEqual([
        { b64Json: 'PHN2Zz4=', contentType: 'image/svg+xml' },
        { b64Json: 'cG5n', contentType: 'image/png' },
      ])
      expect(result.text).toBe('Here is your poster.')
      expect(result.grounding).toEqual({
        sources: [
          { url: 'https://example.com/jazz', title: 'Jazz' },
          {
            url: 'https://example.com/sax',
            imageUrl: 'https://example.com/sax.jpg',
          },
        ],
        searchSuggestions: '<div>chips</div>',
      })
    })
  })
})
