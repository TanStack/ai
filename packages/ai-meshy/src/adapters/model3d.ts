import { BaseModel3dAdapter } from '@tanstack/ai/adapters'
import {
  fileReferenceFor,
  isFileSource,
  resolveMediaPrompt,
} from '@tanstack/ai'
import {
  cancelMeshyTask,
  createMeshyClient,
  mapMeshyStatus,
  meshyTaskPath,
} from '../client'
import { MESHY_ENDPOINT_PATHS, MESHY_PROMPT_ROUTES } from '../model-meta'
import type {
  ContentPartSource,
  ImagePart,
  MediaInputMetadata,
  MediaPrompt,
  Model3dFile,
  Model3dFileRole,
  Model3dFormat,
  Model3dGenerationOptions,
  Model3dPart,
} from '@tanstack/ai'
import type { MeshyAdapterConfig, MeshyClient, MeshyTask } from '../client'
import type {
  MeshyAiModelFor,
  MeshyInlineMeshData,
  MeshyMeshFileField,
  MeshyModel3dEndpoint,
  MeshyModel3dInputModalities,
  MeshyModel3dProviderOptions,
} from '../model-meta'

/**
 * Maps a mesh source to Meshy request fields.
 *
 * - A `url` source goes to `model_url`.
 * - A `data` source goes to `model_url` as a data URI. With `inlineData`
 *   `'any'`, the URI is `data:application/octet-stream;base64,<value>` for
 *   every format. With `'gltf'` or `'glb'`, the URI keeps the glTF MIME type,
 *   and any other format throws (send it as a URL).
 * - A `file` source is a Meshy task id and goes to `fileField`. A handle from
 *   another provider throws.
 *
 * @param source - The source of a `model3d` part.
 * @param fileField - The field for a Meshy task id, for example
 *   `'input_task_id'`.
 * @param inlineData - The mesh formats that the endpoint takes in a data URI.
 *
 * @example
 * meshyMeshSourceFields(
 *   { type: 'file', value: 'task-1', provider: 'meshy' },
 *   'input_task_id',
 * )
 * // { input_task_id: 'task-1' }
 *
 * @experimental Meshy support is experimental and may change.
 */
export function meshyMeshSourceFields(
  source: ContentPartSource,
  fileField: MeshyMeshFileField,
  inlineData: MeshyInlineMeshData = 'any',
) {
  if (isFileSource(source)) {
    return { [fileField]: fileReferenceFor(source, 'meshy') }
  }
  if (source.type === 'url') return { model_url: source.value }
  if (inlineData === 'any') {
    return { model_url: `data:application/octet-stream;base64,${source.value}` }
  }
  return {
    model_url: `data:${gltfMimeType(source.mimeType, inlineData)};base64,${source.value}`,
  }
}

const GLB_MIME_TYPE = 'model/gltf-binary'
const GLTF_MIME_TYPE = 'model/gltf+json'

// The MIME type for a GLB or glTF data URI. A generic binary type counts as
// GLB. Other mesh formats throw, because Meshy reads them only from a URL.
function gltfMimeType(mimeType: string, inlineData: 'gltf' | 'glb') {
  const isGenericBinary =
    mimeType === '' || mimeType === 'application/octet-stream'
  if (mimeType === GLB_MIME_TYPE || isGenericBinary) return GLB_MIME_TYPE
  if (mimeType === GLTF_MIME_TYPE && inlineData === 'gltf')
    return GLTF_MIME_TYPE
  const accepted = inlineData === 'gltf' ? 'GLB or glTF' : 'GLB'
  throw new Error(
    `meshy: this endpoint takes only ${accepted} as inline data (received ${mimeType}). Send other formats as a url source.`,
  )
}

