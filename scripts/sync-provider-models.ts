/**
 * Syncs modelschemas catalogs into native provider model-meta.ts files.
 *
 * For each synced provider, this script:
 * 1. Lists that provider's models from modelschemas (`@modelschemas/client`)
 * 2. Uses the native row's limits, modalities, capabilities and server tools.
 *    A field the row leaves `null` writes nothing, and a row that does not
 *    state text output for text or media input is skipped
 * 3. Identifies models missing from the provider's model-meta.ts
 * 4. Generates and inserts new model constants, array entries, and type map entries
 *
 * Usage:
 *   pnpm tsx scripts/sync-provider-models.ts
 *
 * Optional: MODELSCHEMAS_API_KEY raises the modelschemas rate limit.
 *
 * ## Providers deliberately NOT synced
 *
 * - **fal** — 1k+ model-grained endpoints. Endpoint types, image fields and
 *   video durations come from the modelschemas activity documents
 *   (`pnpm generate:provider-clients`). 3D uses `@fal-ai/client` types
 *   and `scripts/generate-fal-image-field-map.ts` for mesh fields.
 * - **elevenlabs** — id arrays, not ModelMeta constants; see
 *   `scripts/sync-elevenlabs-models.ts`.
 * - **bedrock** — ids are AWS-region-qualified; see
 *   `scripts/fetch-bedrock-models.ts`.
 * - **ollama**, **llmgateway**, **vercel-gateway** — different catalogs
 *   (local, aggregator, or their own fetch scripts).
 * - **lovable** — the adapter uses hand-curated model lists.
 * - **claude-code**, **codex**, **opencode**, **grok-build** — harness aliases.
 * BytePlus video/image duration and size tables stay hand-curated.
 */

import { execFileSync } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { alreadySynced, selectNativeInserts } from './model-sync/catalog'
import type { CatalogModel } from './model-sync/catalog'
import { toModelConstName } from './model-sync/ids'
import {
  applyChatModelCatalogInserts,
  insertConstants,
} from './model-sync/native-insert'
import { createSyncClient, fetchSyncCatalogs } from './model-sync/modelschemas'
import {
  SYNCED_PROVIDERS,
  buildAnthropicProviderOptionsType,
  buildProviderSupportsBody,
} from './model-sync/provider-supports'
import type { ArrayRef } from './model-sync/native-insert'
import type { SyncedProvider } from './model-sync/provider-supports'
import {
  anthropicReasoningShape,
  formatReasoningShape,
  openAIReasoningShape,
  reasoningShapeName,
} from './model-sync/reasoning-shapes'
import type { ReasoningShape } from './model-sync/reasoning-shapes'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

/** Seconds in 30 days — models older than this before the last sync are skipped */
const MAX_MODEL_AGE_SECONDS = 30 * 24 * 60 * 60
const LAST_RUN_FILE = resolve(ROOT, 'scripts/.sync-models-last-run')

