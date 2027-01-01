import { generate3dModel } from '@tanstack/ai'
import { analyzeMeshyPrintability, meshy3dModel } from '@tanstack/ai-meshy'
import { test, expect } from './fixtures'
import type { APIRequestContext } from '@playwright/test'

const IMAGE_URL = 'https://example.com/chair.png'
const MESH_URL = 'https://example.com/chair.glb'
const IMAGE_TO_3D = 'fal-ai/hunyuan3d-v3/image-to-3d'
const RETEXTURE = 'fal-ai/trellis-2/retexture'

const imagePart = {
  type: 'image',
  source: { type: 'url', value: IMAGE_URL },
} as const
const meshPart = {
  type: 'model3d',
  source: { type: 'url', value: MESH_URL },
} as const

// The fake Meshy in the route creates these task ids (see the route file).
const MESHY_MESH_TASK = 'meshy-mesh-task'
const MESHY_RIG_TASK = 'meshy-rig-task'
const MESHY_ANIM_TASK = 'meshy-anim-task'
const MESHY_QUAD_TASK = 'meshy-quad-task'
const MESHY_EDIT_TASK = 'meshy-edit-task'
const MESHY_ASSETS = 'https://assets.meshy.ai/e2e'

// The fake Tripo in the route creates these task ids (see the route file).
const TRIPO_MESH_TASK = 'tripo-mesh-task'
const TRIPO_RIG_TASK = 'tripo-rig-task'
const TRIPO_ANIM_TASK = 'tripo-anim-task'
const TRIPO_ASSETS = 'https://assets.tripo3d.ai/e2e'
// The PNG signature as base64. The fake Tripo records only the file name.
const PNG_BASE64 = 'iVBORw0KGgo='

interface StreamEvent {
  type: string
  name?: unknown
  value?: unknown
}

function isStreamEvent(value: unknown): value is StreamEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string'
  )
}

function parseSse(body: string) {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line): unknown => JSON.parse(line.slice('data:'.length).trim()))
    .filter(isStreamEvent)
}

function customEvents(events: Array<StreamEvent>) {
  return events.flatMap((event) =>
    event.type === 'CUSTOM' ? [{ name: event.name, value: event.value }] : [],
  )
}

/** The `GET` requests that read a Meshy v2 task `count` times. */
function meshyTaskReads(id: string, count: number) {
  return taskReads(`/v2/tasks/${id}`, count)
}

/** The `GET` requests that read a provider task `count` times. */
function taskReads(path: string, count: number) {
  return Array.from({ length: count }, () => ({ method: 'GET', path }))
}

/** The Meshy and Tripo steps that the route runs in wait mode. */
type ProviderWaitStep =
  | { provider: 'meshy'; step: 'image-to-3d'; imageUrl: string }
  | { provider: 'meshy'; step: 'text-to-3d'; prompt: string }
  | { provider: 'meshy'; step: 'model-edit'; jobId: string; prompt: string }
  | { provider: 'meshy'; step: 'rigging'; jobId: string }
  | { provider: 'tripo'; step: 'image-to-model'; imageBase64: string }
  | { provider: 'tripo'; step: 'rig'; jobId: string }

/** The Meshy and Tripo steps that the route runs in stream mode. */
type ProviderStreamStep =
  | {
      provider: 'meshy'
      step: 'animation'
      jobId: string
      actionIds: Array<number>
    }
  | { provider: 'tripo'; step: 'retarget'; jobId: string }

/** Posts one provider step and returns the status and the JSON body. */
async function postWait(request: APIRequestContext, data: ProviderWaitStep) {
  const res = await request.post('/api/3d-model', { data })
  const body: unknown = await res.json()
  return { status: res.status(), body }
}

/** Posts one provider step and returns the status and the SSE events. */
async function postStream(
  request: APIRequestContext,
  data: ProviderStreamStep,
) {
  const res = await request.post('/api/3d-model', { data })
  return { status: res.status(), events: parseSse(await res.text()) }
}

interface WaitBody {
  result?: { url: string; format: string; jobId: string }
  submitted?: Record<string, string>
  error?: string
}