// An image as a URL or a data URI. Meshy has no file handles for images.
function imageSourceUrl(
  endpoint: MeshyModel3dEndpoint,
  source: ContentPartSource,
) {
  if (isFileSource(source)) {
    throw new Error(
      `meshy: ${endpoint} takes images as a url or data source, not a file source.`,
    )
  }
  if (source.type === 'url') return source.value
  return `data:${source.mimeType};base64,${source.value}`
}

function mapText(endpoint: MeshyModel3dEndpoint, text: string) {
  if (!text) return {}
  const field = MESHY_PROMPT_ROUTES[endpoint].text
  if (field === null) {
    throw new Error(
      `meshy: ${endpoint} takes no text prompt. Remove the text from the prompt.`,
    )
  }
  return { [field]: text }
}

function mapImages(
  endpoint: MeshyModel3dEndpoint,
  images: ReadonlyArray<ImagePart<MediaInputMetadata>>,
) {
  if (images.length === 0) return {}
  const route = MESHY_PROMPT_ROUTES[endpoint].image
  if (route === null) {
    throw new Error(`meshy: ${endpoint} takes no image prompt parts.`)
  }
  const urls = images.map((image) => imageSourceUrl(endpoint, image.source))
  const [first] = urls
  const isOneImage = urls.length === 1 && first !== undefined
  const isUpToFourImages = urls.length <= 4
  switch (route) {
    case 'reference_image_urls':
      if (urls.length > 5) {
        throw new Error(
          `meshy: ${endpoint} takes 1 to 5 images (received ${urls.length}).`,
        )
      }
      return { reference_image_urls: urls }
    case 'image_url':
    case 'texture_image_url':
      if (!isOneImage) {
        throw new Error(
          `meshy: ${endpoint} takes one image (received ${urls.length}).`,
        )
      }
      return { [route]: first }
    case 'image_urls':
      if (!isUpToFourImages) {
        throw new Error(
          `meshy: ${endpoint} takes 1 to 4 images (received ${urls.length}).`,
        )
      }
      return { image_urls: urls }
    case 'style':
      if (isOneImage) return { texture_image_url: first }
      if (!isUpToFourImages) {
        throw new Error(
          `meshy: ${endpoint} takes 1 style image or 2 to 4 views (received ${urls.length}).`,
        )
      }
      return { multiview_image_urls: urls }
    default: {
      const unknownRoute: never = route
      throw new Error(`meshy: unknown image route ${String(unknownRoute)}`)
    }
  }
}

function mapMesh(
  endpoint: MeshyModel3dEndpoint,
  meshes: ReadonlyArray<Model3dPart>,
) {
  if (meshes.length === 0) return {}
  const route = MESHY_PROMPT_ROUTES[endpoint].mesh
  if (route === null) {
    throw new Error(`meshy: ${endpoint} takes no model3d prompt part.`)
  }
  const [mesh, ...rest] = meshes
  if (!mesh || rest.length > 0) {
    throw new Error(
      `meshy: ${endpoint} takes one model3d prompt part (received ${meshes.length}).`,
    )
  }
  const needsTaskId = route.fileOnly && !isFileSource(mesh.source)
  if (needsTaskId) {
    throw new Error(
      `meshy: ${endpoint} takes the mesh only as a Meshy task id. Pass { type: 'file', value: '<task id>', provider: 'meshy' }.`,
    )
  }
  return meshyMeshSourceFields(mesh.source, route.fileField, route.inlineData)
}

// Maps a prompt to the request fields of an endpoint. It throws for a part
// that the endpoint cannot use, so no part is dropped without a warning.
function mapPromptToMeshyFields(
  endpoint: MeshyModel3dEndpoint,
  prompt: MediaPrompt,
) {
  const resolved = resolveMediaPrompt(prompt)
  const hasUnsupportedParts =
    resolved.videos.length > 0 || resolved.audios.length > 0
  if (hasUnsupportedParts) {
    throw new Error(
      `meshy: ${endpoint} takes text, image, and model3d prompt parts only. Remove the video and audio parts.`,
    )
  }
  return {
    ...mapText(endpoint, resolved.text),
    ...mapImages(endpoint, resolved.images),
    ...mapMesh(endpoint, resolved.models3d),
  }
}

