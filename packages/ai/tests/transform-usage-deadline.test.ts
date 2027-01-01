import { describe, expect, it, vi } from 'vitest'
import { generateImage } from '../src/activities/generateImage/index'
import { generateAudio } from '../src/activities/generateAudio/index'
import { summarize } from '../src/activities/summarize/index'
import type { GenerationMiddleware } from '../src/activities/middleware/types'

const usage = { promptTokens: 5, completionTokens: 2, totalTokens: 7 }
const base = { name: 'test', model: 'test' }
const summary = { id: 'summary', model: 'test', summary: 'text', usage }
const runs = {
  image: (middleware: GenerationMiddleware) =>
    generateImage({
      adapter: {
        ...base,
        kind: 'image',
        generateImages: async () => ({
          id: 'image',
          model: 'test',
          images: [{ url: 'provider' }],
          usage,
        }),
      } as any,
      prompt: 'test',
      threadId: 'test',
      timeout: 20,
      middleware: [middleware],
    }),
  audio: (middleware: GenerationMiddleware) =>
    generateAudio({
      adapter: {
        ...base,
        kind: 'audio',
        generateAudio: async () => ({
          audio: { url: 'provider', contentType: 'audio/mpeg' },
          usage,
        }),
      } as any,
      prompt: 'test',
      threadId: 'test',
      timeout: 20,
      middleware: [middleware],
    }),
  summary: (middleware: GenerationMiddleware) =>
    summarize({
      adapter: {
        ...base,
        kind: 'summarize',
        summarize: async () => summary,
      } as any,
      text: 'test',
      threadId: 'test',
      timeout: 20,
      middleware: [middleware],
    }),
  nativeSummary: async (middleware: GenerationMiddleware) => {
    const stream = summarize({
      adapter: {
        ...base,
        kind: 'summarize',
        summarize: async () => summary,
        async *summarizeStream() {
          yield {
            type: 'CUSTOM',
            name: 'generation:result',
            value: summary,
            timestamp: 1,
          }
        },
      } as any,
      text: 'test',
      threadId: 'test',
      timeout: 20,
      stream: true,
      middleware: [middleware],
    })
    for await (const _ of stream) {
    }
  },
}

describe.each(Object.entries(runs))('%s usage during timeout', (_name, run) => {
  it('reports provider usage once before abort when the transform stalls', async () => {
    vi.useFakeTimers()
    try {
      const events: Array<string> = []
      const middleware: GenerationMiddleware = {
        name: 'probe',
        onStart(ctx) {
          ctx.resultTransforms.push(() => new Promise(() => {}))
        },
        onUsage(_ctx, value) {
          expect(value).toEqual(usage)
          events.push('usage')
        },
        onAbort() {
          events.push('abort')
        },
        onFinish() {
          events.push('finish')
        },
      }
      const promise = run(middleware)
      const rejected = expect(promise).rejects.toMatchObject({
        name: 'TimeoutError',
      })
      await vi.advanceTimersByTimeAsync(20)
      await rejected
      expect(events).toEqual(['usage', 'abort'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe.each(Object.entries(runs))('%s usage lifecycle', (_name, run) => {
  it('keeps the timeout if the usage hook throws', async () => {
    vi.useFakeTimers()
    try {
      const events: Array<string> = []
      const pending = run({
        name: 'throwing-usage',
        onStart(ctx) {
          ctx.resultTransforms.push(() => new Promise(() => {}))
        },
        onUsage() {
          events.push('usage')
          throw new Error('usage hook failed')
        },
        onAbort() {
          events.push('abort')
        },
        onError() {
          events.push('error')
        },
      })
      const rejected = expect(pending).rejects.toMatchObject({
        name: 'TimeoutError',
      })
      await vi.advanceTimersByTimeAsync(20)
      await rejected
      expect(events).toEqual(['usage', 'abort'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports transformed usage once on success', async () => {
    const events: Array<string> = []
    const transformedUsage = {
      promptTokens: 1,
      completionTokens: 2,
      totalTokens: 3,
    }
    await run({
      name: 'transform-usage',
      onStart(ctx) {
        ctx.resultTransforms.push((value) => ({
          ...value,
          usage: transformedUsage,
        }))
      },
      onUsage(_ctx, value) {
        expect(value).toEqual(transformedUsage)
        events.push('usage')
      },
      onFinish() {
        events.push('finish')
      },
      onAbort() {
        events.push('abort')
      },
    })
    expect(events).toEqual(['usage', 'finish'])
  })
})
