import { expect, test } from '@playwright/test'
import { generateVideo } from '@tanstack/ai'
import type { VideoAdapter } from '@tanstack/ai'

for (const { exit, expected } of [
  { exit: 'abort', expected: ['job-1'] },
  { exit: 'detach', expected: [] },
  { exit: 'completed', expected: [] },
] as const) {
  test(`video stream exit: ${exit}`, async () => {
    const controller = new AbortController()
    const cancelled: Array<string> = []
    const adapter: VideoAdapter = {
      kind: 'video',
      name: 'fake',
      model: 'fake',
      '~types': {} as VideoAdapter['~types'],
      availableDurations: () => ({ kind: 'none' }),
      snapDuration: () => undefined,
      createVideoJob: async () => ({ jobId: 'job-1', model: 'fake' }),
      getVideoStatus: async () => ({ jobId: 'job-1', status: 'completed' }),
      getVideo: async () => ({
        jobId: 'job-1',
        url: 'https://example.com/video',
      }),
      cancelVideoJob: async (id) => {
        cancelled.push(id)
      },
    }

    for await (const chunk of generateVideo({
      adapter,
      prompt: 'A cat',
      threadId: 'video-test',
      stream: true,
      abortSignal: controller.signal,
      pollingInterval: 1,
    })) {
      if (
        chunk.type === 'CUSTOM' &&
        ((exit === 'completed' && chunk.name === 'video:status') ||
          (exit !== 'completed' && chunk.name === 'video:job:created'))
      ) {
        if (exit !== 'detach') controller.abort()
        break
      }
    }
    expect(cancelled).toEqual(expected)
  })
}