// A Blender-only remesh or convert, and a depth-map relief, succeed at Meshy
// with no `Model3dFormat` file. Reject those options before the create POST.
// print-split always returns a GLB too, so it is not checked.
function assertCreatesRepresentableMesh(
  endpoint: MeshyModel3dEndpoint,
  modelOptions: object | undefined,
) {
  if (!modelOptions || endpoint === 'print-split') return
  const skipsModel =
    'should_generate_model' in modelOptions &&
    modelOptions.should_generate_model === false
  if (skipsModel) {
    throw new Error(
      `meshy: ${endpoint} with should_generate_model: false returns no 3D model file.`,
    )
  }
  const formats =
    'target_formats' in modelOptions &&
    Array.isArray(modelOptions.target_formats)
      ? modelOptions.target_formats
      : []
  const isBlendOnly =
    formats.length > 0 && formats.every((format) => format === 'blend')
  if (isBlendOnly) {
    throw new Error(
      `meshy: ${endpoint} with target_formats: ['blend'] returns no 3D model file.`,
    )
  }
}

// Meshy reads 2 to 4 retexture views only with `meshy-7` or `meshy-n1`, and
// never together with a text prompt.
function assertMultiviewRetexture(
  textureModel: string,
  promptFields: Record<string, unknown>,
) {
  if (!('multiview_image_urls' in promptFields)) return
  if (textureModel !== 'meshy-7' && textureModel !== 'meshy-n1') {
    throw new Error(
      `meshy: retexture with 2 to 4 images needs meshy3dModel('retexture', 'meshy-7') or 'meshy-n1'.`,
    )
  }
  if ('texture_prompt' in promptFields) {
    throw new Error('meshy: retexture takes 2 to 4 images or a text, not both.')
  }
}

const TEXTURED_GENERATION_ENDPOINTS: ReadonlySet<MeshyModel3dEndpoint> =
  new Set(['text-to-3d', 'image-to-3d', 'multi-image-to-3d'])

// Meshy v2 needs a `texture_model` on a textured generation, and has no
// default. This picks the one Meshy v1 used: `meshy-6-lite` for that model,
// else `meshy-7`. A `texture_model` in modelOptions still wins.
function textureModelDefault(
  endpoint: MeshyModel3dEndpoint,
  aiModel: string | undefined,
  modelOptions: object | undefined,
) {
  if (!TEXTURED_GENERATION_ENDPOINTS.has(endpoint)) return {}
  const skipsTexture =
    modelOptions !== undefined &&
    'should_texture' in modelOptions &&
    modelOptions.should_texture === false
  if (skipsTexture) return {}
  const isLite = aiModel === 'meshy-6-lite' && endpoint !== 'multi-image-to-3d'
  return { texture_model: isLite ? 'meshy-6-lite' : 'meshy-7' }
}

const TEXT_TO_3D_MODES: Partial<
  Record<MeshyModel3dEndpoint, 'preview' | 'refine'>
> = {
  'text-to-3d-preview': 'preview',
  'text-to-3d-refine': 'refine',
}

type MeshyModelUrlKey =
  | Model3dFormat
  | 'mtl'
  | 'vox'
  | 'blend'
  | 'pre_remeshed_glb'

type MeshyUrls<K extends string> = Partial<Record<K, string | null>>

/** The `output` fields of a Meshy v2 3D task that the result mapper reads. */
interface MeshyModel3dOutput {
  model_urls?: MeshyUrls<MeshyModelUrlKey> | null
  texture_urls?: Array<MeshyUrls<string>> | null
  thumbnail_url?: string | null
  /** The Meshy 7.5 low-poly copy, with `add_low_poly`. */
  low_poly?: { model_urls?: MeshyUrls<MeshyModelUrlKey> | null } | null
  rigged_character_glb_url?: string | null
  rigged_character_fbx_url?: string | null
  basic_animations?: MeshyUrls<string> | null
  animation_glb_url?: string | null
  animation_fbx_url?: string | null
  processed_usdz_url?: string | null
  processed_armature_fbx_url?: string | null
  processed_animation_fps_fbx_url?: string | null
}

