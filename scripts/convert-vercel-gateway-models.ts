/**
 * Converts Vercel AI Gateway catalog rows into packages/ai-vercel-gateway/src/model-meta.ts.
 *
 * Usage:
 *   pnpm tsx scripts/convert-vercel-gateway-models.ts
 */

import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { models } from './vercel-gateway.models'
import {
  reasoningShapeName,
  reasoningShapeTable,
} from './model-sync/reasoning-shapes'
import type { VercelGatewayCatalogModel } from './vercel-gateway.models'
import type { ModelReasoning } from '@tanstack/ai'
import type { ReasoningShape } from './model-sync/reasoning-shapes'

const __dirname = dirname(fileURLToPath(import.meta.url))
const OUTPUT_PATH = resolve(
  __dirname,
  '../packages/ai-vercel-gateway/src/model-meta.ts',
)

type CatalogKind =
  | 'language'
  | 'embedding'
  | 'image'
  | 'speech'
  | 'transcription'
  | 'video'
  | 'reranking'
  | 'evaluation'
  | 'realtime'
  | 'other'

const TYPE_ALIASES: Record<string, CatalogKind> = {
  language: 'language',
  chat: 'language',
  embedding: 'embedding',
  embeddings: 'embedding',
  image: 'image',
  speech: 'speech',
  transcription: 'transcription',
  video: 'video',
  reranking: 'reranking',
  rerank: 'reranking',
  evaluation: 'evaluation',
  realtime: 'realtime',
}

export function classifyModel(model: VercelGatewayCatalogModel): CatalogKind {
  const type =
    typeof model.type === 'string' ? model.type.trim().toLowerCase() : ''
  if (type.length > 0) {
    return Object.hasOwn(TYPE_ALIASES, type) ? TYPE_ALIASES[type]! : 'other'
  }

  const id = model.id
  if (/embed/i.test(id)) return 'embedding'
  if (/image|dall-e|imagen|flux|seedream/i.test(id)) return 'image'
  if (/rerank/i.test(id)) return 'reranking'
  if (/video|veo|sora|seedance/i.test(id)) return 'video'
  return 'language'
}

type InputModality = 'text' | 'image' | 'audio' | 'video' | 'document'

const INPUT_MODALITY_ORDER: Array<InputModality> = [
  'text',
  'image',
  'document',
  'audio',
  'video',
]

// `chat({ reasoning })` owns reasoning, so its params are not model options.
const EXCLUDED_PARAMS = new Set([
  'tools',
  'tool_choice',
  'reasoning',
  'include_reasoning',
  'reasoning_effort',
])

const PARAM_NAME_MAP: Record<string, Array<string>> = {
  max_tokens: ['max_tokens', 'max_output_tokens'],
  max_completion_tokens: ['max_completion_tokens', 'max_output_tokens'],
  temperature: ['temperature'],
  top_p: ['top_p'],
  stop: ['stop'],
  seed: ['seed'],
  frequency_penalty: ['frequency_penalty'],
  presence_penalty: ['presence_penalty'],
  response_format: ['response_format'],
  structured_outputs: ['structured_outputs'],
}

function formatStringArray(ids: Array<string>): string {
  if (ids.length === 0) {
    return '[] as const'
  }
  return `[\n${ids.map((id) => `  ${JSON.stringify(id)},`).join('\n')}\n] as const`
}

function mapInputModality(modality: string): InputModality | null {
  const mapping: Record<string, InputModality> = {
    text: 'text',
    image: 'image',
    audio: 'audio',
    video: 'video',
    pdf: 'document',
    file: 'document',
    document: 'document',
  }
  return mapping[modality.toLowerCase()] ?? null
}

function uniqueSorted(values: Iterable<string>): Array<string> {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}

function inputModalitiesFor(
  model: VercelGatewayCatalogModel,
): Array<InputModality> {
  const mapped = (model.modalities?.input ?? [])
    .map(mapInputModality)
    .filter((modality): modality is InputModality => modality !== null)
  if (!mapped.includes('text')) {
    mapped.unshift('text')
  }
  return INPUT_MODALITY_ORDER.filter((modality) => mapped.includes(modality))
}

function optionKeysFor(model: VercelGatewayCatalogModel): Array<string> {
  const keys = new Set<string>()
  for (const param of model.supported_parameters ?? []) {
    if (EXCLUDED_PARAMS.has(param)) continue
    const mapped = PARAM_NAME_MAP[param] ?? [param]
    for (const key of mapped) keys.add(key)
  }
  return [...keys]
}