/** Runs a `wait` request and returns the parsed JSON body. */
async function generateAndWait(
  request: APIRequestContext,
  model: string,
  prompt: ReadonlyArray<typeof imagePart | typeof meshPart>,
) {
  const res = await request.post('/api/3d-model', {
    data: { mode: 'wait', model, prompt },
  })
  const body: WaitBody = await res.json()
  expect(body.error ?? null).toBeNull()
  expect(res.status()).toBe(200)
  return body
}

test.describe('generate3dModel activity (fal)', () => {
  test('wait mode returns a GLB and sends the image as input_image_url', async ({
    request,
  }) => {
    const body = await generateAndWait(request, IMAGE_TO_3D, [imagePart])

    expect(body.result?.jobId).toBe('req-e2e')
    expect(body.result?.url).toBe('https://fal.media/files/e2e/model.glb')
    expect(body.result?.url.endsWith('.glb')).toBe(true)
    expect(body.result?.format).toBe('glb')
    expect(body.submitted).toEqual({ input_image_url: IMAGE_URL })
  })

  test('stream mode sends progress, then the result, then RUN_FINISHED', async ({
    request,
  }) => {
    const res = await request.post('/api/3d-model', {
      data: { mode: 'stream', model: IMAGE_TO_3D, prompt: [imagePart] },
    })
    expect(res.status()).toBe(200)
    const text = await res.text()

    const progressAt = text.indexOf('generation:progress')
    const resultAt = text.indexOf('generation:result')
    expect(progressAt).toBeGreaterThan(-1)
    expect(resultAt).toBeGreaterThan(progressAt)
    expect(text).toContain('https://fal.media/files/e2e/model.glb')
    expect(text).not.toContain('RUN_ERROR')
    expect(parseSse(text).at(-1)?.type).toBe('RUN_FINISHED')
  })

  test('sends a model3d prompt part to TRELLIS-2 retexture as mesh_url', async ({
    request,
  }) => {
    const body = await generateAndWait(request, RETEXTURE, [
      meshPart,
      imagePart,
    ])

    expect(body.submitted).toEqual({ mesh_url: MESH_URL, image_url: IMAGE_URL })
    expect(body.result?.format).toBe('glb')
  })
})

test('Meshy rejects an invalid print height before creating a task', async () => {
  let requests = 0
  await expect(
    analyzeMeshyPrintability({
      apiKey: 'e2e-dummy',
      model: meshPart.source,
      intendedPrintHeightMm: Infinity,
      fetch: async () => {
        requests++
        return new Response(null, { status: 400 })
      },
    }),
  ).rejects.toThrow(/intendedPrintHeightMm/)
  expect(requests).toBe(0)
})