interface MeshyModel3dTask extends MeshyTask {
  output?: MeshyModel3dOutput | null
}

/**
 * The `model_urls` keys in the order the result lists them. `pre_remeshed_glb`
 * is a GLB mesh, so it gets the format `glb`. `mtl`, `vox`, and `blend` are not
 * a `Model3dFormat`, so their files have no format.
 */
const MODEL_URL_KEYS: ReadonlyArray<
  [key: MeshyModelUrlKey, format: Model3dFormat | undefined]
> = [
  ['glb', 'glb'],
  ['gltf', 'gltf'],
  ['fbx', 'fbx'],
  ['usdz', 'usdz'],
  ['obj', 'obj'],
  ['stl', 'stl'],
  ['3mf', '3mf'],
  ['pre_remeshed_glb', 'glb'],
  ['blend', undefined],
  ['vox', undefined],
  ['mtl', undefined],
]

// The format of a rigging or animation URL, from its `_glb_` or `_fbx_` part.
function formatOfResultUrlKey(key: string) {
  if (key.endsWith('glb_url')) return 'glb'
  if (key.endsWith('fbx_url')) return 'fbx'
  if (key.endsWith('usdz_url')) return 'usdz'
  return undefined
}

// Every non-empty file URL of a task output. Meshy sends '' or null for a
// file it did not make (for example the walk clip of a quadruped rig), so
// those are skipped. The Meshy 7.5 low-poly copy has the role 'low-poly'.
function collectFiles(output: MeshyModel3dOutput) {
  const files: Array<Model3dFile> = []
  const add = (
    url: string | null | undefined,
    role: Model3dFileRole,
    format: Model3dFormat | undefined,
  ) => {
    if (!url) return
    files.push({ url, role, ...(format ? { format } : {}) })
  }

  // Meshy does not say whether a mesh has PBR maps, so every mesh is 'base'.
  // The OBJ material file (mtl) goes with the textures.
  const addMeshes = (
    modelUrls: MeshyUrls<MeshyModelUrlKey>,
    role: Model3dFileRole,
  ) => {
    for (const [key, format] of MODEL_URL_KEYS) {
      add(modelUrls[key], key === 'mtl' ? 'texture' : role, format)
    }
  }
  addMeshes(output.model_urls ?? {}, 'base')
  addMeshes(output.low_poly?.model_urls ?? {}, 'low-poly')

  add(output.rigged_character_glb_url, 'rigged', 'glb')
  add(output.rigged_character_fbx_url, 'rigged', 'fbx')
  const animationUrls = Object.entries({
    ...output.basic_animations,
    animation_glb_url: output.animation_glb_url,
    animation_fbx_url: output.animation_fbx_url,
    processed_usdz_url: output.processed_usdz_url,
    processed_armature_fbx_url: output.processed_armature_fbx_url,
    processed_animation_fps_fbx_url: output.processed_animation_fps_fbx_url,
  })
  for (const [key, url] of animationUrls) {
    add(url, 'animation', formatOfResultUrlKey(key))
  }

  const textureSets = output.texture_urls ?? []
  for (const textureSet of textureSets) {
    const textureUrls = Object.values(textureSet)
    for (const url of textureUrls) add(url, 'texture', undefined)
  }
  return files
}

/** A file with a format, so it can be the main model file. */
function isMeshFile(
  file: Model3dFile,
): file is Model3dFile & { format: Model3dFormat } {
  return file.format !== undefined
}