function formatOptionType(keys: Array<string>): string {
  if (keys.length === 0) {
    return 'VercelGatewayCommonOptions'
  }
  return `VercelGatewayCommonOptions & Pick<VercelGatewayBaseOptions, ${keys
    .map((key) => `'${key}'`)
    .join(' | ')}>`
}

function formatModalitiesType(modalities: Array<InputModality>): string {
  return `readonly [${modalities.map((modality) => `'${modality}'`).join(', ')}]`
}

function formatModelList(
  constName: string,
  typeName: string,
  ids: Array<string>,
) {
  return `export const ${constName} = ${formatStringArray(ids)}

export type ${typeName} = (typeof ${constName})[number]`
}

/** A literal union of the values, or the loose type when the catalog has none. */
function formatUnion(
  values: ReadonlyArray<string | number> | undefined,
  fallback: 'string' | 'number',
) {
  if (!values || values.length === 0) return fallback
  return values.map((value) => JSON.stringify(value)).join(' | ')
}

// Core video prompts take media parts only (`MediaPromptModality`), so text and
// documents are dropped. `modalities.input` misses image input on many
// image-to-video rows, so the `input_limits` keys count too.
const VIDEO_PROMPT_MODALITIES = new Set<InputModality>([
  'image',
  'audio',
  'video',
])

function videoInputModalitiesFor(model: VercelGatewayCatalogModel) {
  const names = [
    ...(model.modalities?.input ?? []),
    ...Object.keys(model.video_capabilities?.input_limits ?? {}),
  ]
  const mapped = names.map(mapInputModality)
  return INPUT_MODALITY_ORDER.filter(
    (modality) =>
      VIDEO_PROMPT_MODALITIES.has(modality) && mapped.includes(modality),
  )
}

function formatVideoMaps(video: Array<VercelGatewayCatalogModel>) {
  const entries = (format: (model: VercelGatewayCatalogModel) => string) =>
    video
      .map((model) => `  ${JSON.stringify(model.id)}: ${format(model)}`)
      .join('\n')

  return `/**
 * Each video model's aspect ratios, the core \`size\` field. A model with no
 * catalog data takes any \`string\`.
 */
export type VercelGatewayVideoModelSizeByName = {
${entries((model) => formatUnion(model.video_capabilities?.supported_aspect_ratios, 'string'))}
}

/**
 * Each video model's clip lengths in seconds. A model with no catalog data
 * takes any \`number\`.
 */
export type VercelGatewayVideoModelDurationByName = {
${entries((model) => formatUnion(model.video_capabilities?.supported_durations_seconds, 'number'))}
}

/** Each video model's output resolutions. */
export type VercelGatewayVideoModelResolutionByName = {
${entries((model) => formatUnion(model.video_capabilities?.supported_resolutions, 'string'))}
}

/** Each video model's media prompt inputs. Text prompts always work. */
export type VercelGatewayVideoModelInputModalitiesByName = {
${entries((model) => formatModalitiesType(videoInputModalitiesFor(model)))}
}

/**
 * Runtime map from video model id to its clip lengths in seconds, for
 * \`availableDurations()\`. An empty array means the catalog lists none.
 */
export const VERCEL_GATEWAY_VIDEO_DURATIONS: Readonly<
  Record<VercelGatewayVideoModel, ReadonlyArray<number>>
> = {
${entries((model) => `[${(model.video_capabilities?.supported_durations_seconds ?? []).join(', ')}],`)}
}`
}

/**
 * The `reasoning` block: each chat model's data for `chat({ reasoning })`.
 * The data comes from models.dev, which this script does not read, so the
 * entries of the current file are kept.
 */
