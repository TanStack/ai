/**
 * Per-model type-safety tests for Gemini `generateImage()` sizes.
 *
 * Positive cases: each documented (model, size) pair compiles cleanly.
 * Negative cases: each undocumented pair produces a `@ts-expect-error`. `tsc`
 * errors on an *unused* `@ts-expect-error`, so a green typecheck is itself the
 * proof that every negative below is genuinely rejected.
 *
 * Companion to `chat-per-model-type-safety.test.ts` (modelOptions) and
 * `tools-per-model-type-safety.test.ts` (tools). Compile-time only —
 * `createImageOptions` is the identity helper for `generateImage()` options,
 * so nothing here touches the network.
 */
import { beforeAll, describe, expectTypeOf, it } from 'vitest'
import { ThinkingLevel } from '@google/genai'
import { createImageOptions } from '@tanstack/ai'
import { createGeminiImage } from '../src/adapters/image'
import type { GeminiImageModelSizeByName } from '../src/image/image-provider-options'
import { geminiImage } from '../src'
import type { GeminiImageModelProviderOptionsByName } from '../src'

const apiKey = 'test-api-key'

describe('Gemini per-model image size gating', () => {
  describe('gemini-3.1-flash-image — 14 ratios × 512/1K/2K/4K', () => {
    it('accepts the extreme banner ratios and the 512 tier', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3.1-flash-image', apiKey),
        prompt: 'a wide banner',
        size: '1:8_512',
      })
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3.1-flash-image', apiKey),
        prompt: 'a wide banner',
        size: '8:1_4K',
      })
    })

    it('accepts the flexible 4:5 / 5:4 ratios', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3.1-flash-image', apiKey),
        prompt: 'a portrait',
        size: '4:5_1K',
      })
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3.1-flash-image', apiKey),
        prompt: 'a landscape',
        size: '5:4_2K',
      })
    })

    it('rejects the Cloud-only 9:21 ratio and lowercase resolutions', () => {
      createImageOptions({
        adapter: createGeminiImage('gemini-3.1-flash-image', apiKey),
        prompt: 'a tall strip',
        // @ts-expect-error - 9:21 exists on Vertex/Cloud only; the Gemini API rejects it
        size: '9:21_1K',
      })
      createImageOptions({
        adapter: createGeminiImage('gemini-3.1-flash-image', apiKey),
        prompt: 'a square',
        // @ts-expect-error - the K is case-sensitive; "1k" is rejected by the API
        size: '1:1_1k',
      })
    })
  })

  describe('gemini-nano-banana-3 — 14 ratios × 1K/2K/4K/8K', () => {
    it('accepts 8K and the NB3 imageConfig fields', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-3', apiKey),
        prompt: 'a banner',
        size: '8:1_8K',
        modelOptions: {
          imageConfig: {
            background: 'transparent',
            mimeType: 'image/png',
            task: 'svg_layering',
          },
          googleSearch: { imageSearch: true },
        },
      })
    })

    it('accepts video prompt parts', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-3', apiKey),
        prompt: [
          {
            type: 'video',
            source: { type: 'url', value: 'https://example.com/v.mp4' },
          },
        ],
      })
    })

    it('rejects the 512 tier', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-3', apiKey),
        prompt: 'a square',
        // @ts-expect-error - Nano Banana 3 has no 512 tier
        size: '1:1_512',
      })
    })

    it('keeps Image Search off the models that lack it', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-2.1', apiKey),
        prompt: 'a square',
        modelOptions: { googleSearch: { imageSearch: true } },
      })
      for (const model of [
        'gemini-3-pro-image',
        'gemini-3.1-flash-lite-image',
      ] as const) {
        createImageOptions({
          threadId: 'thread-1',
          adapter: createGeminiImage(model, apiKey),
          prompt: 'a square',
          modelOptions: { googleSearch: true },
        })
        createImageOptions({
          threadId: 'thread-1',
          adapter: createGeminiImage(model, apiKey),
          prompt: 'a square',
          // @ts-expect-error - no Google Image Search on this model
          modelOptions: { googleSearch: { imageSearch: true } },
        })
      }
    })

    it('keeps NB3-only options and video off older models', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-2.1', apiKey),
        prompt: 'a square',
        // @ts-expect-error - 8K is Nano Banana 3 only
        size: '1:1_8K',
      })
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-2.1', apiKey),
        prompt: 'a square',
        modelOptions: {
          // @ts-expect-error - background is Nano Banana 3 only
          imageConfig: { background: 'transparent' },
        },
      })
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3-pro-image', apiKey),
        prompt: [
          {
            // @ts-expect-error - video input is Nano Banana 3 only
            type: 'video',
            source: { type: 'url', value: 'https://example.com/v.mp4' },
          },
        ],
      })
    })
  })

  describe('gemini-nano-banana-2.1 — 14 ratios × 1K/2K/4K', () => {
    it('accepts 1K/2K/4K, including the banner ratios', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-2.1', apiKey),
        prompt: 'a landscape',
        size: '16:9_4K',
      })
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-nano-banana-2.1', apiKey),
        prompt: 'a banner',
        size: '8:1_1K',
      })
    })

    it('rejects the 512 tier', () => {
      createImageOptions({
        adapter: createGeminiImage('gemini-nano-banana-2.1', apiKey),
        prompt: 'a square',
        // @ts-expect-error - the 512 tier is Gemini 3.1 Flash Image only
        size: '1:1_512',
      })
    })
  })

  describe('gemini-3.1-flash-lite-image — 14 ratios, 1K only', () => {
    it('accepts 1K at any of the 14 ratios', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3.1-flash-lite-image', apiKey),
        prompt: 'a square',
        size: '1:1_1K',
      })
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3.1-flash-lite-image', apiKey),
        prompt: 'a banner',
        size: '4:1_1K',
      })
    })

    it('rejects every resolution above 1K', () => {
      createImageOptions({
        adapter: createGeminiImage('gemini-3.1-flash-lite-image', apiKey),
        prompt: 'a landscape',
        // @ts-expect-error - Flash Lite Image only supports 1K; 2K/4K are unsupported
        size: '16:9_4K',
      })
      createImageOptions({
        adapter: createGeminiImage('gemini-3.1-flash-lite-image', apiKey),
        prompt: 'a landscape',
        // @ts-expect-error - Flash Lite Image only supports 1K
        size: '16:9_2K',
      })
      createImageOptions({
        adapter: createGeminiImage('gemini-3.1-flash-lite-image', apiKey),
        prompt: 'a landscape',
        // @ts-expect-error - the 512 tier is Gemini 3.1 Flash Image only
        size: '16:9_512',
      })
    })
  })

  describe('gemini-3-pro-image — 10 ratios × 1K/2K/4K', () => {
    it('accepts the flexible 4:5 ratio at 2K', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: createGeminiImage('gemini-3-pro-image', apiKey),
        prompt: 'a portrait',
        size: '4:5_2K',
      })
    })

    it('rejects the extreme banner ratios', () => {
      createImageOptions({
        adapter: createGeminiImage('gemini-3-pro-image', apiKey),
        prompt: 'a tall strip',
        // @ts-expect-error - 1:8 is Gemini 3.1 Flash Image only; Pro takes the ten standard ratios
        size: '1:8_1K',
      })
      createImageOptions({
        adapter: createGeminiImage('gemini-3-pro-image', apiKey),
        prompt: 'a wide strip',
        // @ts-expect-error - 4:1 is Gemini 3.1 Flash Image only
        size: '4:1_2K',
      })
    })

    it('rejects the 512 tier', () => {
      createImageOptions({
        adapter: createGeminiImage('gemini-3-pro-image', apiKey),
        prompt: 'a square',
        // @ts-expect-error - Pro has no 512 (0.5K) tier
        size: '1:1_512',
      })
    })
  })

  describe('Model name type safety', () => {
    it('rejects unknown image model names at the factory', () => {
      // @ts-expect-error - 'gemini-9-pro-image' is not a Gemini image model
      createGeminiImage('gemini-9-pro-image', apiKey)
    })
  })
})

