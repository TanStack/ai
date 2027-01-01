import { createFileRoute } from '@tanstack/react-router'
import { getVideoJobStatus } from '@tanstack/ai'

export const Route = createFileRoute('/api/video-body-abort')({
  server: {
    handlers: {
      GET: async () => {
        let bodyCancelled = false
        let jobCancelled = false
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
          getVideo: async () => ({
            jobId: 'job',
            contentType: 'video/mp4',
            body: new ReadableStream<Uint8Array>({
              cancel: () => {
                bodyCancelled = true
              },
            }),
          }),
          cancelVideoJob: async () => {
            jobCancelled = true
          },
        }
        let errorName = ''
        try {
          await getVideoJobStatus({ adapter, jobId: 'job', timeout: 50 })
        } catch (error) {
          errorName = error instanceof Error ? error.name : 'unknown'
        }
        return Response.json({ errorName, bodyCancelled, jobCancelled })
      },
    },
  },
})