function formatReasoning(
  chatIds: Array<string>,
  existing: Readonly<Record<string, ModelReasoning>>,
): string {
  const shapes: Array<ReasoningShape> = []
  const entries: Array<string> = []
  for (const id of chatIds) {
    const reasoning = existing[id]
    if (!reasoning) continue
    shapes.push(reasoning)
    entries.push(`  ${JSON.stringify(id)}: ${reasoningShapeName(reasoning)},`)
  }
  if (entries.length === 0) return ''
  return `
// Reasoning
//
// Each model's data for \`chat({ reasoning })\`: the levels it has, with the
// provider value for each, and whether it takes a thinking token budget. The
// data comes from models.dev. The generator that writes it comes with the
// model catalog later. Until then, scripts/convert-vercel-gateway-models.ts
// keeps the entries of the current file. Each model points at one shape.

${reasoningShapeTable(shapes).code}

const VERCEL_GATEWAY_REASONING = {
${entries.join('\n')}
} satisfies Partial<Record<VercelGatewayChatModel, ModelReasoning>>

/**
 * Each chat model's reasoning levels, and whether it takes a token budget,
 * for \`chat({ reasoning })\`. A model that is not here does not reason.
 */
export type VercelGatewayModelReasoningByName = {
  [K in keyof typeof VERCEL_GATEWAY_REASONING]: ModelReasoningCapability<
    (typeof VERCEL_GATEWAY_REASONING)[K]
  >
}

/**
 * Runtime map from chat model id to its reasoning data, for the text
 * adapters. An unknown id gives \`undefined\`: the adapter sends no reasoning
 * field.
 */
export const VERCEL_GATEWAY_MODEL_REASONING: Readonly<
  Record<string, ModelReasoning>
> = VERCEL_GATEWAY_REASONING
`
}