describe('Gemini image size map shape assertions', () => {
  it('gives the native models different size sets', () => {
    expectTypeOf<
      GeminiImageModelSizeByName['gemini-3.1-flash-image']
    >().not.toEqualTypeOf<
      GeminiImageModelSizeByName['gemini-3.1-flash-lite-image']
    >()
    expectTypeOf<
      GeminiImageModelSizeByName['gemini-3-pro-image']
    >().not.toEqualTypeOf<
      GeminiImageModelSizeByName['gemini-nano-banana-2.1']
    >()
  })
})

// Set a dummy API key so adapter construction does not throw at runtime.
// These tests only exercise compile-time type gating; no network calls are made.
beforeAll(() => {
  process.env['GOOGLE_API_KEY'] = 'sk-test-dummy'
})

describe('Gemini per-model image modelOptions gating', () => {
  describe('gemini-3.1-flash-image — native (Interactions API)', () => {
    it('accepts the native option set', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: geminiImage('gemini-3.1-flash-image'),
        prompt: 'a quiet harbour',
        modelOptions: {
          seed: 7,
          safetySettings: [],
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
          systemInstruction: 'Always render in watercolor.',
          previous_interaction_id: 'int_prev',
          store: false,
        },
      })
    })

    it('rejects Vertex-only imageConfig fields', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: geminiImage('gemini-3.1-flash-image'),
        prompt: 'a quiet harbour',
        modelOptions: {
          imageConfig: {
            // @ts-expect-error - personGeneration throws on the Gemini Developer API
            personGeneration: 'ALLOW_ADULT',
          },
        },
      })
    })

    it('rejects GenerateImagesConfig options', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: geminiImage('gemini-3.1-flash-image'),
        prompt: 'a quiet harbour',
        modelOptions: {
          // @ts-expect-error - negativePrompt is a GenerateImagesConfig field
          negativePrompt: 'blurry',
        },
      })

      createImageOptions({
        threadId: 'thread-1',
        adapter: geminiImage('gemini-3.1-flash-image'),
        prompt: 'a quiet harbour',
        modelOptions: {
          // @ts-expect-error - native models set the ratio with size / imageConfig
          aspectRatio: '16:9',
        },
      })
    })

    it('rejects responseModalities — the adapter owns it', () => {
      createImageOptions({
        threadId: 'thread-1',
        adapter: geminiImage('gemini-3.1-flash-image'),
        prompt: 'a quiet harbour',
        modelOptions: {
          // @ts-expect-error - responseModalities is a protected adapter default
          responseModalities: ['TEXT'],
        },
      })
    })
  })
})

