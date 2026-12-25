import { buildBaseUsage } from '@tanstack/ai'
import type { TokenUsage } from '@tanstack/ai'
import type {
  GenerateContentResponseUsageMetadata,
  Interactions,
} from '@google/genai'

/**
 * Flattened modality token counts for normalized usage reporting.
 * Maps Gemini's ModalityTokenCount array to individual fields.
 */
export interface FlattenedModalityTokens {
  /** Text tokens */
  textTokens?: number
  /** Image tokens */
  imageTokens?: number
  /** Audio tokens */
  audioTokens?: number
  /** Video tokens */
  videoTokens?: number
  /** Document tokens (e.g. PDF inputs) */
  documentTokens?: number
}

/**
 * Flattens Gemini's ModalityTokenCount array into individual token fields.
 * Extracts TEXT, IMAGE, AUDIO, VIDEO, DOCUMENT modality counts into a
 * normalized structure.
 */
export function flattenModalityTokenCounts(
  modalities?: Array<{ modality?: string; tokenCount?: number }>,
): FlattenedModalityTokens {
  if (!modalities || modalities.length === 0) {
    return {}
  }

  const result: FlattenedModalityTokens = {}

  for (const item of modalities) {
    if (!item.modality || item.tokenCount === undefined) {
      continue
    }

    const modality = item.modality.toUpperCase()
    const count = item.tokenCount

    switch (modality) {
      case 'TEXT':
        result.textTokens = (result.textTokens ?? 0) + count
        break
      case 'IMAGE':
        result.imageTokens = (result.imageTokens ?? 0) + count
        break
      case 'AUDIO':
        result.audioTokens = (result.audioTokens ?? 0) + count
        break
      case 'VIDEO':
        result.videoTokens = (result.videoTokens ?? 0) + count
        break
      case 'DOCUMENT':
        result.documentTokens = (result.documentTokens ?? 0) + count
        break
    }
  }

  return result
}

/**
 * Checks if a FlattenedModalityTokens object has any values set.
 */
export function hasModalityTokens(tokens: FlattenedModalityTokens): boolean {
  return (
    tokens.textTokens !== undefined ||
    tokens.imageTokens !== undefined ||
    tokens.audioTokens !== undefined ||
    tokens.videoTokens !== undefined ||
    tokens.documentTokens !== undefined
  )
}

/**
 * Gemini-specific provider usage details.
 * These fields are unique to Gemini and placed in providerUsageDetails.
 */
export type GeminiProviderUsageDetails = {
  /**
   * The traffic type for this request.
   * Can indicate whether request was handled by different service tiers.
   */
  trafficType?: string
  /**
   * Number of tokens in the results from tool executions,
   * which are provided back to the model as input.
   */
  toolUsePromptTokenCount?: number
  /**
   * Detailed breakdown by modality of the token counts from
   * the results of tool executions.
   */
  toolUsePromptTokensDetails?: Array<{
    modality: string
    tokenCount: number
  }>
  /**
   * Detailed breakdown of cache tokens by modality.
   * More granular than the normalized cachedTokens field.
   */
  cacheTokensDetails?: Array<{
    modality: string
    tokenCount: number
  }>
}

/**
 * Build normalized TokenUsage from Gemini's usageMetadata.
 * Handles modality breakdowns and thinking tokens. Returns `undefined` when the
 * provider reported no usage metadata, so callers omit the field rather than
 * fabricating zeroed totals.
 */