interface ProviderConfig {
  packageName: string
  metaFile: string
  /** How array entries reference the constant, e.g. '.name' or '.id' */
  arrayRef: ArrayRef
  /** Which field name is used for context window size */
  contextField: 'context_window' | 'max_input_tokens'
  /** Name of the exported chat model array */
  chatArrayName: string
  /** Name of the provider options type map */
  providerOptionsTypeName: string
  /** Name of the input modalities type map */
  inputModalitiesTypeName: string
  /**
   * Name of the per-model tool-capabilities type map. Missing this lets
   * `ResolveToolCapabilities` fall back to `readonly []` and every provider
   * tool stops type-checking on the new model.
   */
  toolCapabilitiesTypeName?: string
  /**
   * Name of the runtime `Record<string, number>` mapping model id →
   * `max_output_tokens`, if the provider maintains one. Anthropic uses this to
   * default the required `max_tokens` request field to the model's real ceiling
   * (issue #849); other providers treat token limits as optional and omit it.
   */
  maxOutputTokensMapName?: string
  /**
   * Runtime set of models that accept tools plus `output_config.format` in
   * one request. New Anthropic ids are inserted here. `-fast` variants stay
   * out: fast mode is a request parameter, not a model id, and the model-meta
   * test expects every registered model in the set.
   */
  combinedToolsAndSchemaSetName?: string
  /**
   * The `const X = { [M.name]: M.reasoning }` map that the reasoning types
   * and `openAIModelRejectsSamplingParams` read. New reasoning models are
   * added to it, with their `reasoning` field.
   */
  reasoningMapName?: string
  /**
   * Runtime set of models that reject `temperature`, `top_p` and `top_k`.
   * The text adapter drops those keys for them. New Anthropic ids that list
   * no sampling parameter are inserted here.
   */
  samplingRejectingSetName?: string
  /** Valid input modality types for this provider's ModelMeta interface */
  validInputModalities: Array<InputModality>
  /** The satisfies type clause (after 'as const satisfies') */
  referenceSatisfies: string
  /** The type string for provider options map entries */
  referenceProviderOptionsEntry: string
  /** Whether the provider options type is a mapped type (skip insertion) */
  providerOptionsIsMappedType: boolean
  /** Raw-id prefixes to always skip */
  skipPatterns: Array<string>
  outputTokenField: 'max_output_tokens' | 'max_completion_tokens'
}