/**
 * Maps a finished Meshy task to a `Model3dResult`. `url` is the first GLB
 * that is not `'low-poly'`, else the first such mesh file. Throws when the
 * task has no mesh file.
 */
function mapMeshyTaskToModel3dResult(jobId: string, task: MeshyModel3dTask) {
  const output = task.output ?? {}
  const files = collectFiles(output)
  const meshFiles = files.filter(isMeshFile)
  const preferred = meshFiles.filter((file) => file.role !== 'low-poly')
  const pool = preferred.length > 0 ? preferred : meshFiles
  const main = pool.find((file) => file.format === 'glb') ?? pool[0]
  if (!main) {
    throw new Error(`meshy: task ${jobId} returned no 3D model file.`)
  }
  return {
    jobId,
    url: main.url,
    format: main.format,
    files,
    ...(output.thumbnail_url ? { previewImageUrl: output.thumbnail_url } : {}),
  }
}

/**
 * Meshy 3D model adapter. One class runs every Meshy API v2 3D endpoint as a
 * task: text to 3D, image to 3D, multi-image to 3D, model edit, retexture,
 * remesh, convert, resize, UV unwrap, rigging, animation, relief, and the 3D
 * print endpoints.
 *
 * The endpoint is the adapter model. Text, image, and `model3d` prompt parts
 * go to the request fields of the endpoint. A `model3d` part with a `file`
 * source is a Meshy task id, so one result can feed the next step.
 *
 * @experimental Meshy support is experimental and may change.
 */
export class MeshyModel3dAdapter<
  E extends MeshyModel3dEndpoint,
> extends BaseModel3dAdapter<
  E,
  MeshyModel3dProviderOptions<E>,
  Record<E, MeshyModel3dProviderOptions<E>>,
  Record<E, MeshyModel3dInputModalities<E>>
> {
  readonly name = 'meshy' as const
  // A `file` source is a Meshy task id.
  override readonly supportsFileSources = true
  private readonly client: MeshyClient
  private readonly aiModel: MeshyAiModelFor<E> | undefined

  constructor(
    endpoint: E,
    aiModel: MeshyAiModelFor<E> | undefined,
    config?: MeshyAdapterConfig<MeshyModel3dProviderOptions<E>>,
  ) {
    super({ defaultModelOptions: config?.defaultModelOptions }, endpoint)
    this.aiModel = aiModel
    this.client = createMeshyClient(config)
  }

  async create3dModelJob(
    options: Model3dGenerationOptions<MeshyModel3dProviderOptions<E>>,
  ) {
    const { modelOptions, logger } = options

    logger.request(
      `activity=generate3dModel provider=meshy model=${this.model}`,
      { provider: 'meshy', model: this.model },
    )

    try {
      assertCreatesRepresentableMesh(this.model, modelOptions)
      const mode = TEXT_TO_3D_MODES[this.model]
      const promptFields: Record<string, unknown> = mapPromptToMeshyFields(
        this.model,
        options.prompt,
      )
      // Meshy v2 Retexture names its model `texture_model`, and needs one.
      const isRetexture = this.model === 'retexture'
      const textureModel = this.aiModel ?? 'meshy-7'
      if (isRetexture && 'texture_image_url' in promptFields) {
        delete promptFields.texture_prompt
      }
      if (isRetexture) assertMultiviewRetexture(textureModel, promptFields)
      const modelField = isRetexture
        ? { texture_model: textureModel }
        : this.aiModel
          ? { ai_model: this.aiModel }
          : {}
      const body = {
        ...textureModelDefault(this.model, this.aiModel, modelOptions),
        ...(this.model === 'relief' ? { target_formats: ['glb', 'stl'] } : {}),
        ...modelOptions,
        ...promptFields,
        ...modelField,
        ...(mode ? { mode } : {}),
      }
      const { id } = await this.client.post<MeshyTask>(
        MESHY_ENDPOINT_PATHS[this.model],
        body,
        options.abortSignal,
      )
      return { jobId: id, model: this.model }
    } catch (error) {
      logger.errors('meshy.create3dModelJob fatal', {
        error,
        source: 'meshy.create3dModelJob',
      })
      throw error
    }
  }

  async get3dModelStatus(
    jobId: string,
    options?: { abortSignal?: AbortSignal },
  ) {
    const task = await this.client.get<MeshyTask>(meshyTaskPath(jobId), {
      signal: options?.abortSignal,
    })
    return { jobId, ...mapMeshyStatus(task) }
  }

  /**
   * Reads the finished task. A `FAILED` or `CANCELED` task throws with the
   * Meshy error message.
   */
  async get3dModel(jobId: string, options?: { abortSignal?: AbortSignal }) {
    const task = await this.client.get<MeshyModel3dTask>(meshyTaskPath(jobId), {
      signal: options?.abortSignal,
    })
    const { status, error } = mapMeshyStatus(task)
    if (status === 'failed') {
      throw new Error(`meshy: ${this.model} task ${jobId} failed: ${error}`)
    }
    return mapMeshyTaskToModel3dResult(jobId, task)
  }

  /**
   * Cancels a task. Meshy cancels and refunds only a `PENDING` task, so this
   * reads the task first:
   *
   * - `PENDING`: sends `DELETE`.
   * - Running: throws an `Error` that says so. The task finishes and is billed.
   * - Finished: does nothing. A `DELETE` would erase the paid model.
   *
   * A task that finishes between the read and the `DELETE` is still
   * deleted. This window is one request long.
   */
  async cancel3dModelJob(
    jobId: string,
    options?: { abortSignal?: AbortSignal },
  ) {
    await cancelMeshyTask(this.client, jobId, options?.abortSignal)
  }
}