export function buildGeminiUsage(
  usageMetadata: GenerateContentResponseUsageMetadata | undefined | null,
): TokenUsage<GeminiProviderUsageDetails> | undefined {
  if (!usageMetadata) return undefined

  // Built-in tool results (URL context, Google Search) are fed back to the
  // model as input and reported apart from promptTokenCount, but
  // totalTokenCount includes them, so fold them into promptTokens.
  const promptTokens =
    (usageMetadata.promptTokenCount ?? 0) +
    (usageMetadata.toolUsePromptTokenCount ?? 0)
  // Gemini reports thinking tokens apart from candidatesTokenCount but bills
  // them as output, so completionTokens includes them (reasoningTokens is the
  // detail of that total, as with OpenAI).
  const completionTokens =
    (usageMetadata.candidatesTokenCount ?? 0) +
    (usageMetadata.thoughtsTokenCount ?? 0)

  const result = buildBaseUsage<GeminiProviderUsageDetails>({
    promptTokens: promptTokens,
    completionTokens: completionTokens,
    totalTokens:
      usageMetadata.totalTokenCount ?? promptTokens + completionTokens,
  })

  // Add prompt token details
  // Flatten modality breakdown for prompt
  const promptModalities = flattenModalityTokenCounts(
    usageMetadata.promptTokensDetails,
  )
  const cachedTokens = usageMetadata.cachedContentTokenCount

  const promptTokensDetails = {
    ...(hasModalityTokens(promptModalities) ? promptModalities : {}),
    ...(cachedTokens !== undefined && cachedTokens > 0 ? { cachedTokens } : {}),
  }

  // Add completion token details
  // Flatten modality breakdown for candidates (output)
  const completionModalities = flattenModalityTokenCounts(
    usageMetadata.candidatesTokensDetails,
  )
  const thoughtsTokens = usageMetadata.thoughtsTokenCount

  const completionTokensDetails = {
    ...(hasModalityTokens(completionModalities) ? completionModalities : {}),
    // Map thoughtsTokenCount to reasoningTokens for consistency with OpenAI
    ...(thoughtsTokens !== undefined && thoughtsTokens > 0
      ? { reasoningTokens: thoughtsTokens }
      : {}),
  }

  // Add provider-specific details
  const providerDetails: GeminiProviderUsageDetails = {
    ...(usageMetadata.trafficType
      ? { trafficType: usageMetadata.trafficType }
      : {}),
    ...(usageMetadata.toolUsePromptTokenCount !== undefined &&
    usageMetadata.toolUsePromptTokenCount > 0
      ? { toolUsePromptTokenCount: usageMetadata.toolUsePromptTokenCount }
      : {}),
    ...(usageMetadata.toolUsePromptTokensDetails &&
    usageMetadata.toolUsePromptTokensDetails.length > 0
      ? {
          toolUsePromptTokensDetails:
            usageMetadata.toolUsePromptTokensDetails.map((item) => ({
              modality: item.modality || 'UNKNOWN',
              tokenCount: item.tokenCount ?? 0,
            })),
        }
      : {}),
    ...(usageMetadata.cacheTokensDetails &&
    usageMetadata.cacheTokensDetails.length > 0
      ? {
          cacheTokensDetails: usageMetadata.cacheTokensDetails.map((item) => ({
            modality: item.modality || 'UNKNOWN',
            tokenCount: item.tokenCount ?? 0,
          })),
        }
      : {}),
  }

  // Add prompt token details if available
  if (Object.keys(promptTokensDetails).length > 0) {
    result.promptTokensDetails = promptTokensDetails
  }
  // Add provider details if available
  if (Object.keys(providerDetails).length > 0) {
    result.providerUsageDetails = providerDetails
  }
  // Add completion token details if available
  if (Object.keys(completionTokensDetails).length > 0) {
    result.completionTokensDetails = completionTokensDetails
  }

  return result
}

/**
 * Build normalized TokenUsage from an Interactions API `usage` object.
 * Returns `undefined` when the provider reported no usage.
 */
export function buildGeminiInteractionsUsage(
  usage: Interactions.Interaction['usage'],
): TokenUsage | undefined {
  if (!usage) return undefined
  const promptTokens = usage.total_input_tokens ?? 0
  // Thought tokens are billed as output, the same as in buildGeminiUsage.
  const completionTokens =
    (usage.total_output_tokens ?? 0) + (usage.total_thought_tokens ?? 0)
  const promptModalities = flattenModalityTokenCounts(
    usage.input_tokens_by_modality?.map((item) => ({
      modality: item.modality,
      tokenCount: item.tokens,
    })),
  )
  const completionModalities = flattenModalityTokenCounts(
    usage.output_tokens_by_modality?.map((item) => ({
      modality: item.modality,
      tokenCount: item.tokens,
    })),
  )
  const promptTokensDetails = {
    ...(hasModalityTokens(promptModalities) ? promptModalities : {}),
    ...(usage.total_cached_tokens
      ? { cachedTokens: usage.total_cached_tokens }
      : {}),
  }
  const completionTokensDetails = {
    ...(hasModalityTokens(completionModalities) ? completionModalities : {}),
    ...(usage.total_thought_tokens
      ? { reasoningTokens: usage.total_thought_tokens }
      : {}),
  }
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage.total_tokens ?? promptTokens + completionTokens,
    ...(Object.keys(promptTokensDetails).length > 0
      ? { promptTokensDetails }
      : {}),
    ...(Object.keys(completionTokensDetails).length > 0
      ? { completionTokensDetails }
      : {}),
  }
}