export const PROVIDER_MAP: Record<SyncedProvider, ProviderConfig> = {
  openai: {
    packageName: '@tanstack/ai-openai',
    metaFile: resolve(ROOT, 'packages/ai-openai/src/model-meta.ts'),
    arrayRef: '.name',
    contextField: 'context_window',
    chatArrayName: 'OPENAI_CHAT_MODELS',
    reasoningMapName: 'OPENAI_REASONING',
    providerOptionsTypeName: 'OpenAIChatModelProviderOptionsByName',
    inputModalitiesTypeName: 'OpenAIModelInputModalitiesByName',
    toolCapabilitiesTypeName: 'OpenAIChatModelToolCapabilitiesByName',
    validInputModalities: ['text', 'image', 'audio', 'video'],
    referenceSatisfies:
      'ModelMeta<OpenAIBaseOptions & OpenAIStructuredOutputOptions & OpenAIToolsOptions & OpenAIStreamingOptions & OpenAIMetadataOptions>',
    referenceProviderOptionsEntry:
      'OpenAIBaseOptions & OpenAIStructuredOutputOptions & OpenAIToolsOptions & OpenAIStreamingOptions & OpenAIMetadataOptions',
    providerOptionsIsMappedType: false,
    skipPatterns: [
      'gpt-4o',
      // ponytail: prefixes, because the catalog lists the Realtime and Live
      // models as chat models on chat/completions. They are not chat models
      // here: the realtime adapter has its own lists.
      'gpt-realtime',
      'gpt-live',
    ],
    outputTokenField: 'max_output_tokens',
  },
  anthropic: {
    packageName: '@tanstack/ai-anthropic',
    metaFile: resolve(ROOT, 'packages/ai-anthropic/src/model-meta.ts'),
    arrayRef: '.id',
    contextField: 'context_window',
    chatArrayName: 'ANTHROPIC_MODELS',
    reasoningMapName: 'ANTHROPIC_REASONING',
    samplingRejectingSetName: 'ANTHROPIC_MODELS_REJECTING_SAMPLING',
    providerOptionsTypeName: 'AnthropicChatModelProviderOptionsByName',
    inputModalitiesTypeName: 'AnthropicModelInputModalitiesByName',
    toolCapabilitiesTypeName: 'AnthropicChatModelToolCapabilitiesByName',
    maxOutputTokensMapName: 'ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS',
    combinedToolsAndSchemaSetName: 'ANTHROPIC_COMBINED_TOOLS_AND_SCHEMA_MODELS',
    validInputModalities: ['text', 'image', 'audio', 'video', 'document'],
    referenceSatisfies:
      'ModelMeta<AnthropicContainerOptions & AnthropicContextManagementOptions & AnthropicMCPOptions & AnthropicServiceTierOptions & AnthropicStopSequencesOptions & AnthropicToolChoiceOptions & AnthropicSamplingOptions>',
    referenceProviderOptionsEntry:
      'AnthropicContainerOptions & AnthropicContextManagementOptions & AnthropicMCPOptions & AnthropicServiceTierOptions & AnthropicStopSequencesOptions & AnthropicToolChoiceOptions & AnthropicSamplingOptions',
    providerOptionsIsMappedType: false,
    skipPatterns: [],
    outputTokenField: 'max_output_tokens',
  },
  gemini: {
    packageName: '@tanstack/ai-gemini',
    metaFile: resolve(ROOT, 'packages/ai-gemini/src/model-meta.ts'),
    arrayRef: '.name',
    contextField: 'max_input_tokens',
    chatArrayName: 'GEMINI_MODELS',
    providerOptionsTypeName: 'GeminiChatModelProviderOptionsByName',
    inputModalitiesTypeName: 'GeminiModelInputModalitiesByName',
    toolCapabilitiesTypeName: 'GeminiChatModelToolCapabilitiesByName',
    validInputModalities: ['text', 'image', 'audio', 'video', 'document'],
    referenceSatisfies:
      'ModelMeta<GeminiToolConfigOptions & GeminiSafetyOptions & GeminiCommonConfigOptions & GeminiCachedContentOptions & GeminiStructuredOutputOptions>',
    referenceProviderOptionsEntry:
      'GeminiToolConfigOptions & GeminiSafetyOptions & GeminiCommonConfigOptions & GeminiCachedContentOptions & GeminiStructuredOutputOptions',
    providerOptionsIsMappedType: false,
    skipPatterns: [
      'gemma-', // Gemma open-weights models, not Gemini models
    ],
    outputTokenField: 'max_output_tokens',
  },
  grok: {
    packageName: '@tanstack/ai-grok',
    metaFile: resolve(ROOT, 'packages/ai-grok/src/model-meta.ts'),
    arrayRef: '.name',
    contextField: 'context_window',
    chatArrayName: 'GROK_CHAT_MODELS',
    providerOptionsTypeName: 'GrokChatModelProviderOptionsByName',
    inputModalitiesTypeName: 'GrokModelInputModalitiesByName',
    toolCapabilitiesTypeName: 'GrokChatModelToolCapabilitiesByName',
    validInputModalities: ['text', 'image', 'audio', 'video', 'document'],
    referenceSatisfies: 'ModelMeta',
    referenceProviderOptionsEntry: 'GrokProviderOptions',
    providerOptionsIsMappedType: true,
    skipPatterns: [],
    outputTokenField: 'max_output_tokens',
  },
  groq: {
    packageName: '@tanstack/ai-groq',
    metaFile: resolve(ROOT, 'packages/ai-groq/src/model-meta.ts'),
    arrayRef: '.name',
    contextField: 'context_window',
    chatArrayName: 'GROQ_CHAT_MODELS',
    providerOptionsTypeName: 'GroqChatModelProviderOptionsByName',
    inputModalitiesTypeName: 'GroqModelInputModalitiesByName',
    toolCapabilitiesTypeName: 'GroqChatModelToolCapabilitiesByName',
    validInputModalities: ['text', 'image', 'audio'],
    referenceSatisfies: 'ModelMeta<GroqTextProviderOptions>',
    referenceProviderOptionsEntry: 'GroqTextProviderOptions',
    providerOptionsIsMappedType: true,
    skipPatterns: [],
    outputTokenField: 'max_completion_tokens',
  },
  mistral: {
    packageName: '@tanstack/ai-mistral',
    metaFile: resolve(ROOT, 'packages/ai-mistral/src/model-meta.ts'),
    arrayRef: '.name',
    contextField: 'context_window',
    chatArrayName: 'MISTRAL_CHAT_MODELS',
    providerOptionsTypeName: 'MistralChatModelProviderOptionsByName',
    inputModalitiesTypeName: 'MistralModelInputModalitiesByName',
    validInputModalities: ['text', 'image', 'audio', 'document'],
    referenceSatisfies: 'ModelMeta<MistralTextProviderOptions>',
    referenceProviderOptionsEntry: 'MistralTextProviderOptions',
    providerOptionsIsMappedType: false,
    skipPatterns: ['voxtral-', 'mistral-vibe', 'mistral-code-'],
    outputTokenField: 'max_completion_tokens',
  },
  byteplus: {
    packageName: '@tanstack/ai-byteplus',
    metaFile: resolve(ROOT, 'packages/ai-byteplus/src/model-meta.ts'),
    arrayRef: '.name',
    contextField: 'context_window',
    chatArrayName: 'BYTEPLUS_CHAT_MODELS',
    providerOptionsTypeName: 'BytePlusChatModelProviderOptionsByName',
    inputModalitiesTypeName: 'BytePlusModelInputModalitiesByName',
    validInputModalities: ['text', 'image', 'audio', 'video', 'document'],
    referenceSatisfies: 'ModelMeta',
    referenceProviderOptionsEntry: 'BytePlusTextProviderOptions',
    providerOptionsIsMappedType: true,
    skipPatterns: [],
    outputTokenField: 'max_output_tokens',
  },
}

