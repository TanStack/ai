---
title: Meshy
id: meshy-adapter
description: "Make textured GLB models from a prompt or a concept image with Meshy in TanStack AI with @tanstack/ai-meshy. Get quad meshes with Meshy T3 Preview and low-poly copies with Meshy 7.5, rig and animate a character from Meshy task ids, and make motion clips from text or a video."
keywords:
  - tanstack ai
  - meshy
  - 3d model generation
  - generate3dModel
  - text-to-3d
  - image-to-3d
  - meshy t3 preview
  - quad mesh
  - low poly
  - rigging
  - animation
  - motion generation
  - video-to-motion
  - generate3dMotion
  - glb
  - game assets
  - adapter
---

`meshy3dModel()` with `generate3dModel()` turns a text prompt or a concept image into a textured GLB. The `jobId` of one job is the input of the next job, so you can rig and animate a character with no upload. `meshy3dMotion()` makes motion clips from text or a video. The adapter has no chat.

> [!WARNING]
> 3D model generation and motion generation are experimental. The API can change. Meshy charges credits when it creates a task, and gives them back when the task fails.

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-meshy zod@4
vue: @tanstack/ai @tanstack/ai-meshy zod@4
solid: @tanstack/ai @tanstack/ai-meshy zod@4
svelte: @tanstack/ai @tanstack/ai-meshy zod@4
preact: @tanstack/ai @tanstack/ai-meshy zod@4
angular: @tanstack/ai @tanstack/ai-meshy zod@4
vanilla: @tanstack/ai @tanstack/ai-meshy zod@4
octane: @tanstack/ai @tanstack/ai-meshy zod@4

<!-- ::end:tabs -->

## 2. Set the API key

