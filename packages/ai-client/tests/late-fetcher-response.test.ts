import { describe, expect, it, vi } from 'vitest'
import { GenerationClient } from '../src/generation-client'
import { VideoGenerationClient } from '../src/video-generation-client'

const clients = [
  {
    name: 'generation',
    create: (fetcher: () => Promise<Response>) =>
      new GenerationClient({ threadId: 'thread', fetcher }),
  },
  {
    name: 'video',
    create: (fetcher: () => Promise<Response>) =>
      new VideoGenerationClient({ threadId: 'thread', fetcher }),
  },
]

describe.each(clients)('$name late fetcher response', ({ create }) => {
  it.each(
    (['stop', 'dispose'] as const).flatMap((action) =>
      (['throws', 'rejects', 'never settles'] as const).map((behavior) => ({
        action,
        behavior,
      })),
    ),
  )(
    'cancels the unused body after $action when cleanup $behavior',
    async ({ action, behavior }) => {
      let resolve!: (response: Response) => void
      const response = new Promise<Response>((done) => {
        resolve = done
      })
      const cancel = vi.fn(() => {
        if (behavior === 'throws') throw new Error('cleanup failed')
        if (behavior === 'rejects')
          return Promise.reject(new Error('cleanup failed'))
        return new Promise<void>(() => {})
      })
      const body = new ReadableStream<Uint8Array>({ cancel })
      const client = create(() => response)
      const pending = client.generate({ prompt: 'test' })
      client[action]()
      resolve(new Response(body))
      await pending
      expect(cancel).toHaveBeenCalledOnce()
      expect(body.locked).toBe(false)
      expect(client.getError()).toBeUndefined()
      client.dispose()
    },
  )
  it('keeps a replacement run active when the old response arrives', async () => {
    let resolve!: (response: Response) => void
    const response = new Promise<Response>((done) => {
      resolve = done
    })
    const cancel = vi.fn()
    const fetcher = vi
      .fn()
      .mockReturnValueOnce(response)
      .mockReturnValueOnce(new Promise(() => {}))
    const client = create(fetcher)
    const first = client.generate({ prompt: 'first' })
    client.stop()
    void client.generate({ prompt: 'second' })
    const runId = client.getSnapshot().runId
    resolve(new Response(new ReadableStream({ cancel })))
    await first
    expect(cancel).toHaveBeenCalledOnce()
    expect(client.getSnapshot().runId).toBe(runId)
    expect(client.getIsLoading()).toBe(true)
    client.dispose()
  })

  it('ignores a late fetcher rejection', async () => {
    let reject!: (error: Error) => void
    const response = new Promise<Response>((_resolve, fail) => {
      reject = fail
    })
    const client = create(() => response)
    const pending = client.generate({ prompt: 'test' })
    client.stop()
    reject(new Error('late failure'))
    await pending
    expect(client.getError()).toBeUndefined()
    expect(client.getStatus()).toBe('idle')
    client.dispose()
  })

  it('leaves a locked late body to its reader', async () => {
    let resolve!: (response: Response) => void
    const response = new Promise<Response>((done) => {
      resolve = done
    })
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ cancel })
    const lateResponse = new Response(body)
    const reader = body.getReader()
    const client = create(() => response)
    const pending = client.generate({ prompt: 'test' })
    client.stop()
    resolve(lateResponse)
    await pending
    expect(cancel).not.toHaveBeenCalled()
    reader.releaseLock()
    await body.cancel()
    client.dispose()
  })
})