type InputModality = 'text' | 'image' | 'audio' | 'video' | 'document'

const MODALITY_MAP: Record<string, InputModality> = {
  text: 'text',
  image: 'image',
  audio: 'audio',
  video: 'video',
  file: 'document',
  document: 'document',
}

/** Throws on a name it does not know, so a new modality needs a human. */
function mapInputModalities(modalities: Array<string>): Array<InputModality> {
  return modalities.map((m) => {
    const mapped = MODALITY_MAP[m.toLowerCase()]
    if (!mapped) throw new Error(`Unknown input modality '${m}'`)
    return mapped
  })
}

/** The `reasoning` field of a new model, for providers with a reasoning map. */
function reasoningShapeFor(
  model: CatalogModel,
  provider: SyncedProvider,
): ReasoningShape | undefined {
  if (provider === 'openai') {
    return openAIReasoningShape(model.reasoning?.efforts)
  }
  if (provider === 'anthropic') return anthropicReasoningShape(model.reasoning)
  return undefined
}

function providerOptionsEntryFor(
  model: CatalogModel,
  provider: SyncedProvider,
  config: ProviderConfig,
): string {
  if (provider === 'anthropic') return buildAnthropicProviderOptionsType(model)
  return config.referenceProviderOptionsEntry
}

function satisfiesClause(
  model: CatalogModel,
  provider: SyncedProvider,
  config: ProviderConfig,
): string {
  if (provider === 'anthropic') {
    return `ModelMeta<${buildAnthropicProviderOptionsType(model)}>`
  }
  return config.referenceSatisfies
}

function extractExistingModelIds(content: string): Set<string> {
  return new Set(
    Array.from(content.matchAll(/^\s+(?:name|id):\s*'([^']+)'/gm), (m) =>
      m[1]!.replaceAll('.', '-'),
    ),
  )
}

function extractExistingConstNames(content: string): Set<string> {
  return new Set(
    Array.from(
      content.matchAll(/^const\s+([A-Z][A-Z0-9_]+)\s*=/gm),
      (m) => m[1]!,
    ),
  )
}