type MeshyModel3dArgs<E extends MeshyModel3dEndpoint> =
  | [
      aiModel?: MeshyAiModelFor<E>,
      config?: MeshyAdapterConfig<MeshyModel3dProviderOptions<E>>,
    ]
  | [config?: MeshyAdapterConfig<MeshyModel3dProviderOptions<E>>]

/**
 * Create a Meshy 3D model adapter. It reads the API key from
 * `config.apiKey`, or from the `MESHY_API_KEY` environment variable.
 *
 * @param endpoint - The Meshy endpoint, for example `'image-to-3d'` or
 *   `'rigging'`. It types `modelOptions` and the prompt parts.
 * @param args - An optional Meshy `ai_model` (the `texture_model` for
 *   `retexture`), then an optional config (API key, base URL, headers, fetch,
 *   `defaultModelOptions`). Only endpoints with an `ai_model` take the model.
 *   Without a model, the config can be the second argument.
 *
 * @example
 * ```ts
 * import { generate3dModel } from '@tanstack/ai'
 * import { meshy3dModel } from '@tanstack/ai-meshy'
 *
 * const mesh = await generate3dModel({
 *   adapter: meshy3dModel('image-to-3d', 'meshy-7.5'),
 *   threadId: 'thread-1',
 *   prompt: [
 *     { type: 'image', source: { type: 'url', value: 'https://example.com/knight.png' } },
 *   ],
 *   wait: true,
 * })
 *
 * const rig = await generate3dModel({
 *   adapter: meshy3dModel('rigging'),
 *   threadId: 'thread-1',
 *   prompt: [
 *     { type: 'model3d', source: { type: 'file', value: mesh.jobId, provider: 'meshy' } },
 *   ],
 *   wait: true,
 * })
 * ```
 *
 * @experimental Meshy support is experimental and may change.
 */
export function meshy3dModel<E extends MeshyModel3dEndpoint>(
  endpoint: E,
  ...args: MeshyModel3dArgs<E>
) {
  const [first, second] = args
  if (typeof first === 'object') {
    return new MeshyModel3dAdapter(endpoint, undefined, first)
  }
  return new MeshyModel3dAdapter(endpoint, first, second)
}
