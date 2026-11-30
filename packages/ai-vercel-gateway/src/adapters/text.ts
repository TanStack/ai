import type { DefaultModelOptionsConfig } from '@tanstack/ai/adapters'
import type OpenAI from 'openai'
import {
  OpenAIBaseChatCompletionsTextAdapter,
  createOpenAIClient,
} from '@tanstack/openai-base'
import { withGatewayCost } from '../utils/gateway-cost'
import { withVercelGatewayDefaults } from '../utils/client'
import { mapGatewayModelOptions } from '../utils/map-gateway-options'
import { VERCEL_GATEWAY_MODEL_REASONING } from '../model-meta'
import { resolveReasoning } from '@tanstack/ai/adapter-internals'
import type { ResolvedReasoning } from '@tanstack/ai/adapter-internals'
import type { Modality, TextOptions, TokenUsage } from '@tanstack/ai'
import type {
  ResolveInputModalities,
  ResolveProviderOptions,
  VERCEL_GATEWAY_CHAT_MODELS,
  VercelGatewayChatModelToolCapabilitiesByName,
  VercelGatewayModelReasoningByName,
} from '../model-meta'
import type { VercelGatewayMessageMetadataByModality } from '../message-types'
import type { ExternalTextProviderOptions } from '../text/text-provider-options'
import type { VercelGatewayClientConfig } from '../utils/client'
import type { OpenAIBaseTextAdapterOptions } from '@tanstack/openai-base'

/** The reasoning levels of a model, for `chat({ reasoning })`. `never`: none. */
type ResolveReasoning<TModel extends string> =
  TModel extends keyof VercelGatewayModelReasoningByName
    ? VercelGatewayModelReasoningByName[TModel]
    : never

/**
 * AI Gateway's `reasoning` object for Chat Completions: `enabled: false` for
 * `off`, a `max_tokens` budget when the request sets one (it cannot go with
 * `effort`), or the effort. `exclude` hides the thinking text.
 */
function gatewayReasoning(resolved: ResolvedReasoning) {
  if (resolved.level === 'off') return { enabled: false }
  const exclude = resolved.summary ? {} : { exclude: true }
  if (resolved.budgetTokens !== undefined) {
    return { enabled: true, max_tokens: resolved.budgetTokens, ...exclude }
  }
  return { effort: resolved.value, ...exclude }
}

type ResolveToolCapabilities<TModel extends string> =
  TModel extends keyof VercelGatewayChatModelToolCapabilitiesByName
    ? NonNullable<VercelGatewayChatModelToolCapabilitiesByName[TModel]>
    : readonly []

export interface VercelGatewayTextConfig<
  TProviderOptions = ExternalTextProviderOptions,
>
  extends
    VercelGatewayClientConfig,
    OpenAIBaseTextAdapterOptions,
    DefaultModelOptionsConfig<TProviderOptions> {}

export type { ExternalTextProviderOptions as VercelGatewayTextProviderOptions } from '../text/text-provider-options'

/**
 * Vercel AI Gateway text adapter.
 *
 * Talks to the public OpenAI-compatible Chat Completions API at
 * `https://ai-gateway.vercel.sh/v1`.
 */
export class VercelGatewayTextAdapter<
  TModel extends (typeof VERCEL_GATEWAY_CHAT_MODELS)[number],
  TProviderOptions extends Record<string, any> = ResolveProviderOptions<TModel>,
  TInputModalities extends ReadonlyArray<Modality> =
    ResolveInputModalities<TModel>,
  TToolCapabilities extends ReadonlyArray<string> =
    ResolveToolCapabilities<TModel>,
> extends OpenAIBaseChatCompletionsTextAdapter<
  TModel,
  TProviderOptions,
  TInputModalities,
  VercelGatewayMessageMetadataByModality,
  TToolCapabilities,
  ResolveReasoning<TModel>
> {
  override readonly kind = 'text' as const
  override readonly name = 'vercel-gateway' as const

  constructor(
    {
      defaultModelOptions,
      ...config
    }: VercelGatewayTextConfig<TProviderOptions>,
    model: TModel,
  ) {
    super(
      model,
      'vercel-gateway',
      createOpenAIClient(withVercelGatewayDefaults(config)),
      { ...config, defaultModelOptions },
    )
  }

  protected override chatCompletionsTokenUsage(
    usage:
      | OpenAI.Chat.Completions.ChatCompletion['usage']
      | OpenAI.Chat.Completions.ChatCompletionChunk['usage']
      | undefined
      | null,
    source?: unknown,
  ): TokenUsage | undefined {
    return withGatewayCost(
      super.chatCompletionsTokenUsage(usage, source),
      source,
    )
  }

  protected override mapOptionsToRequest(options: TextOptions) {
    const request = super.mapOptionsToRequest({
      ...options,
      modelOptions: mapGatewayModelOptions(
        options.modelOptions as Record<string, unknown> | undefined,
      ) as TextOptions['modelOptions'],
    })
    const { gateway: _gateway, ...rest } = request as typeof request & {
      gateway?: unknown
    }
    void _gateway
    // `chat({ reasoning })`. The `reasoning` object is an AI Gateway field
    // that the OpenAI SDK type does not list, so it goes on with
    // Object.assign.
    const resolved = resolveReasoning(
      options.reasoning,
      VERCEL_GATEWAY_MODEL_REASONING[options.model],
    )
    if (resolved) Object.assign(rest, { reasoning: gatewayReasoning(resolved) })
    return rest
  }

  /**
   * AI Gateway streams thinking on `delta.reasoning` when the request does
   * not set `exclude` (summary on). The Chat Completions base has no
   * reasoning field, so that text is dropped without this override.
   * https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions/reasoning
   */
  protected override extractReasoning(
    chunk: OpenAI.Chat.Completions.ChatCompletionChunk,
  ): { text: string } | undefined {
    const delta = chunk.choices?.[0]?.delta as
      | { reasoning?: unknown }
      | undefined
    const raw = delta?.reasoning
    if (typeof raw === 'string' && raw.length > 0) return { text: raw }
    return undefined
  }
}