describe('Gemini image provider options shape assertions', () => {
  describe('native models take Interactions image fields', () => {
    type Options =
      GeminiImageModelProviderOptionsByName['gemini-3.1-flash-image']

    it('has safetySettings', () => {
      expectTypeOf<Options>().toHaveProperty('safetySettings')
    })
    it('has thinkingConfig', () => {
      expectTypeOf<Options>().toHaveProperty('thinkingConfig')
    })
    it('has imageConfig', () => {
      expectTypeOf<Options>().toHaveProperty('imageConfig')
    })
    it('has systemInstruction', () => {
      expectTypeOf<Options>().toHaveProperty('systemInstruction')
    })
    it('has seed', () => {
      expectTypeOf<Options>().toHaveProperty('seed')
    })
    it('has previous_interaction_id', () => {
      expectTypeOf<Options>().toHaveProperty('previous_interaction_id')
    })
    it('has store', () => {
      expectTypeOf<Options>().toHaveProperty('store')
    })
  })

  describe('every native model id resolves to the native shape', () => {
    it('gemini-3.1-flash-image', () => {
      expectTypeOf<
        GeminiImageModelProviderOptionsByName['gemini-3.1-flash-image']
      >().toHaveProperty('imageConfig')
    })
    it('gemini-3-pro-image', () => {
      expectTypeOf<
        GeminiImageModelProviderOptionsByName['gemini-3-pro-image']
      >().toHaveProperty('imageConfig')
    })
    it('gemini-3.1-flash-lite-image', () => {
      expectTypeOf<
        GeminiImageModelProviderOptionsByName['gemini-3.1-flash-lite-image']
      >().toHaveProperty('imageConfig')
    })
  })
})
