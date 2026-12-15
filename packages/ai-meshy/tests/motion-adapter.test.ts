import { describe, expect, it } from 'vitest'
import { cancel3dMotionJob, generate3dMotion } from '@tanstack/ai'
import { meshy3dMotion } from '../src/adapters/motion'
import type { MeshyTask } from '../src/client'

const BASE = 'https://api.meshy.ai/openapi/v2'
const TASK_URL = `${BASE}/tasks/task-1`
const VIDEO_URL = 'https://example.com/dance.mp4'
const CLIP_URL =
  'https://assets.meshy.ai/u1/tasks/task-1/output/clip.fbx?Expires=123'

interface SeenRequest {
  method: string
  url: string
  body: unknown
}

/**
 * A fake Meshy API. It answers with the given responses, in order, and
 * records each request. This is the network boundary: the adapter and the
 * Meshy client run for real.
 */
function fakeMeshy(...responses: Array<Response>) {
  const requests: Array<SeenRequest> = []
  const queue = [...responses]
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const text = await request.text()
    requests.push({
      method: request.method,
      url: request.url,
      body: text ? JSON.parse(text) : undefined,
    })
    const next = queue.shift()
    if (!next) throw new Error('fakeMeshy: no response left')
    return next
  }
  return { fetch, requests }
}

function motionTask(overrides?: Partial<MeshyTask>): MeshyTask {
  return {
    id: 'task-1',
    type: 'text-to-motion',
    status: 'IN_PROGRESS',
    progress: 50,
    task_error: null,
    output: null,
    ...overrides,
  }
}

const succeededTask = motionTask({
  status: 'SUCCEEDED',
  progress: 100,
  output: {
    motion_url: CLIP_URL,
    motion_format: 'fbx',
    duration_ms: 3000,
    mode: 'prime',
  },
})

function adapterWith(...responses: Array<Response>) {
  const meshy = fakeMeshy(...responses)
  const adapter = meshy3dMotion('prime', { apiKey: 'key', fetch: meshy.fetch })
  return { adapter, requests: meshy.requests }
}

function videoAdapterWith(...responses: Array<Response>) {
  const meshy = fakeMeshy(...responses)
  const adapter = meshy3dMotion('video', { apiKey: 'key', fetch: meshy.fetch })
  return { adapter, requests: meshy.requests }
}

const created = () =>
  Response.json(motionTask({ status: 'PENDING', progress: 0 }), { status: 202 })

