/**
 * `supports` blocks for newly synced native-provider models.
 *
 * Everything comes from the provider's own modelschemas row, with no second
 * source: input modalities, capability flags, whether the model reasons, and
 * its server tools. The tool lists here are not what a model has. They are the
 * tool kinds each adapter implements, so a tool the catalog states is written
 * only when the adapter can send it.
 */

import { hasCapability, reasons } from './catalog'
import type { CatalogModel } from './catalog'

export const SYNCED_PROVIDERS = [
  'openai',
  'anthropic',
  'gemini',
  'grok',
  'groq',
  'mistral',
  'byteplus',
] as const

export type SyncedProvider = (typeof SYNCED_PROVIDERS)[number]

export interface ProviderSupportsInput {
  provider: SyncedProvider
  model: CatalogModel
  /** The row's input modalities, as the provider's `ModelMeta` names them. */
  inputModalities: Array<string>
}

const ANTHROPIC_SERVER_TOOLS = [
  'web_search',
  'web_fetch',
  'code_execution',
  'computer',
  'computer_use',
  'computer_use_20251124',
  'computer_toolset',
  'bash',
  'text_editor',
  'memory',
]

const OPENAI_SERVER_TOOLS = [
  'web_search',
  'web_search_preview',
  'file_search',
  'image_generation',
  'code_interpreter',
  'mcp',
  'computer_use',
  'computer',
  'local_shell',
  'shell',
  'apply_patch',
]

const GEMINI_SERVER_TOOLS = [
  'code_execution',
  'file_search',
  'google_search',
  'google_maps',
  'url_context',
  'computer_use',
]

const GROK_SERVER_TOOLS = ['web_search', 'x_search', 'file_search', 'mcp']

// Claude names a computer tool by its version. The adapter has one kind for
// each version that a model accepts.
const ANTHROPIC_COMPUTER_KINDS: Record<string, string> = {
  computer_20241022: 'computer_use',
  computer_20250124: 'computer_use',
  computer_20251124: 'computer_use_20251124',
}

/**
 * The catalog's provider-native tool id as the adapter's tool kind:
 * `web_search_20250305` and `googleSearch` become `web_search` and
 * `google_search`.
 */
function toolKind(id: string): string {
  return (
    ANTHROPIC_COMPUTER_KINDS[id] ??
    id
      .replace(/_\d{8}$/, '')
      .replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
  )
}

// A stated kind that brings another with it. `computer` is the generic tool
// from `@tanstack/ai-computer-use`: every Claude model with a computer
// version has it. On OpenAI it goes with the older `computer_use` kind.
const ANTHROPIC_GOES_WITH: Record<string, string> = {
  computer_use: 'computer',
  computer_use_20251124: 'computer',
  computer_toolset: 'computer',
}
const OPENAI_GOES_WITH: Record<string, string> = { computer: 'computer_use' }

/**
 * The server tools the catalog states for this model, of those the adapter
 * implements. `serverTools: null` is unknown, and writes no tools.
 */
export function serverToolKinds(
  model: CatalogModel,
  implemented: Array<string>,
  goesWith: Record<string, string> = {},
): Array<string> {
  const stated = new Set((model.serverTools ?? []).map(toolKind))
  for (const kind of Array.from(stated)) {
    const extra = goesWith[kind]
    if (extra) stated.add(extra)
  }
  return implemented.filter((kind) => stated.has(kind))
}

function quoteList(values: Array<string>): string {
  return `[${values.map((value) => `'${value}'`).join(', ')}]`
}

const ANTHROPIC_BASE_OPTIONS = [
  'AnthropicContainerOptions',
  'AnthropicContextManagementOptions',
  'AnthropicMCPOptions',
  'AnthropicServiceTierOptions',
  'AnthropicStopSequencesOptions',
] as const

/**
 * Per-model Anthropic provider-options intersection. Every current Claude
 * model takes prompt caching. Thinking is not here: `chat({ reasoning })`
 * sets it, with the levels of each model's `reasoning` field in
 * `model-meta.ts`.
 *
 * - a sampling flag stated → sampling options.
 * - no sampling (Sonnet 5, Opus 4.7+, Fable 5) → `max_tokens` only.
 */
