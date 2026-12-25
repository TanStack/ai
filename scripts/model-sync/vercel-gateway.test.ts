import { describe, expect, it } from 'vitest'
import {
  VERCEL_GATEWAY_CHAT_MODELS,
  VERCEL_GATEWAY_EMBEDDING_MODELS,
  VERCEL_GATEWAY_EVALUATION_MODELS,
  VERCEL_GATEWAY_IMAGE_MODELS,
  VERCEL_GATEWAY_REALTIME_MODELS,
  VERCEL_GATEWAY_RERANKING_MODELS,
  VERCEL_GATEWAY_SPEECH_MODELS,
  VERCEL_GATEWAY_TRANSCRIPTION_MODELS,
  VERCEL_GATEWAY_VIDEO_DURATIONS,
  VERCEL_GATEWAY_VIDEO_MODELS,
} from '../../packages/ai-vercel-gateway/src/model-meta'
import { classifyModel, convertModels } from '../convert-vercel-gateway-models'
import { models } from '../vercel-gateway.models'

/** The ids of one generated `export const NAME = [...] as const` list. */
function extractIds(output: string, name: string) {
  const match = output.match(
    new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`),
  )
  return match ? [...match[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!) : []
}

/** The body of one generated `export type NAME = { ... }` map. */
function extractBlock(output: string, name: string) {
  const match = output.match(
    new RegExp(`${name}\\b[^{]*= \\{([\\s\\S]*?)\\n\\}`),
  )
  return match?.[1] ?? ''
}

const normalizedType = (type: unknown) =>
  typeof type === 'string' ? type.trim().toLowerCase() : ''

describe('classifyModel (Vercel AI Gateway)', () => {
  it('maps known activity aliases case-insensitively', () => {
    expect(classifyModel({ id: 'acme/a', type: 'language' })).toBe('language')
    expect(classifyModel({ id: 'acme/b', type: 'chat' })).toBe('language')
    expect(classifyModel({ id: 'acme/c', type: '  LANGUAGE  ' })).toBe(
      'language',
    )
    expect(classifyModel({ id: 'acme/d', type: 'embedding' })).toBe('embedding')
    expect(classifyModel({ id: 'acme/e', type: 'embeddings' })).toBe(
      'embedding',
    )
    expect(classifyModel({ id: 'acme/f', type: 'image' })).toBe('image')
    expect(classifyModel({ id: 'acme/g', type: 'video' })).toBe('video')
    expect(classifyModel({ id: 'acme/h', type: 'reranking' })).toBe('reranking')
    expect(classifyModel({ id: 'acme/i', type: 'rerank' })).toBe('reranking')
    expect(classifyModel({ id: 'acme/j', type: 'speech' })).toBe('speech')
    expect(classifyModel({ id: 'acme/k', type: 'SPEECH' })).toBe('speech')
    expect(classifyModel({ id: 'acme/l', type: 'transcription' })).toBe(
      'transcription',
    )
    expect(classifyModel({ id: 'acme/m', type: 'evaluation' })).toBe(
      'evaluation',
    )
    expect(classifyModel({ id: 'acme/n', type: 'realtime' })).toBe('realtime')
  })

  it('classifies unknown catalog types as other without ID fallback', () => {
    for (const type of ['extraction', 'audio', 'toString']) {
      expect(classifyModel({ id: 'acme/plain-model', type }), type).toBe(
        'other',
      )
      expect(
        classifyModel({ id: 'acme/image-embed-video-rerank', type }),
        `${type} with heuristic id`,
      ).toBe('other')
    }
  })

  it('preserves ID fallback heuristics for untyped rows', () => {
    for (const type of [undefined, '', '   ']) {
      expect(classifyModel({ id: 'acme/text-embed-1', type })).toBe('embedding')
      expect(classifyModel({ id: 'acme/flux-pro', type })).toBe('image')
      expect(classifyModel({ id: 'acme/rerank-v2', type })).toBe('reranking')
      expect(classifyModel({ id: 'acme/veo-3', type })).toBe('video')
      expect(classifyModel({ id: 'acme/general-chat', type })).toBe('language')
    }
  })
})

describe('convertModels (Vercel AI Gateway)', () => {
  const output = convertModels({}, [
    { id: 'acme/chat-1', type: 'language', owned_by: 'acme' },
    { id: 'acme/chat-alias', type: 'chat', owned_by: 'acme' },
    { id: 'acme/chat-untyped', owned_by: 'acme' },
    { id: 'acme/embed-1', type: 'embedding', owned_by: 'acme' },
    { id: 'acme/embed-alias', type: 'embeddings', owned_by: 'acme' },
    { id: 'acme/image-1', type: 'image', owned_by: 'acme' },
    { id: 'acme/tts-2', type: 'speech', owned_by: 'acme' },
    { id: 'acme/tts-1', type: 'speech', owned_by: 'acme' },
    { id: 'acme/stt-1', type: 'transcription', owned_by: 'acme' },
    { id: 'acme/rerank-1', type: 'reranking', owned_by: 'acme' },
    { id: 'acme/live-1', type: 'realtime', owned_by: 'acme' },
    { id: 'acme/eval-1', type: 'evaluation', owned_by: 'acme' },
    { id: 'acme/extract-1', type: 'extraction', owned_by: 'acme' },
    {
      id: 'acme/i2v-1',
      type: 'video',
      owned_by: 'acme',
      modalities: { input: ['text'], output: ['video'] },
      video_capabilities: {
        supported_resolutions: ['720p', '1080p'],
        supported_aspect_ratios: ['16:9', '9:16'],
        supported_durations_seconds: [5, 10],
        input_limits: { text: { max_chars: 1500 }, image: { max_count: 1 } },
      },
    },
    {
      id: 'acme/upscale-1',
      type: 'video',
      owned_by: 'acme',
      modalities: { input: ['text', 'video'], output: ['video'] },
      video_capabilities: { supported_resolutions: ['4k'] },
    },
  ])

  it('excludes explicit non-chat rows from generated chat ids', () => {
    expect(extractIds(output, 'VERCEL_GATEWAY_CHAT_MODELS')).toEqual([
      'acme/chat-1',
      'acme/chat-alias',
      'acme/chat-untyped',
    ])
    expect(extractIds(output, 'VERCEL_GATEWAY_EMBEDDING_MODELS')).toEqual([
      'acme/embed-1',
      'acme/embed-alias',
    ])
    expect(extractIds(output, 'VERCEL_GATEWAY_IMAGE_MODELS')).toEqual([
      'acme/image-1',
    ])
  })

  it('emits a sorted list for each non-chat catalog type', () => {
    expect(extractIds(output, 'VERCEL_GATEWAY_SPEECH_MODELS')).toEqual([
      'acme/tts-1',
      'acme/tts-2',
    ])
    expect(extractIds(output, 'VERCEL_GATEWAY_TRANSCRIPTION_MODELS')).toEqual([
      'acme/stt-1',
    ])
    expect(extractIds(output, 'VERCEL_GATEWAY_VIDEO_MODELS')).toEqual([
      'acme/i2v-1',
      'acme/upscale-1',
    ])
    expect(extractIds(output, 'VERCEL_GATEWAY_RERANKING_MODELS')).toEqual([
      'acme/rerank-1',
    ])
    expect(extractIds(output, 'VERCEL_GATEWAY_EVALUATION_MODELS')).toEqual([
      'acme/eval-1',
    ])
    expect(extractIds(output, 'VERCEL_GATEWAY_REALTIME_MODELS')).toEqual([
      'acme/live-1',
    ])
    expect(output).toContain(
      'export type VercelGatewaySpeechModel = (typeof VERCEL_GATEWAY_SPEECH_MODELS)[number]',
    )
  })

  it('exports no extraction model', () => {
    expect(output).not.toContain('acme/extract-1')
  })

  it('emits literal video maps, and loose types where the catalog has no data', () => {
    expect(
      extractBlock(output, 'VercelGatewayVideoModelSizeByName').trim(),
    ).toBe(`"acme/i2v-1": "16:9" | "9:16"\n  "acme/upscale-1": string`)
    expect(
      extractBlock(output, 'VercelGatewayVideoModelDurationByName').trim(),
    ).toBe(`"acme/i2v-1": 5 | 10\n  "acme/upscale-1": number`)
    expect(
      extractBlock(output, 'VercelGatewayVideoModelResolutionByName').trim(),
    ).toBe(`"acme/i2v-1": "720p" | "1080p"\n  "acme/upscale-1": "4k"`)
  })

  it('takes video prompt modalities from modalities.input and input_limits, without text', () => {
    expect(
      extractBlock(
        output,
        'VercelGatewayVideoModelInputModalitiesByName',
      ).trim(),
    ).toBe(
      `"acme/i2v-1": readonly ['image']\n  "acme/upscale-1": readonly ['video']`,
    )
  })

  it('emits runtime durations, empty when the catalog has none', () => {
    expect(extractBlock(output, 'VERCEL_GATEWAY_VIDEO_DURATIONS').trim()).toBe(
      `"acme/i2v-1": [5, 10],\n  "acme/upscale-1": [],`,
    )
  })

  it('emits valid empty lists when a non-chat type has no rows', () => {
    const minimal = convertModels({}, [
      { id: 'acme/chat-1', type: 'language' },
      { id: 'acme/embed-1', type: 'embedding' },
      { id: 'acme/image-1', type: 'image' },
    ])
    expect(minimal).toContain(
      'export const VERCEL_GATEWAY_SPEECH_MODELS = [] as const',
    )
    expect(minimal).toContain(
      'export const VERCEL_GATEWAY_VIDEO_MODELS = [] as const',
    )
    expect(minimal).toContain(
      'export type VercelGatewayVideoModelSizeByName = {\n\n}',
    )
  })
})

describe('committed Vercel AI Gateway model-meta', () => {
  const explicitIds = (...types: Array<string>) =>
    models
      .filter((m) => types.includes(normalizedType(m.type)))
      .map((m) => m.id)

  it('includes explicit chat, embedding, and image rows and excludes explicit non-chat rows from chat', () => {
    const chatSet = new Set<string>(VERCEL_GATEWAY_CHAT_MODELS)
    const embeddingSet = new Set<string>(VERCEL_GATEWAY_EMBEDDING_MODELS)
    const imageSet = new Set<string>(VERCEL_GATEWAY_IMAGE_MODELS)

    const explicitNonChat = models.filter((m) => {
      const type = normalizedType(m.type)
      return type.length > 0 && !['language', 'chat'].includes(type)
    })

    expect(
      explicitIds('language', 'chat').filter((id) => !chatSet.has(id)),
    ).toEqual([])
    expect(
      explicitIds('embedding', 'embeddings').filter(
        (id) => !embeddingSet.has(id),
      ),
    ).toEqual([])
    expect(explicitIds('image').filter((id) => !imageSet.has(id))).toEqual([])
    expect(
      explicitNonChat.filter((m) => chatSet.has(m.id)).map((m) => m.id),
    ).toEqual([])
  })

  it('lists every explicit speech, transcription, video, reranking, evaluation, and realtime row', () => {
    const sorted = (ids: Array<string>) =>
      [...ids].sort((a, b) => a.localeCompare(b))
    expect([...VERCEL_GATEWAY_SPEECH_MODELS]).toEqual(
      sorted(explicitIds('speech')),
    )
    expect([...VERCEL_GATEWAY_TRANSCRIPTION_MODELS]).toEqual(
      sorted(explicitIds('transcription')),
    )
    expect([...VERCEL_GATEWAY_VIDEO_MODELS]).toEqual(
      sorted(explicitIds('video')),
    )
    expect([...VERCEL_GATEWAY_RERANKING_MODELS]).toEqual(
      sorted(explicitIds('reranking', 'rerank')),
    )
    expect([...VERCEL_GATEWAY_EVALUATION_MODELS]).toEqual(
      sorted(explicitIds('evaluation')),
    )
    expect([...VERCEL_GATEWAY_REALTIME_MODELS]).toEqual(
      sorted(explicitIds('realtime')),
    )
  })

  it('keeps the catalog durations for each video model', () => {
    expect(VERCEL_GATEWAY_VIDEO_DURATIONS['klingai/kling-v2.6-t2v']).toEqual([
      5, 10,
    ])
    expect(VERCEL_GATEWAY_VIDEO_DURATIONS['topaz/proteus']).toEqual([])
  })
})
