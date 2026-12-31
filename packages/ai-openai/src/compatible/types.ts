import type { ExtendedModelDef, ModelReasoning } from '@tanstack/ai'
import type { ModelReasoningCapability } from '@tanstack/ai/adapter-internals'
import type { ClientOptions } from 'openai'
import type { OpenAICompatibleTextAdapterOptions } from '@tanstack/openai-base'
import type { ReplayReasoningOption } from './adapter'

/** A model entry: either a bare id string or a rich createModel() def. */
export type CompatibleModelInput = string | ExtendedModelDef

/**
 * Optimistic default input modalities for bare-string models. (Function
 * calling and structured output are always available on the Chat Completions
 * path, so they need no separate type-level flag; `TToolCapabilities`
 * represents provider *built-in* tools, which bare strings don't declare.)
 */
export type DefaultCompatInput = readonly ['text', 'image']

/** Union of all selectable model names from a `models` tuple. */
export type ModelNameOf<TModels extends ReadonlyArray<CompatibleModelInput>> = {
  [I in keyof TModels]: TModels[I] extends string
    ? TModels[I]
    : TModels[I] extends ExtendedModelDef<infer TName>
      ? TName
      : never
}[number]

/** Extract the rich def (if any) for model name `M`. */
type FindDef<
  TModels extends ReadonlyArray<CompatibleModelInput>,
  TModelName extends string,
> = Extract<Extract<TModels[number], ExtendedModelDef>, { name: TModelName }>

/** Resolve input modalities for model `M`. */
export type ResolveCompatInput<
  TModels extends ReadonlyArray<CompatibleModelInput>,
  TModelName extends string,
> = [FindDef<TModels, TModelName>] extends [never]
  ? DefaultCompatInput
  : FindDef<TModels, TModelName> extends ExtendedModelDef<any, infer TInput>
    ? TInput
    : DefaultCompatInput

/** Resolve provider options for model `M`. */
export type ResolveCompatOptions<
  TModels extends ReadonlyArray<CompatibleModelInput>,
  TModelName extends string,
> = [FindDef<TModels, TModelName>] extends [never]
  ? Record<string, any>
  : FindDef<TModels, TModelName> extends ExtendedModelDef<
        any,
        any,
        infer TOptions
      >
    ? TOptions extends Record<string, any>
      ? TOptions
      : Record<string, any>
    : Record<string, any>

/** Resolve provider tool capabilities for model `M`. */
export type ResolveCompatTools<
  TModels extends ReadonlyArray<CompatibleModelInput>,
  TModelName extends string,
> = [FindDef<TModels, TModelName>] extends [never]
  ? readonly []
  : FindDef<TModels, TModelName> extends ExtendedModelDef<
        any,
        any,
        any,
        any,
        infer TTools
      >
    ? TTools
    : readonly []

/** A model's reasoning levels: the provider value to send for each level. */
export type CompatibleReasoning = Exclude<ModelReasoning, false>

/** The `TReasoning` type of an adapter, from its reasoning levels, if any. */
export type ReasoningOf<TReasoning> = [TReasoning] extends [CompatibleReasoning]
  ? ModelReasoningCapability<TReasoning>
  : never

/** Resolve the reasoning levels for model `M` from its `createModel` def. */
export type ResolveCompatReasoning<
  TModels extends ReadonlyArray<CompatibleModelInput>,
  TModelName extends string,
> = [FindDef<TModels, TModelName>] extends [never]
  ? never
  : FindDef<TModels, TModelName> extends ExtendedModelDef<
        any,
        any,
        any,
        any,
        any,
        infer TReasoning
      >
    ? ReasoningOf<TReasoning>
    : never

/** Which underlying OpenAI API the endpoint speaks. */
export type CompatibleApi = 'chat-completions' | 'responses'

/** Provider-factory configuration. */
export interface OpenAICompatibleConfig<
  TModels extends ReadonlyArray<CompatibleModelInput>,
>
  extends
    Omit<ClientOptions, 'apiKey' | 'baseURL'>,
    OpenAICompatibleTextAdapterOptions,
    ReplayReasoningOption {
  name?: string
  baseURL: string
  apiKey: NonNullable<ClientOptions['apiKey']>
  models: TModels
  api?: CompatibleApi
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: Record<string, any>
}

/** One-shot helper configuration (single model). */
export interface OpenAICompatibleTextConfig<
  TReasoning extends CompatibleReasoning | undefined = undefined,
>
  extends
    Omit<ClientOptions, 'apiKey' | 'baseURL'>,
    OpenAICompatibleTextAdapterOptions,
    ReplayReasoningOption {
  name?: string
  baseURL: string
  apiKey: NonNullable<ClientOptions['apiKey']>
  api?: CompatibleApi
  /** The model's reasoning levels for `chat({ reasoning })`. */
  reasoning?: TReasoning
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: Record<string, any>
}
