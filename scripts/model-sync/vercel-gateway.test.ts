import { describe, expect, it } from 'vitest'
import {
  VERCEL_GATEWAY_CHAT_MODELS,
  VERCEL_GATEWAY_EMBEDDING_MODELS,
  VERCEL_GATEWAY_IMAGE_MODELS,
} from '../../packages/ai-vercel-gateway/src/model-meta'
import { classifyModel, convertModels } from '../convert-vercel-gateway-models'
import { models } from '../vercel-gateway.models'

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
  })

  it('classifies explicit non-chat catalog types as other without ID fallback', () => {
    for (const type of [
      'speech',
      'transcription',
      'realtime',
      'evaluation',
      'extraction',
      'SPEECH',
      'audio',
      'toString',
    ]) {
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

  it('excludes explicit non-chat rows from generated chat ids', () => {
    const output = convertModels({}, [
      { id: 'acme/chat-1', type: 'language', owned_by: 'acme' },
      { id: 'acme/chat-alias', type: 'chat', owned_by: 'acme' },
      { id: 'acme/chat-untyped', owned_by: 'acme' },
      { id: 'acme/embed-1', type: 'embedding', owned_by: 'acme' },
      { id: 'acme/embed-alias', type: 'embeddings', owned_by: 'acme' },
      { id: 'acme/image-1', type: 'image', owned_by: 'acme' },
      { id: 'acme/tts-1', type: 'speech', owned_by: 'acme' },
      { id: 'acme/stt-1', type: 'transcription', owned_by: 'acme' },
      { id: 'acme/live-1', type: 'realtime', owned_by: 'acme' },
      { id: 'acme/eval-1', type: 'evaluation', owned_by: 'acme' },
      { id: 'acme/extract-1', type: 'extraction', owned_by: 'acme' },
    ])

    const extractIds = (name: string) => {
      const match = output.match(
        new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`),
      )
      return match
        ? [...match[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
        : []
    }

    expect(extractIds('VERCEL_GATEWAY_CHAT_MODELS')).toEqual([
      'acme/chat-1',
      'acme/chat-alias',
      'acme/chat-untyped',
    ])
    expect(extractIds('VERCEL_GATEWAY_EMBEDDING_MODELS')).toEqual([
      'acme/embed-1',
      'acme/embed-alias',
    ])
    expect(extractIds('VERCEL_GATEWAY_IMAGE_MODELS')).toEqual(['acme/image-1'])
  })
})

describe('committed Vercel AI Gateway model-meta', () => {
  it('includes explicit chat, embedding, and image rows and excludes explicit non-chat rows from chat', () => {
    const chatSet = new Set<string>(VERCEL_GATEWAY_CHAT_MODELS)
    const embeddingSet = new Set<string>(VERCEL_GATEWAY_EMBEDDING_MODELS)
    const imageSet = new Set<string>(VERCEL_GATEWAY_IMAGE_MODELS)

    const normalizedType = (type: unknown) =>
      typeof type === 'string' ? type.trim().toLowerCase() : ''

    const explicitChat = models
      .filter((m) => ['language', 'chat'].includes(normalizedType(m.type)))
      .map((m) => m.id)
    const explicitEmbedding = models
      .filter((m) =>
        ['embedding', 'embeddings'].includes(normalizedType(m.type)),
      )
      .map((m) => m.id)
    const explicitImage = models
      .filter((m) => normalizedType(m.type) === 'image')
      .map((m) => m.id)
    const explicitNonChat = models.filter((m) => {
      const type = normalizedType(m.type)
      return type.length > 0 && !['language', 'chat'].includes(type)
    })

    expect(explicitChat.filter((id) => !chatSet.has(id))).toEqual([])
    expect(explicitEmbedding.filter((id) => !embeddingSet.has(id))).toEqual([])
    expect(explicitImage.filter((id) => !imageSet.has(id))).toEqual([])
    expect(
      explicitNonChat.filter((m) => chatSet.has(m.id)).map((m) => m.id),
    ).toEqual([])
  })
})