Create an API key in your [Meshy](https://www.meshy.ai) account settings. Put it in the environment of your server:

```bash
MESHY_API_KEY=your-meshy-key
```

`meshy3dModel` and `meshy3dMotion` read `MESHY_API_KEY`. To pass the key in code, set `apiKey` in the last argument:

```ts
import { meshy3dModel, meshy3dMotion } from '@tanstack/ai-meshy'

const apiKey = process.env.MESHY_API_KEY

const imageTo3d = meshy3dModel('image-to-3d', 'meshy-7.5', { apiKey })
const rigging = meshy3dModel('rigging', { apiKey })
const motion = meshy3dMotion('prime', { apiKey })
```

The first argument of `meshy3dModel` is the Meshy endpoint. The second argument is the Meshy `ai_model`. Only the endpoints that make a mesh or a texture take an `ai_model`. The others take the config as the second argument. See [Endpoints](#endpoints).

## 3. Make your first model

A game engine wants a light mesh with clean faces. `text-to-3d` with Meshy T3 Preview makes a textured mesh with quad faces from a prompt, in one job.

This script makes a treasure chest and saves the GLB next to the script:

```ts
import { writeFile } from 'node:fs/promises'
import { generate3dModel } from '@tanstack/ai'
import { meshy3dModel } from '@tanstack/ai-meshy'

const chest = await generate3dModel({
  adapter: meshy3dModel('text-to-3d', 'meshy-t3-preview'),
  prompt: 'A wooden treasure chest with iron bands, game asset',
  threadId: 'treasure-chest',
  wait: true,
  modelOptions: { target_polycount: 5_000, enable_pbr: true },
})

const response = await fetch(chest.url)
if (!response.ok) throw new Error(`Download failed: ${chest.url}`)
await writeFile('treasure-chest.glb', Buffer.from(await response.arrayBuffer()))
console.log('Saved treasure-chest.glb')
```

Run the script. The GLB uses triangles. For quad faces, set target_formats to fbx or obj and download that file.

What to know:

- `meshy-t3-preview` makes quad faces by default. `target_polycount` counts quads, from 100 to 15,000. For triangles, set `topology: 'triangle'`.
- The adapter sends `texture_model: 'meshy-7'`. To use another texture model, set `texture_model`. For a mesh with no texture, set `should_texture: false`.
- `jobId` is the Meshy task id. Pass it to the next job, for example `rigging`, so you upload nothing.
- Meshy keeps generated files for 3 days, on all plans except Enterprise. Copy each file that you want to keep.

### Get a low-poly copy

A high-detail mesh is too heavy for a game, but a low-poly mesh loses the detail. Meshy 7.5 makes both in one job. The low-poly copy has UVs and a normal map that keeps the detail.

```ts
import { generate3dModel } from '@tanstack/ai'
import { meshy3dModel } from '@tanstack/ai-meshy'

const statue = await generate3dModel({
  adapter: meshy3dModel('image-to-3d', 'meshy-7.5'),
  prompt: [
    {
      type: 'image',
      source: { type: 'url', value: 'https://example.com/concept/statue.png' },
    },
  ],
  threadId: 'statue',
  wait: true,
  modelOptions: { add_low_poly: true, low_poly_detail: 'high' },
})

const lowPoly = statue.files?.find((file) => file.role === 'low-poly')
console.log(statue.url) // The high-detail GLB
console.log(lowPoly?.url) // The low-poly GLB
```

You now have a high-detail statue and a game-ready copy from one concept image.

What to know:

- `add_low_poly` costs 10 more credits. It works with `'meshy-7.5'`, `'latest'`, or no `ai_model`, on `text-to-3d`, `image-to-3d`, and `multi-image-to-3d`.
- The low-poly copy has no color. To paint it, pass `lowPoly.url` as a `url` source to `retexture`.
- If the low-poly step fails, the job still succeeds with no `'low-poly'` file, and Meshy gives back the 10 credits.

## 4. Stream the job to the browser

Pass `stream: true`. The server submits the job, checks it, and streams each status to the browser. Meshy reports a progress number from 0 to 100.

This route takes one concept image. `image-to-3d` makes a textured model in one job.

Server route at `/api/generate/3d-model`:

```ts
import {
  generate3dModel,
  generationParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { meshy3dModel } from '@tanstack/ai-meshy'

export async function POST(request: Request) {
  const { input, threadId } = await generationParamsFromRequest(
    '3dModel',
    request,
  )
  const images = Array.isArray(input.prompt)
    ? input.prompt.filter((part) => part.type === 'image')
    : []
  if (images.length !== 1) {
    return new Response('Send one image.', { status: 400 })
  }

  const stream = generate3dModel({
    adapter: meshy3dModel('image-to-3d', 'meshy-7.5'),
    prompt: images,
    threadId,
    stream: true,
    abortSignal: request.signal,
    modelOptions: {
      topology: 'quad',
      target_polycount: 10_000,
      enable_pbr: true,
    },
  })
  return toServerSentEventsResponse(stream)
}
```

React component:

```tsx
import { useState } from 'react'
import { fetchServerSentEvents, useGenerate3dModel } from '@tanstack/ai-react'

const conceptUrl = 'https://example.com/concept/treasure-chest.png'

export function MeshyModel() {
  const [progress, setProgress] = useState(0)
  const { generate, result, isLoading, error } = useGenerate3dModel({
    connection: fetchServerSentEvents('/api/generate/3d-model'),
    threadId: 'treasure-chest',
    onProgress: (value) => setProgress(value),
  })

  return (
    <div>
      <button
        onClick={() =>
          generate({
            prompt: [
              { type: 'image', source: { type: 'url', value: conceptUrl } },
            ],
          })
        }
        disabled={isLoading}
      >
        Generate model
      </button>
      {isLoading ? <p>Progress: {progress}%</p> : null}
      {error ? <p role="alert">{error.message}</p> : null}
      {result ? <a href={result.url}>Download the .{result.format} file</a> : null}
    </div>
  )
}
```

Click **Generate model**. The progress goes up to 100%, then the download link shows. To show the model in the page, use the three.js viewer from [3D Model Generation](../media/3d-model-generation#make-your-first-model).

If the browser closes the request, `generate3dModel()` asks Meshy to cancel the task. Meshy cancels only a task that waits in the queue. A running task finishes, and Meshy charges for it. The adapter reads the task before it cancels, so it almost never deletes a finished model. A task that finishes between that read and the cancel request can still be deleted.

A Meshy job can take longer than the default `timeout` of 10 minutes when Meshy is busy. Meshy says to wait up to 60 minutes. For long jobs, set a larger `timeout`, for example `timeout: 30 * 60_000`. A timeout does not stop a running task, so Meshy still charges for it.

## Rig and animate a character

Chain three jobs. Each job reads the result of the job before it from its task id:

1. `image-to-3d` makes the character mesh.
2. `rigging` adds a skeleton.
3. `animation` puts an action from the Meshy animation library on the rig.

```ts
import { generate3dModel } from '@tanstack/ai'
import { listMeshyAnimations, meshy3dModel } from '@tanstack/ai-meshy'

const threadId = 'knight'

const mesh = await generate3dModel({
  adapter: meshy3dModel('image-to-3d', 'meshy-7.5'),
  prompt: [
    {
      type: 'image',
      source: { type: 'url', value: 'https://example.com/concept/knight.png' },
    },
  ],
  threadId,
  wait: true,
  modelOptions: { pose_mode: 't-pose', topology: 'quad', target_polycount: 20_000 },
})

const rig = await generate3dModel({
  adapter: meshy3dModel('rigging'),
  prompt: [
    {
      type: 'model3d',
      source: { type: 'file', value: mesh.jobId, provider: 'meshy' },
    },
  ],
  threadId,
  wait: true,
  modelOptions: { animation_type: 'biped', height_meters: 1.8 },
})

const actions = await listMeshyAnimations({ category: 'WalkAndRun' })
const action = actions.find((item) => item.rigType === 'biped')
if (!action) throw new Error('No biped action in this category.')

const clip = await generate3dModel({
  adapter: meshy3dModel('animation'),
  prompt: [
    {
      type: 'model3d',
      source: { type: 'file', value: rig.jobId, provider: 'meshy' },
    },
  ],
  threadId,
  wait: true,
  modelOptions: { action_id: action.actionId },
})

console.log(rig.url) // The rigged GLB
console.log(clip.url) // The animated GLB
```

You now have a rigged knight and an animated knight, from one concept image.

What each result holds:

- `rig.url` is the rigged GLB. `rig.files` also has the rigged FBX, and basic walk and run clips with the role `'animation'`.
- `clip.url` is the animated GLB. `clip.files` also has the animated FBX.
- `animation` takes the rig only as a Meshy task id. A URL source throws before the job starts.

More options:

- Set `skeleton_template` on `rigging` to get a known skeleton, for example `'mixamo'` or `'ue5_mannequin'`.
- Set `action_ids` on `animation` to get up to 10 clips in one job.
- `listMeshyAnimations()` costs no credits. Each action has a `previewUrl`, an animated GIF of the action.

## Make a motion clip

`meshy3dMotion()` with `generate3dMotion()` turns a prompt into a skeletal animation clip. The clip is not on a character. For text to motion, `duration` is required: 2 to 10 seconds, in steps of 0.5.

```ts
import { writeFile } from 'node:fs/promises'
import { generate3dMotion, get3dMotionJobStatus } from '@tanstack/ai'
import { meshy3dMotion } from '@tanstack/ai-meshy'

const adapter = meshy3dMotion('prime')

const { jobId } = await generate3dMotion({
  adapter,
  threadId: 'knight-attacks',
  prompt: 'A knight raises a sword overhead with both hands and slams it down',
  duration: 4,
})

let status = await get3dMotionJobStatus({ adapter, jobId })
while (status.status === 'pending' || status.status === 'processing') {
  await new Promise((resolve) => setTimeout(resolve, 5000))
  status = await get3dMotionJobStatus({ adapter, jobId })
}

if (!status.motion) {
  throw new Error(status.error ?? 'Motion generation failed')
}

for (const asset of status.motion.assets) {
  const response = await fetch(asset.url)
  if (!response.ok) throw new Error(`Download failed: ${asset.url}`)
  const fileName = asset.fileName ?? `knight-attack.${asset.format}`
  await writeFile(fileName, Buffer.from(await response.arrayBuffer()))
  console.log(`Saved ${fileName}`)
}

console.log('Motion task id:', jobId)
```

The models:

| Model | Prompt | File | Use it for |
| --- | --- | --- | --- |
| `'prime'` | Text | FBX | A higher quality clip. Not in the EU, the UK, or South Korea. |
| `'swift'` | Text | BVH | A faster and cheaper clip |
| `'video'` | A video URL | GLB | A clip that copies the motion in a video |

### Copy the motion from a video

You have a video of the move, for example a dance that you filmed. `meshy3dMotion('video')` turns the video into a clip. The prompt is the URL of the video, and the clip is as long as the video:

```ts
import { generate3dMotion } from '@tanstack/ai'
import { meshy3dMotion } from '@tanstack/ai-meshy'

const job = await generate3dMotion({
  adapter: meshy3dMotion('video'),
  threadId: 'knight-dances',
  prompt: 'https://example.com/videos/dance.mp4',
})

console.log('Motion task id:', job.jobId)
```

Read the job with `get3dMotionJobStatus()`, as in the script above. The result is a GLB clip at 30 frames per second.

What to know:

- The video is an MP4, MOV, or AVI file, from 2 to 60 seconds and at most 200 MB. A data URI works too.
- Do not set `duration`. The adapter throws before the request if you do.
- Meshy charges 5 credits for each second of video.

To stream the job to a browser, use the same route and component as the other motion providers. See [Show the job in a browser](../media/motion-generation#show-the-job-in-a-browser).

### Put the clip on your rig

Pass the motion `jobId` from a text or a video motion job as `modelOptions.motion_task_id` to `meshy3dModel('animation')`. The rig is the `rigging` job from [Rig and animate a character](#rig-and-animate-a-character):

```ts
import { generate3dModel } from '@tanstack/ai'
import { meshy3dModel } from '@tanstack/ai-meshy'

// The ids from the rigging job and the motion job.
const rigJobId = 'your-rigging-task-id'
const motionJobId = 'your-motion-task-id'

const attack = await generate3dModel({
  adapter: meshy3dModel('animation'),
  prompt: [
    {
      type: 'model3d',
      source: { type: 'file', value: rigJobId, provider: 'meshy' },
    },
  ],
  threadId: 'knight-attacks',
  wait: true,
  modelOptions: { motion_task_id: motionJobId },
})

console.log(attack.url) // The knight, with the sword attack
```

Your knight now plays the attack from your prompt. The motion task must be complete, and the rig must be a biped.

## Endpoints

The first argument of `meshy3dModel()` picks the endpoint. TypeScript types the prompt parts and `modelOptions` for each endpoint.

| Endpoint | Prompt | `ai_model` |
| --- | --- | --- |
| `text-to-3d` | Text, plus one optional image for the textures | `'meshy-7.5'`, `'meshy-7.1'`, `'meshy-6'`, `'meshy-6-lite'`, `'meshy-t3-preview'`, `'meshy-t2.5'`, `'meshy-t2'`, `'latest'` |
| `image-to-3d` | One image, plus optional text for the textures | The same as `text-to-3d` |
| `multi-image-to-3d` | 1 to 4 images of one object, plus optional text | `'meshy-7.5'`, `'meshy-7.1'`, `'meshy-6'`, `'meshy-6-lite'`, `'latest'` |
| `retexture` | A mesh, plus text, or 1 image, or 2 to 4 views | `'meshy-7'`, `'meshy-n1'`, `'meshy-6-lite'`. This is the texture model. The default is `'meshy-7'`. |
| `model-edit` | An untextured mesh, text for the shape change, and 0 to 5 reference images | None. See [Meshy: Advanced](./meshy-advanced#edit-the-shape-with-text). |

Some models have extra rules:

- `'latest'` is Meshy 7.5. `'meshy-t3-preview'` makes quad faces.
- `'meshy-t2'` and `'meshy-t2.5'` are Smart Topology models.
- On a textured `text-to-3d`, `image-to-3d`, or `multi-image-to-3d` job, the adapter sends `texture_model: 'meshy-7'`, or `'meshy-6-lite'` with that model. Set `texture_model` to change it.
- `retexture` with 2 to 4 views needs `'meshy-7'` or `'meshy-n1'`, and takes no text. The adapter throws before the request otherwise.

`text-to-3d-preview` and `text-to-3d-refine` run text to 3D as two jobs. Meshy stops them on March 15, 2027. Use `text-to-3d`.

These endpoints change a model that you already have. They take no `ai_model`:

- `rigging` and `animation`: see [Rig and animate a character](#rig-and-animate-a-character).
- `remesh`, `convert`, `resize`, `uv-unwrap`, and `model-edit`: see [Meshy: Advanced](./meshy-advanced#change-a-model).
- `print-repair`, `print-multi-color`, `print-split`, and `relief`: see [Meshy: Advanced](./meshy-advanced#prepare-a-model-for-a-3d-printer).

A mesh is a `model3d` part. Its source can be:

- `{ type: 'file', value: jobId, provider: 'meshy' }`: the result of an earlier Meshy job. Use this to chain jobs.
- A `url` or `data` source: a mesh file of your own. `text-to-3d-refine`, `animation`, and `print-split` take only a task id.

For checks from another request, cancel, the 3D print helpers, and bring your own key, see [Meshy: Advanced](./meshy-advanced).