export function convertModels(
  existingReasoning: Readonly<Record<string, ModelReasoning>>,
  catalogModels: ReadonlyArray<VercelGatewayCatalogModel> = models,
): string {
  const byKind: Record<CatalogKind, Array<VercelGatewayCatalogModel>> = {
    language: [],
    embedding: [],
    image: [],
    speech: [],
    transcription: [],
    video: [],
    reranking: [],
    evaluation: [],
    realtime: [],
    other: [],
  }
  const providers = new Set<string>()
  const tags = new Set<string>()

  for (const model of catalogModels) {
    if (typeof model.owned_by === 'string' && model.owned_by.length > 0) {
      providers.add(model.owned_by)
    }
    const kind = classifyModel(model)
    byKind[kind].push(model)
    if (kind === 'language') {
      for (const tag of model.tags ?? []) tags.add(tag)
    }
  }

  const buckets = Object.values(byKind)
  for (const bucket of buckets) {
    bucket.sort((a, b) => a.id.localeCompare(b.id))
  }
  const idsOf = (kind: CatalogKind) => byKind[kind].map((model) => model.id)
  const chat = byKind.language
  const embedding = idsOf('embedding')
  const image = idsOf('image')

  if (chat.length === 0) {
    throw new Error(
      'Vercel AI Gateway catalog produced no chat models. Refusing to overwrite model-meta.ts.',
    )
  }
  if (embedding.length === 0) {
    throw new Error(
      'Vercel AI Gateway catalog produced no embedding models. Refusing to overwrite model-meta.ts.',
    )
  }
  if (image.length === 0) {
    throw new Error(
      'Vercel AI Gateway catalog produced no image models. Refusing to overwrite model-meta.ts.',
    )
  }

  // ponytail: empty speech/video/etc. lists are not fatal. They emit a valid
  // file, and the adapters' typecheck fails if a list they need goes empty.
  const counts = Object.entries(byKind)
    .map(
      ([kind, bucket]) =>
        `${kind === 'language' ? 'chat' : kind}=${bucket.length}`,
    )
    .join(' ')
  console.log(`Classified ${catalogModels.length} models: ${counts}`)

  const chatIds = chat.map((model) => model.id)
  const optionEntries = chat
    .map(
      (model) =>
        `  ${JSON.stringify(model.id)}: ${formatOptionType(optionKeysFor(model))}`,
    )
    .join('\n')
  const modalityEntries = chat
    .map(
      (model) =>
        `  ${JSON.stringify(model.id)}: ${formatModalitiesType(inputModalitiesFor(model))}`,
    )
    .join('\n')

  return `/**
 * This file is generated by scripts/convert-vercel-gateway-models.ts. Do not edit by hand.
 */

import type { ModelReasoning } from '@tanstack/ai'
import type { ModelReasoningCapability } from '@tanstack/ai/adapter-internals'
import type { VercelGatewayEmbeddingProviderOptions } from './embedding/embedding-provider-options'
import type {
  VercelGatewayImageProviderOptions,
  VercelGatewayImageSize,
} from './image/image-provider-options'
import type {
  VercelGatewayBaseOptions,
  VercelGatewayCommonOptions,
  VercelGatewayTextProviderOptions,
} from './text/text-provider-options'

export const VERCEL_GATEWAY_CHAT_MODELS = ${formatStringArray(chatIds)}

export type VercelGatewayChatModel = (typeof VERCEL_GATEWAY_CHAT_MODELS)[number]

export const VERCEL_GATEWAY_PROVIDERS = ${formatStringArray(uniqueSorted(providers))}

export type VercelGatewayProvider = (typeof VERCEL_GATEWAY_PROVIDERS)[number]

export const VERCEL_GATEWAY_MODEL_TAGS = ${formatStringArray(uniqueSorted(tags))}

export type VercelGatewayModelTag = (typeof VERCEL_GATEWAY_MODEL_TAGS)[number]

export const VERCEL_GATEWAY_EMBEDDING_MODELS = ${formatStringArray(embedding)}

export type VercelGatewayEmbeddingModel =
  (typeof VERCEL_GATEWAY_EMBEDDING_MODELS)[number]

export const VERCEL_GATEWAY_IMAGE_MODELS = ${formatStringArray(image)}

export type VercelGatewayImageModel =
  (typeof VERCEL_GATEWAY_IMAGE_MODELS)[number]

${formatModelList('VERCEL_GATEWAY_SPEECH_MODELS', 'VercelGatewaySpeechModel', idsOf('speech'))}

${formatModelList('VERCEL_GATEWAY_TRANSCRIPTION_MODELS', 'VercelGatewayTranscriptionModel', idsOf('transcription'))}

${formatModelList('VERCEL_GATEWAY_VIDEO_MODELS', 'VercelGatewayVideoModel', idsOf('video'))}

${formatModelList('VERCEL_GATEWAY_RERANKING_MODELS', 'VercelGatewayRerankingModel', idsOf('reranking'))}

${formatModelList('VERCEL_GATEWAY_EVALUATION_MODELS', 'VercelGatewayEvaluationModel', idsOf('evaluation'))}

${formatModelList('VERCEL_GATEWAY_REALTIME_MODELS', 'VercelGatewayRealtimeModel', idsOf('realtime'))}

export type VercelGatewayChatModelProviderOptionsByName = {
${optionEntries}
}

export type VercelGatewayModelInputModalitiesByName = {
${modalityEntries}
}

export type VercelGatewayChatModelToolCapabilitiesByName = {
  [K in VercelGatewayChatModel]: readonly []
}

export type VercelGatewayEmbeddingModelProviderOptionsByName = {
  [K in VercelGatewayEmbeddingModel]: VercelGatewayEmbeddingProviderOptions
}

export type VercelGatewayEmbeddingModelInputModalitiesByName = {
  [K in VercelGatewayEmbeddingModel]: readonly ['text']
}

export type VercelGatewayImageModelProviderOptionsByName = {
  [K in VercelGatewayImageModel]: VercelGatewayImageProviderOptions
}

export type VercelGatewayImageModelSizeByName = {
  [K in VercelGatewayImageModel]: VercelGatewayImageSize
}

export type VercelGatewayImageModelInputModalitiesByName = {
  [K in VercelGatewayImageModel]: readonly []
}

${formatVideoMaps(byKind.video)}

export type ResolveProviderOptions<TModel extends string> =
  TModel extends keyof VercelGatewayChatModelProviderOptionsByName
    ? VercelGatewayChatModelProviderOptionsByName[TModel]
    : TModel extends VercelGatewayEmbeddingModel
      ? VercelGatewayEmbeddingProviderOptions
      : TModel extends VercelGatewayImageModel
        ? VercelGatewayImageProviderOptions
        : VercelGatewayTextProviderOptions

export type ResolveInputModalities<TModel extends string> =
  TModel extends keyof VercelGatewayModelInputModalitiesByName
    ? VercelGatewayModelInputModalitiesByName[TModel]
    : readonly ['text']
${formatReasoning(chatIds, existingReasoning)}`
}

async function main() {
  // ponytail: preserved, not generated. The models.dev generator comes with the model catalog.
  const current = (await import(pathToFileURL(OUTPUT_PATH).href)) as {
    VERCEL_GATEWAY_MODEL_REASONING?: Readonly<Record<string, ModelReasoning>>
  }
  const file = convertModels(current.VERCEL_GATEWAY_MODEL_REASONING ?? {})
  await writeFile(OUTPUT_PATH, file, 'utf-8')
  console.log(`Model meta file written to ${OUTPUT_PATH}`)
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
