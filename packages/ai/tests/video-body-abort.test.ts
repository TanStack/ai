import { describe, expect, it, vi } from 'vitest'
import {
  generateVideo,
  getVideoJobStatus,
} from '../src/activities/generateVideo/index'

describe('video download cancellation', () => {
  for (const mode of ['poll', 'stream'] as const) {
    for (const trigger of ['abort', 'timeout'] as const) {
      it(`${mode} stops a stalled body on ${trigger}`, async () => {
        const controller = new AbortController()
        const cancelBody = vi.fn()
        const cancelJob = vi.fn(async () => {})
        const onAbort = vi.fn()
        const onFinish = vi.fn()
        const adapter = {
          kind: 'video' as const,
          name: 'local',
          model: 'model',
          '~types': {} as any,
          availableDurations: () => ({ kind: 'none' as const }),
          snapDuration: () => undefined,
          createVideoJob: async () => ({ jobId: 'job', model: 'model' }),
          getVideoStatus: async () => ({
            jobId: 'job',
            status: 'completed' as const,
          }),
          getVideo: async () => {
            if (trigger === 'abort') setTimeout(() => controller.abort(), 10)
            return {
              jobId: 'job',
              contentType: 'video/mp4',
              body: new ReadableStream<Uint8Array>({ cancel: cancelBody }),
            }
          },
          cancelVideoJob: cancelJob,
        }
        const options = {
          adapter,
          middleware: [{ onAbort, onFinish }],
          ...(trigger === 'abort'
            ? { abortSignal: controller.signal }
            : { timeout: 30 }),
        }
        if (mode === 'poll') {
          await expect(
            getVideoJobStatus({ ...options, jobId: 'job' }),
          ).rejects.toMatchObject({
            name: trigger === 'abort' ? 'AbortError' : 'TimeoutError',
          })
          expect(cancelJob).not.toHaveBeenCalled()
          expect(onAbort).not.toHaveBeenCalled()
        } else {
          const events = []
          for await (const chunk of generateVideo({
            ...options,
            threadId: 't',
            prompt: 'x',
            stream: true,
            pollingInterval: 1,
            debug: false,
          }))
            events.push(chunk.type)
          expect(events.filter((event) => event === 'RUN_ERROR')).toHaveLength(
            1,
          )
          expect(onAbort).toHaveBeenCalledOnce()
          expect(cancelJob).toHaveBeenCalledOnce()
        }
        expect(cancelBody).toHaveBeenCalledOnce()
        expect(onFinish).not.toHaveBeenCalled()
      })
    }
  }

  it('cleans up a late poll response and permits a later poll', async () => {
    const controller = new AbortController()
    const cancelBody = vi.fn()
    let deliver!: (value: any) => void
    const adapter = {
      kind: 'video' as const,
      name: 'local',
      model: 'model',
      '~types': {} as any,
      availableDurations: () => ({ kind: 'none' as const }),
      snapDuration: () => undefined,
      createVideoJob: async () => ({ jobId: 'job', model: 'model' }),
      getVideoStatus: async () => ({
        jobId: 'job',
        status: 'completed' as const,
      }),
      getVideo: vi.fn(
        (): Promise<any> =>
          new Promise((resolve) => {
            deliver = resolve
          }),
      ),
      cancelVideoJob: vi.fn(async () => {}),
    }
    const pending = getVideoJobStatus({
      adapter,
      jobId: 'job',
      abortSignal: controller.signal,
    })
    await vi.waitFor(() => expect(adapter.getVideo).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    deliver({ jobId: 'job', body: new ReadableStream({ cancel: cancelBody }) })
    await vi.waitFor(() => expect(cancelBody).toHaveBeenCalledOnce())
    const cancelUnusedBody = vi.fn()
    adapter.getVideo.mockResolvedValueOnce({
      jobId: 'job',
      contentType: 'video/mp4',
      body: new ReadableStream({ cancel: cancelUnusedBody }),
    })
    await expect(
      getVideoJobStatus({
        adapter,
        jobId: 'job',
        middleware: [
          {
            onStart: (ctx) => {
              ctx.resultTransforms.push((result) => ({
                ...result,
                url: 'https://example.com/video.mp4',
              }))
            },
          },
        ],
      }),
    ).resolves.toMatchObject({
      status: 'completed',
      url: 'https://example.com/video.mp4',
    })
    expect(cancelUnusedBody).toHaveBeenCalledOnce()
    expect(adapter.cancelVideoJob).not.toHaveBeenCalled()
  })
})
