import { test, expect } from './fixtures'

interface StageResult {
  contentTypes?: Array<string | undefined>
  text?: string
  grounding?: {
    sources: Array<{ url: string; title?: string; imageUrl?: string }>
    searchSuggestions?: string
  }
  error?: string
}

interface NanoBanana3Response {
  transparent: StageResult
  mask: StageResult
  upscale: StageResult
  svg: StageResult
  video: StageResult
}

/**
 * Nano Banana 3 features reach the Interactions wire, and its new response
 * fields come back on the result. See `api.gemini-nano-banana-3.ts` for the
 * stages and `handleNanoBanana3` in `global-setup.ts` for the mock checks.
 */
test.describe('gemini — Nano Banana 3 image features', () => {
  async function run(
    request: Parameters<Parameters<typeof test>[2]>[0]['request'],
  ) {
    const res = await request.post('/api/gemini-nano-banana-3')
    expect(res.ok()).toBe(true)
    return (await res.json()) as NanoBanana3Response
  }

  test('transparent 8K output with image search returns grounding and text', async ({
    request,
  }) => {
    const { transparent } = await run(request)

    expect(transparent.error ?? null).toBeNull()
    expect(transparent.contentTypes).toEqual(['image/png'])
    expect(transparent.text).toBe('A grounded compass.')
    expect(transparent.grounding).toEqual({
      sources: [{ url: 'https://example.com/compass', title: 'Compass' }],
      searchSuggestions: '<div>e2e suggestions</div>',
    })
  })

  test('a mask part marks the base image and the mask', async ({ request }) => {
    const { mask } = await run(request)

    expect(mask.error ?? null).toBeNull()
    expect(mask.contentTypes).toEqual(['image/png'])
  })

  test('upscale sends one image and the task, with no text', async ({
    request,
  }) => {
    const { upscale } = await run(request)

    expect(upscale.error ?? null).toBeNull()
    expect(upscale.contentTypes).toEqual(['image/png'])
  })

  test('svg layering returns the SVG and its PNG preview', async ({
    request,
  }) => {
    const { svg } = await run(request)

    expect(svg.error ?? null).toBeNull()
    expect(svg.contentTypes).toEqual(['image/svg+xml', 'image/png'])
  })

  test('a video part reaches the wire as a video block', async ({
    request,
  }) => {
    const { video } = await run(request)

    expect(video.error ?? null).toBeNull()
    expect(video.contentTypes).toEqual(['image/png'])
  })
})