test.describe('generate3dModel activity (meshy)', () => {
  test('image-to-3d sends the image, a default texture_model, and returns the low-poly copy', async ({
    request,
  }) => {
    const answer = await postWait(request, {
      provider: 'meshy',
      step: 'image-to-3d',
      imageUrl: IMAGE_URL,
    })

    expect(answer).toEqual({
      status: 200,
      body: {
        result: {
          jobId: MESHY_MESH_TASK,
          url: `${MESHY_ASSETS}/mesh.glb`,
          format: 'glb',
          files: [
            { url: `${MESHY_ASSETS}/mesh.glb`, role: 'base', format: 'glb' },
            { url: `${MESHY_ASSETS}/mesh.fbx`, role: 'base', format: 'fbx' },
            {
              url: `${MESHY_ASSETS}/low.glb`,
              role: 'low-poly',
              format: 'glb',
            },
          ],
          previewImageUrl: `${MESHY_ASSETS}/mesh.png`,
        },
        // Create, then IN_PROGRESS, SUCCEEDED, and the read of the result.
        meshyRequests: [
          {
            method: 'POST',
            path: '/v2/image-to-3d',
            body: {
              texture_model: 'meshy-7',
              add_low_poly: true,
              image_url: IMAGE_URL,
            },
          },
          ...meshyTaskReads(MESHY_MESH_TASK, 3),
        ],
      },
    })
  })

  test('text-to-3d runs Meshy T3 Preview in one task and returns the quad mesh', async ({
    request,
  }) => {
    const answer = await postWait(request, {
      provider: 'meshy',
      step: 'text-to-3d',
      prompt: 'a stone golem',
    })

    expect(answer).toEqual({
      status: 200,
      body: {
        result: {
          jobId: MESHY_QUAD_TASK,
          url: `${MESHY_ASSETS}/quad.glb`,
          format: 'glb',
          files: [
            { url: `${MESHY_ASSETS}/quad.glb`, role: 'base', format: 'glb' },
          ],
        },
        meshyRequests: [
          {
            method: 'POST',
            path: '/v2/text-to-3d',
            // Untextured, so no texture_model.
            body: {
              should_texture: false,
              target_polycount: 5000,
              prompt: 'a stone golem',
              ai_model: 'meshy-t3-preview',
            },
          },
          ...meshyTaskReads(MESHY_QUAD_TASK, 3),
        ],
      },
    })
  })

  test('model-edit sends the mesh task id and the shape prompt', async ({
    request,
  }) => {
    const answer = await postWait(request, {
      provider: 'meshy',
      step: 'model-edit',
      jobId: MESHY_QUAD_TASK,
      prompt: 'make the horns longer',
    })

    expect(answer).toEqual({
      status: 200,
      body: {
        result: {
          jobId: MESHY_EDIT_TASK,
          url: `${MESHY_ASSETS}/edit.glb`,
          format: 'glb',
          files: [
            { url: `${MESHY_ASSETS}/edit.glb`, role: 'base', format: 'glb' },
          ],
          previewImageUrl: `${MESHY_ASSETS}/edit.png`,
        },
        meshyRequests: [
          {
            method: 'POST',
            path: '/v2/model-edit',
            body: {
              prompt: 'make the horns longer',
              input_task_id: MESHY_QUAD_TASK,
            },
          },
          ...meshyTaskReads(MESHY_EDIT_TASK, 3),
        ],
      },
    })
  })

  test('rigging sends the mesh task id as input_task_id', async ({
    request,
  }) => {
    const answer = await postWait(request, {
      provider: 'meshy',
      step: 'rigging',
      jobId: MESHY_MESH_TASK,
    })

    expect(answer).toEqual({
      status: 200,
      body: {
        result: {
          jobId: MESHY_RIG_TASK,
          url: `${MESHY_ASSETS}/rig.glb`,
          format: 'glb',
          files: [
            { url: `${MESHY_ASSETS}/rig.glb`, role: 'rigged', format: 'glb' },
            { url: `${MESHY_ASSETS}/rig.fbx`, role: 'rigged', format: 'fbx' },
          ],
        },
        meshyRequests: [
          {
            method: 'POST',
            path: '/v2/rigging',
            body: { input_task_id: MESHY_MESH_TASK },
          },
          ...meshyTaskReads(MESHY_RIG_TASK, 3),
        ],
      },
    })
  })

  test('animation streams the clip and sends rig_task_id and action_ids', async ({
    request,
  }) => {
    const { status, events } = await postStream(request, {
      provider: 'meshy',
      step: 'animation',
      jobId: MESHY_RIG_TASK,
      actionIds: [1, 4],
    })
    expect(status).toBe(200)

    expect(customEvents(events)).toEqual([
      {
        name: 'generation:progress',
        value: { progress: 50, message: 'processing' },
      },
      {
        name: 'generation:progress',
        value: { progress: 100, message: 'completed' },
      },
      {
        name: 'generation:result',
        value: {
          jobId: MESHY_ANIM_TASK,
          url: `${MESHY_ASSETS}/anim.glb`,
          format: 'glb',
          files: [
            {
              url: `${MESHY_ASSETS}/anim.glb`,
              role: 'animation',
              format: 'glb',
            },
            {
              url: `${MESHY_ASSETS}/anim.fbx`,
              role: 'animation',
              format: 'fbx',
            },
          ],
        },
      },
      {
        name: 'meshy:requests',
        value: [
          {
            method: 'POST',
            path: '/v2/animations',
            body: { rig_task_id: MESHY_RIG_TASK, action_ids: [1, 4] },
          },
          ...meshyTaskReads(MESHY_ANIM_TASK, 3),
        ],
      },
    ])
    expect(events.at(-1)?.type).toBe('RUN_FINISHED')
  })
})

