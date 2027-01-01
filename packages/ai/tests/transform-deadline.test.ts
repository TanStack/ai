import { describe, expect, it, vi } from 'vitest'
import { generateImage } from '../src/activities/generateImage/index'
import { generateAudio } from '../src/activities/generateAudio/index'
import { summarize } from '../src/activities/summarize/index'
import type { GenerationMiddleware } from '../src/activities/middleware/types'

const image = { id: 'image', model: 'test', images: [{ url: 'provider' }] }
const audio = { audio: { url: 'provider', contentType: 'audio/mpeg' } }
const summary = { id: 'summary', model: 'test', summary: 'text' }
const common = { name: 'test', model: 'test' }

const runs = {
  image: (middleware: GenerationMiddleware, signal?: AbortSignal) =>
    generateImage({
      adapter: {
        ...common,
        kind: 'image',
        generateImages: async () => image,
      } as any,
      prompt: 'test',
      threadId: 'test',
      timeout: 20,
      abortSignal: signal,
      middleware: [middleware],
    }),
  audio: (middleware: GenerationMiddleware, signal?: AbortSignal) =>
    generateAudio({
      adapter: {
        ...common,
        kind: 'audio',
        generateAudio: async () => audio,
      } as any,
      prompt: 'test',
      threadId: 'test',
      timeout: 20,
      abortSignal: signal,
      middleware: [middleware],
    }),
  summary: (middleware: GenerationMiddleware, signal?: AbortSignal) =>
    summarize({
      adapter: {
        ...common,
        kind: 'summarize',
        summarize: async () => summary,
      } as any,
      text: 'test',
      threadId: 'test',
      timeout: 20,
      abortSignal: signal,
      middleware: [middleware],
    }),
  nativeSummary: async (
    middleware: GenerationMiddleware,
    signal?: AbortSignal,
  ) => {
    const stream = summarize({
      adapter: {
        ...common,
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
      abortSignal: signal,
      middleware: [middleware],
      stream: true,
    })
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    return chunks
  },
}

describe.each(Object.entries(runs))(
  '%s result transform cancellation',
  (_name, run) => {
    it.each([false, true])(
      'times out during a transform (combined signal: %s)',
      async (combined) => {
        vi.useFakeTimers()
        try {
          const events: string[] = []
          let signal: AbortSignal | undefined
          let release!: () => void
          const middleware: GenerationMiddleware = {
            name: 'delayed-upload',
            onStart(ctx) {
              signal = ctx.signal
              ctx.resultTransforms.push(async (result) => {
                await new Promise<void>((resolve) => {
                  release = resolve
                })
                return result
              })
              ctx.resultTransforms.push((result) => {
                events.push('persist')
                return result
              })
            },
            onAbort() {
              events.push('abort')
            },
            onFinish() {
              events.push('finish')
            },
            onError() {
              events.push('error')
            },
          }
          const pending = run(
            middleware,
            combined ? new AbortController().signal : undefined,
          )
          const rejection = expect(pending).rejects.toMatchObject({
            name: 'TimeoutError',
          })
          await vi.advanceTimersByTimeAsync(0)
          expect(release).toBeTypeOf('function')
          await vi.advanceTimersByTimeAsync(20)
          await rejection
          expect(signal?.aborted).toBe(true)
          release()
          await vi.advanceTimersByTimeAsync(0)
          expect(events).toEqual(['abort'])
        } finally {
          vi.useRealTimers()
        }
      },
    )
  },
)

describe.each([
  ['image', runs.image, image],
  ['audio', runs.audio, audio],
  ['summary', runs.summary, summary],
] as const)('%s successful result', (_name, run, expected) => {
  it('clears the deadline before a slow finish hook', async () => {
    vi.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      const pending = run({
        name: 'slow-finish',
        onStart(ctx) {
          signal = ctx.signal
        },
        async onFinish() {
          await new Promise((resolve) => setTimeout(resolve, 25))
        },
      })
      await vi.advanceTimersByTimeAsync(25)
      await expect(pending).resolves.toEqual(expected)
      expect(signal?.aborted).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