async function readLastRunTimestamp(): Promise<number | null> {
  let content: string
  try {
    content = await readFile(LAST_RUN_FILE, 'utf-8')
  } catch (error) {
    // First run. Any other read error must not silently reset the cutoff.
    if (isNodeError(error) && error.code === 'ENOENT') return null
    throw error
  }
  const ts = parseInt(content.trim(), 10)
  if (isNaN(ts)) throw new Error(`${LAST_RUN_FILE} is not a timestamp`)
  return ts
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

async function writeLastRunTimestamp(now: number): Promise<void> {
  await writeFile(LAST_RUN_FILE, String(now) + '\n', 'utf-8')
}

function generateModelConstant(
  model: CatalogModel,
  provider: SyncedProvider,
  config: ProviderConfig,
): string {
  // `toModelConstName` throws on an id that is not safe to write into source.
  const constName = toModelConstName(model.rawId)

  const inputModalities = mapInputModalities(
    model.modalities?.input ?? [],
  ).filter((m) => config.validInputModalities.includes(m))

  const lines: Array<string> = []
  lines.push(`const ${constName} = {`)
  lines.push(`  name: '${model.rawId}',`)
  if (config.arrayRef === '.id') {
    lines.push(`  id: '${model.rawId}',`)
  }
  if (isPositive(model.contextWindow)) {
    lines.push(
      `  ${config.contextField}: ${formatNumber(model.contextWindow)},`,
    )
  }
  if (isPositive(model.maxOutput)) {
    lines.push(
      `  ${config.outputTokenField}: ${formatNumber(model.maxOutput)},`,
    )
  }
  lines.push(`  supports: {`)
  lines.push(buildProviderSupportsBody({ provider, model, inputModalities }))
  lines.push(`  },`)

  const shape = reasoningShapeFor(model, provider)
  if (shape) {
    lines.push(`  reasoning: ${reasoningShapeName(shape)},`)
  }

  lines.push(`} as const satisfies ${satisfiesClause(model, provider, config)}`)
  return lines.join('\n')
}

function isPositive(n: number | null): n is number {
  return n != null && n > 0
}

/** 1048576 → 1_048_576 */
function formatNumber(n: number): string {
  return n.toLocaleString('en-US').replaceAll(',', '_')
}

/** Every package with a changed file: this sync's and the fetch scripts'. */
function detectChangedPackages(): Set<string> {
  const diff = execFileSync(
    'git',
    ['diff', 'HEAD', '--name-only', '--', 'packages/'],
    { encoding: 'utf-8', cwd: ROOT },
  )
  const changed = new Set<string>()
  for (const match of diff.matchAll(/^packages\/([\w-]+)\//gm)) {
    changed.add(`@tanstack/${match[1]}`)
  }
  return changed
}

/** The provider's model-meta with its new models, or `null` when it has none. */
async function syncModelMeta(
  provider: SyncedProvider,
  rows: Array<CatalogModel>,
  cutoffTimestamp: number,
): Promise<{ content: string; added: number } | null> {
  const config = PROVIDER_MAP[provider]
  console.log(`\nProcessing provider: ${provider}`)
  console.log(`  Found ${rows.length} modelschemas models for '${provider}'`)

  let content = await readFile(config.metaFile, 'utf-8')
  const existingIds = extractExistingModelIds(content)
  const existingConstNames = extractExistingConstNames(content)
  console.log(
    `  Existing models in file: ${existingIds.size} IDs, ${existingConstNames.size} constants`,
  )

  const { inserts, skipped } = selectNativeInserts(
    rows,
    { ...config, provider, cutoffTimestamp },
    (rawId) => alreadySynced(rawId, existingIds, existingConstNames),
  )
  const skipCounts = Object.entries(skipped)
    .map(([reason, count]) => `${reason}=${count}`)
    .join(', ')
  if (skipCounts) console.log(`  Skipped: ${skipCounts}`)

  if (inserts.length === 0) {
    console.log('  No new models to add.')
    return null
  }

  console.log(`  Adding ${inserts.length} new models:`)
  for (const model of inserts) {
    console.log(`    - ${model.rawId} (${toModelConstName(model.rawId)})`)
  }

  const constants = inserts.map((model) =>
    generateModelConstant(model, provider, config),
  )
  // A reasoning shape constant the file does not have yet goes first, so
  // the model constants after it can point at it.
  const newShapes = new Map<string, string>()
  for (const model of inserts) {
    const shape = reasoningShapeFor(model, provider)
    if (!shape) continue
    const name = reasoningShapeName(shape)
    if (!new RegExp(`^const ${name} = `, 'm').test(content)) {
      newShapes.set(
        name,
        `const ${name} = ${formatReasoningShape(shape)} as const`,
      )
    }
  }

  content = insertConstants(content, [...newShapes.values(), ...constants])
  content = applyChatModelCatalogInserts(
    content,
    config,
    inserts.map((model) => ({
      constName: toModelConstName(model.rawId),
      providerOptionsEntry: providerOptionsEntryFor(model, provider, config),
      hasMaxOutputTokens: isPositive(model.maxOutput),
      reasons: reasoningShapeFor(model, provider) !== undefined,
      acceptsCombinedToolsAndSchema: !model.rawId.endsWith('-fast'),
    })),
  )
  return { content, added: inserts.length }
}

async function main() {
  const lastRun = await readLastRunTimestamp()
  const now = Math.floor(Date.now() / 1000)
  const cutoffTimestamp = (lastRun ?? now) - MAX_MODEL_AGE_SECONDS
  const cutoffDate = new Date(cutoffTimestamp * 1000)
    .toISOString()
    .split('T')[0]
  console.log(
    `Model age cutoff: ${cutoffDate} (skipping models released, or first seen, before this date)`,
  )

  const catalogs = await fetchSyncCatalogs(createSyncClient())
  const counts = Object.entries(catalogs)
    .map(([id, rows]) => `${id}=${rows.length}`)
    .join(', ')
  console.log(`Fetched modelschemas catalogs: ${counts}`)

  // Build every file before writing any. A provider that throws then leaves
  // no half-written sync behind for the workflow to commit.
  const writes: Array<{ metaFile: string; content: string }> = []
  let totalAdded = 0
  for (const provider of SYNCED_PROVIDERS) {
    const result = await syncModelMeta(
      provider,
      catalogs[provider],
      cutoffTimestamp,
    )
    if (!result) continue
    totalAdded += result.added
    writes.push({
      metaFile: PROVIDER_MAP[provider].metaFile,
      content: result.content,
    })
  }

  for (const { metaFile, content } of writes) {
    await writeFile(metaFile, content, 'utf-8')
    console.log(`Wrote updated file: ${metaFile}`)
  }
  console.log(`\nDone. Added ${totalAdded} new models total.`)

  await writeLastRunTimestamp(now)

  const changedPackages = detectChangedPackages()
  if (changedPackages.size > 0) {
    await createChangeset(changedPackages)
  }
}

async function createChangeset(changedPackages: Set<string>) {
  const changesetDir = resolve(ROOT, '.changeset')
  const existing = (await readdir(changesetDir)).find(
    (f) => f.startsWith('sync-models') && f.endsWith('.md'),
  )
  const changesetPath = resolve(changesetDir, existing ?? 'sync-models.md')
  if (existing) {
    const existingContent = await readFile(changesetPath, 'utf-8')
    for (const match of existingContent.matchAll(/'([^']+)':\s*patch/g)) {
      changedPackages.add(match[1]!)
    }
  }
  await writeFile(
    changesetPath,
    buildChangesetContent(changedPackages),
    'utf-8',
  )
  console.log(
    `\nChangeset ${existing ? 'updated' : 'created'}: ${changesetPath}`,
  )
  console.log(`  Packages: ${Array.from(changedPackages).sort().join(', ')}`)
}

const catalogByPackage = new Map<string, string>([
  ...Object.values(PROVIDER_MAP).map(
    ({ packageName }) => [packageName, 'modelschemas'] as const,
  ),
  ['@tanstack/ai-elevenlabs', 'modelschemas'],
  ['@tanstack/ai-llmgateway', 'LLM Gateway'],
  ['@tanstack/ai-neon', 'Neon AI Gateway'],
  ['@tanstack/ai-openrouter', 'OpenRouter'],
  ['@tanstack/ai-vercel-gateway', 'Vercel AI Gateway'],
])

export function buildChangesetContent(packages: Set<string>): string {
  const sorted = Array.from(packages).sort()
  const packageLines = sorted.map((pkg) => `'${pkg}': patch`).join('\n')
  const catalogs = new Set(
    sorted.map((pkg) => {
      const catalog = catalogByPackage.get(pkg)
      if (!catalog) {
        throw new Error(
          `No catalog name for ${pkg}. Add it to catalogByPackage.`,
        )
      }
      return catalog
    }),
  )
  const sources = new Intl.ListFormat('en').format(catalogs)
  return `---\n${packageLines}\n---\n\nUpdate model metadata from ${sources}\n`
}

// Run only as a script, so a test can import `PROVIDER_MAP`.
if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