describe('meshy3dMotion', () => {
  it('sends prompt, mode and duration', async () => {
    const { adapter, requests } = adapterWith(created())

    const job = await generate3dMotion({
      adapter,
      prompt: 'a person jumps over a fence',
      duration: 4,
      threadId: 'thread-1',
    })

    expect(job).toEqual({ jobId: 'task-1', model: 'prime' })
    expect(requests).toEqual([
      {
        method: 'POST',
        url: `${BASE}/text-to-motion`,
        body: {
          prompt: 'a person jumps over a fence',
          mode: 'prime',
          duration: 4,
        },
      },
    ])
  })

  it('throws before any request when duration is missing', async () => {
    const { adapter, requests } = adapterWith()

    await expect(
      generate3dMotion({
        adapter,
        prompt: 'a person waves',
        threadId: 'thread-1',
      }),
    ).rejects.toThrow(
      'Meshy text to motion needs a duration: 2 to 10 seconds, in steps of 0.5.',
    )
    expect(requests).toEqual([])
  })

  describe('video', () => {
    it('sends the prompt as video_url to video to motion', async () => {
      const { adapter, requests } = videoAdapterWith(created())

      const job = await generate3dMotion({
        adapter,
        prompt: VIDEO_URL,
        threadId: 'thread-1',
      })

      expect(job).toEqual({ jobId: 'task-1', model: 'video' })
      expect(requests).toEqual([
        {
          method: 'POST',
          url: `${BASE}/video-to-motion`,
          body: { video_url: VIDEO_URL },
        },
      ])
    })

    it('throws before any request when a duration is set', async () => {
      const { adapter, requests } = videoAdapterWith()

      await expect(
        generate3dMotion({
          adapter,
          prompt: VIDEO_URL,
          duration: 4,
          threadId: 'thread-1',
        }),
      ).rejects.toThrow('Meshy video to motion takes the length of the video.')
      expect(requests).toEqual([])
    })

    it('returns the GLB clip', async () => {
      const clip = 'https://assets.meshy.ai/u1/tasks/task-1/output/clip.glb'
      const { adapter } = videoAdapterWith(
        Response.json(
          motionTask({
            type: 'video-to-motion',
            status: 'SUCCEEDED',
            output: {
              motion_url: clip,
              motion_format: 'glb',
              duration_ms: 2500,
            },
          }),
        ),
      )

      expect(await adapter.get3dMotion('task-1')).toEqual({
        jobId: 'task-1',
        model: 'video',
        assets: [{ url: clip, format: 'glb', fileName: 'meshy-task-1.glb' }],
      })
    })
  })

  it('maps statuses', async () => {
    const { adapter, requests } = adapterWith(
      Response.json(motionTask({ status: 'IN_PROGRESS', progress: 40 })),
      Response.json(
        motionTask({
          status: 'FAILED',
          progress: 0,
          task_error: { message: 'Prompt was flagged' },
        }),
      ),
    )

    expect(await adapter.get3dMotionStatus('task-1')).toEqual({
      jobId: 'task-1',
      status: 'processing',
      progress: 40,
    })
    expect(await adapter.get3dMotionStatus('task-1')).toEqual({
      jobId: 'task-1',
      status: 'failed',
      progress: 0,
      error: 'Prompt was flagged',
    })
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${TASK_URL}`,
      `GET ${TASK_URL}`,
    ])
  })

  describe('get3dMotion', () => {
    it('get3dMotion returns the motion asset', async () => {
      const { adapter } = adapterWith(Response.json(succeededTask))

      expect(await adapter.get3dMotion('task-1')).toEqual({
        jobId: 'task-1',
        model: 'prime',
        assets: [
          { url: CLIP_URL, format: 'fbx', fileName: 'meshy-task-1.fbx' },
        ],
      })
    })

    it('throws the task_error message for a FAILED task', async () => {
      const { adapter } = adapterWith(
        Response.json(
          motionTask({
            status: 'FAILED',
            task_error: { message: 'Prompt was flagged' },
          }),
        ),
      )

      await expect(adapter.get3dMotion('task-1')).rejects.toThrow(
        'Prompt was flagged',
      )
    })

    it('throws when a SUCCEEDED task has no motion_url', async () => {
      const { adapter } = adapterWith(
        Response.json(motionTask({ status: 'SUCCEEDED', progress: 100 })),
      )

      await expect(adapter.get3dMotion('task-1')).rejects.toThrow(
        'Meshy task task-1 succeeded but has no motion_url',
      )
    })
  })

  it('cancel deletes a PENDING task', async () => {
    const { adapter, requests } = adapterWith(
      Response.json(motionTask({ status: 'PENDING' })),
      new Response(null, { status: 200 }),
    )

    await cancel3dMotionJob({ adapter, jobId: 'task-1' })
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${TASK_URL}`,
      `DELETE ${TASK_URL}`,
    ])
  })

  it('cancel throws a clear error for a running task and sends no DELETE', async () => {
    const { adapter, requests } = adapterWith(Response.json(motionTask()))

    await expect(
      cancel3dMotionJob({ adapter, jobId: 'task-1' }),
    ).rejects.toThrow(
      'Meshy task task-1 is already running and cannot be canceled',
    )
    expect(requests.map(({ method }) => method)).toEqual(['GET'])
  })

  it('cancel keeps a finished clip: no DELETE', async () => {
    const { adapter, requests } = adapterWith(Response.json(succeededTask))

    await cancel3dMotionJob({ adapter, jobId: 'task-1' })
    expect(requests.map(({ method }) => method)).toEqual(['GET'])
  })
})