export function buildAnthropicProviderOptionsType(
  _model: CatalogModel,
): string {
  // Sampling fields 400 on anthropic-version 2026-10-21, so every model
  // gets max_tokens only.
  return [
    'AnthropicCacheControlOptions',
    ...ANTHROPIC_BASE_OPTIONS,
    'AnthropicToolChoiceOptions',
    'AnthropicMaxTokensOptions',
  ].join(' & ')
}

function toolsLine(
  model: CatalogModel,
  implemented: Array<string>,
  goesWith?: Record<string, string>,
): string {
  return `    tools: ${quoteList(serverToolKinds(model, implemented, goesWith))},`
}

// The output kinds a `ModelMeta` can name. Catalog text never reaches source
// unless it is one of these.
const OUTPUT_MODALITIES = ['text', 'image', 'audio', 'video']

export function buildProviderSupportsBody(
  input: ProviderSupportsInput,
): string {
  const { model } = input
  const inputList = quoteList(input.inputModalities)
  const hasTools = hasCapability(model, 'tools', 'tool_choice')
  const hasStructured = hasCapability(
    model,
    'response_format',
    'structured_outputs',
  )
  const hasReasoning = reasons(model)

  switch (input.provider) {
    case 'openai': {
      const features = ['streaming']
      if (hasTools) features.push('function_calling')
      if (hasStructured) features.push('structured_outputs')
      return [
        `    input: ${inputList},`,
        `    output: ['text'],`,
        `    endpoints: ['chat', 'chat-completions'],`,
        `    features: ${quoteList(features)},`,
        toolsLine(model, OPENAI_SERVER_TOOLS, OPENAI_GOES_WITH),
      ].join('\n')
    }
    case 'anthropic':
      return [
        `    input: ${inputList},`,
        toolsLine(model, ANTHROPIC_SERVER_TOOLS, ANTHROPIC_GOES_WITH),
      ].join('\n')
    case 'gemini': {
      const capabilities: Array<string> = []
      if (hasTools) capabilities.push('function_calling')
      if (hasStructured) capabilities.push('structured_output')
      if (hasReasoning) capabilities.push('thinking')
      const lines = [`    input: ${inputList},`, `    output: ['text'],`]
      if (capabilities.length > 0) {
        lines.push(`    capabilities: ${quoteList(capabilities)},`)
      }
      lines.push(toolsLine(model, GEMINI_SERVER_TOOLS))
      return lines.join('\n')
    }
    case 'grok': {
      const capabilities: Array<string> = []
      if (hasReasoning) capabilities.push('reasoning')
      if (hasStructured) capabilities.push('structured_outputs')
      if (hasTools) capabilities.push('tool_calling')
      const lines = [`    input: ${inputList},`, `    output: ['text'],`]
      if (capabilities.length > 0) {
        lines.push(`    capabilities: ${quoteList(capabilities)},`)
      }
      lines.push(toolsLine(model, GROK_SERVER_TOOLS))
      return lines.join('\n')
    }
    case 'groq':
    case 'mistral': {
      const features = ['streaming']
      if (hasTools) features.push('tools')
      if (hasStructured) {
        features.push('json_object', 'json_schema')
      }
      if (hasReasoning) features.push('reasoning')
      if (input.inputModalities.includes('image')) features.push('vision')
      const lines = [
        `    input: ${inputList},`,
        `    output: ['text'],`,
        `    endpoints: ['chat'],`,
        `    features: ${quoteList(features)},`,
      ]
      // The Groq adapter implements no hosted tool yet (browser_search, …).
      if (input.provider === 'groq') lines.push(`    tools: [] as const,`)
      return lines.join('\n')
    }
    case 'byteplus': {
      // No `structured_outputs`: the runtime gate is the live-probed
      // BYTEPLUS_STRUCTURED_OUTPUT_CHAT_MODELS list, which a sync cannot update.
      const capabilities: Array<string> = []
      if (hasReasoning) capabilities.push('reasoning')
      if (hasTools) capabilities.push('tool_calling')
      const output = quoteList(
        (model.modalities?.output ?? []).filter((modality) =>
          OUTPUT_MODALITIES.includes(modality),
        ),
      )
      const lines = [`    input: ${inputList},`, `    output: ${output},`]
      if (capabilities.length > 0) {
        lines.push(`    capabilities: ${quoteList(capabilities)},`)
      }
      lines.push(`    tools: [] as const,`)
      return lines.join('\n')
    }
  }
}