test.describe('generate3dModel activity (tripo)', () => {
  test('image-to-model uploads the image, then sends the file_token as input', async ({
    request,
  }) => {
    const answer = await postWait(request, {
      provider: 'tripo',
      step: 'image-to-model',
      imageBase64: PNG_BASE64,
    })

    expect(answer).toEqual({
      status: 200,
      body: {
        result: {
          jobId: TRIPO_MESH_TASK,
          url: `${TRIPO_ASSETS}/mesh.glb`,
          format: 'glb',
          files: [
            { url: `${TRIPO_ASSETS}/mesh.glb`, role: 'base', format: 'glb' },
          ],
          previewImageUrl: `${TRIPO_ASSETS}/mesh.png`,
        },
        // Upload, create, then running, success, and the read of the result.
        tripoRequests: [
          { method: 'POST', path: '/files', body: { upload: 'upload.png' } },
          {
            method: 'POST',
            path: '/generation/image-to-model',
            body: { input: 'file_e2e', model: 'v3.1-20260211' },
          },
          ...taskReads(`/tasks/${TRIPO_MESH_TASK}`, 3),
        ],
      },
    })
  })

  test('rig sends the mesh task id as input', async ({ request }) => {
    const answer = await postWait(request, {
      provider: 'tripo',
      step: 'rig',
      jobId: TRIPO_MESH_TASK,
    })

    expect(answer).toEqual({
      status: 200,
      body: {
        result: {
          jobId: TRIPO_RIG_TASK,
          url: `${TRIPO_ASSETS}/rig.glb`,
          format: 'glb',
          files: [
            { url: `${TRIPO_ASSETS}/rig.glb`, role: 'rigged', format: 'glb' },
          ],
        },
        tripoRequests: [
          {
            method: 'POST',
            path: '/animations/rig',
            body: { input: TRIPO_MESH_TASK },
          },
          ...taskReads(`/tasks/${TRIPO_RIG_TASK}`, 3),
        ],
      },
    })
  })

  test('retarget streams the clip and sends the rig task id and preset:walk', async ({
    request,
  }) => {
    const { status, events } = await postStream(request, {
      provider: 'tripo',
      step: 'retarget',
      jobId: TRIPO_RIG_TASK,
    })
    expect(status).toBe(200)

    expect(customEvents(events)).toEqual([
      {
        name: 'generation:progress',
        value: { progress: 50, message: 'processing' },
      },
      {
        name: 'generation:progress',
        value: { progress: 100, message: 'completed' },
      },
      {
        name: 'generation:result',
        value: {
          jobId: TRIPO_ANIM_TASK,
          url: `${TRIPO_ASSETS}/walk.glb`,
          format: 'glb',
          files: [
            {
              url: `${TRIPO_ASSETS}/walk.glb`,
              role: 'animation',
              format: 'glb',
            },
          ],
        },
      },
      {
        name: 'tripo:requests',
        value: [
          {
            method: 'POST',
            path: '/animations/retarget',
            body: { animation: 'preset:walk', input: TRIPO_RIG_TASK },
          },
          ...taskReads(`/tasks/${TRIPO_ANIM_TASK}`, 3),
        ],
      },
    ])
    expect(events.at(-1)?.type).toBe('RUN_FINISHED')
  })
})

test('invalid polling intervals stop Meshy job submission', async () => {
  let requests = 0
  const adapter = meshy3dModel('text-to-3d', 'meshy-t3-preview', {
    apiKey: 'test',
    fetch: () => {
      requests++
      throw new Error('Unexpected Meshy request')
    },
  })

  await expect(
    generate3dModel({
      adapter,
      prompt: 'A cube',
      threadId: 'invalid-interval',
      wait: true,
      pollInterval: -1,
    }),
  ).rejects.toThrow('Invalid pollInterval')
  expect(requests).toBe(0)
})
