import { createFileRoute } from '@tanstack/react-router'
import { generateImage } from '@tanstack/ai'
import { createGeminiImage } from '@tanstack/ai-gemini'
import type { ImageGenerationResult } from '@tanstack/ai'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const IMAGE_BASE = `${LLMOCK_DEFAULT_BASE}/gemini-image`
const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const PNG = 'iVBORw0KGgo='

interface StageResult {
  contentTypes?: Array<string | undefined>
  text?: string
  grounding?: ImageGenerationResult['grounding']
  error?: string
}

async function runStage(
  generate: () => Promise<ImageGenerationResult>,
): Promise<StageResult> {
  try {
    const result = await generate()
    return {
      contentTypes: result.images.map((image) => image.contentType),
      text: result.text,
      grounding: result.grounding,
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Wire coverage for the Nano Banana 3 image features. Each stage is its own
 * call, so one regression does not hide another. `handleNanoBanana3` in
 * `global-setup.ts` 400s unless the stage's request carries the right fields:
 *
 * 1. `transparent`: `response_format` background / mime type / 8:1 / 8K and
 *    the image-search tool. The mock answers with grounding and text.
 * 2. `mask`: `base_image` and `mask` annotations on the image blocks.
 * 3. `upscale`: one image block, `image_config.task`, 4K, no aspect ratio.
 * 4. `svg`: `task: svg_layering`. The mock answers with an SVG and a PNG.
 * 5. `video`: a video block with a uri.
 */
export const Route = createFileRoute('/api/gemini-nano-banana-3')({
  server: {
    handlers: {
      POST: async () => {
        const adapter = createGeminiImage('gemini-nano-banana-3', DUMMY_KEY, {
          httpOptions: { baseUrl: IMAGE_BASE },
        })
        const threadId = 'gemini-nano-banana-3'

        const transparent = await runStage(() =>
          generateImage({
            threadId,
            adapter,
            prompt: 'A brass compass icon',
            size: '8:1_8K',
            modelOptions: {
              imageConfig: { background: 'transparent', mimeType: 'image/png' },
              googleSearch: { imageSearch: true },
            },
          }),
        )
        const mask = await runStage(() =>
          generateImage({
            threadId,
            adapter,
            prompt: [
              {
                type: 'image',
                source: { type: 'data', value: PNG, mimeType: 'image/png' },
              },
              {
                type: 'image',
                source: { type: 'data', value: PNG, mimeType: 'image/png' },
                metadata: { role: 'mask' },
              },
              { type: 'text', content: 'Replace the mug' },
            ],
          }),
        )
        const upscale = await runStage(() =>
          generateImage({
            threadId,
            adapter,
            prompt: [
              {
                type: 'image',
                source: { type: 'data', value: PNG, mimeType: 'image/png' },
              },
            ],
            modelOptions: { imageConfig: { task: 'upscale', imageSize: '4K' } },
          }),
        )
        const svg = await runStage(() =>
          generateImage({
            threadId,
            adapter,
            prompt: 'A jazz festival poster',
            modelOptions: { imageConfig: { task: 'svg_layering' } },
          }),
        )
        const video = await runStage(() =>
          generateImage({
            threadId,
            adapter,
            prompt: [
              {
                type: 'video',
                source: {
                  type: 'url',
                  value: 'https://www.youtube.com/watch?v=e2e',
                },
              },
              { type: 'text', content: 'A poster for this video' },
            ],
          }),
        )

        return new Response(
          JSON.stringify({ transparent, mask, upscale, svg, video }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      },
    },
  },
})
