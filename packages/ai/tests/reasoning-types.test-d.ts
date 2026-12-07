import { expectTypeOf } from 'vitest'
import { chat } from '../src'
import type { ModelReasoningCapability } from '../src/adapter-internals'
import type { TextAdapter } from '../src/activities/chat/adapter'
import type { BoundActivities } from '../src/activities/chat/agents/bound'
import type { DefaultMessageMetadataByModality } from '../src/types'

type Adapter<TReasoning extends { levels: any; budget: boolean }> = TextAdapter<
  'm',
  Record<string, never>,
  readonly ['text'],
  DefaultMessageMetadataByModality,
  ReadonlyArray<string>,
  unknown,
  never,
  TReasoning
>

declare const effortModel: Adapter<{
  levels: 'off' | 'low' | 'high'
  budget: false
}>
declare const budgetModel: Adapter<{
  levels: 'off' | 'low' | 'medium' | 'high'
  budget: true
}>
declare const plainModel: TextAdapter<
  'm',
  Record<string, never>,
  readonly ['text'],
  DefaultMessageMetadataByModality
>

const messages = [{ role: 'user' as const, content: 'hi' }]

// A model's own levels, as a string or in the object form.
chat({ threadId: 'thread-1', adapter: effortModel, messages, reasoning: 'low' })
chat({ threadId: 'thread-1', adapter: effortModel, messages, reasoning: 'off' })
chat({
  threadId: 'thread-1',
  adapter: effortModel,
  messages,
  reasoning: { level: 'high', summary: false },
})

// @ts-expect-error `medium` is not one of this model's levels
chat({ adapter: effortModel, messages, reasoning: 'medium' })

chat({
  threadId: 'thread-1',
  adapter: effortModel,
  messages,
  // @ts-expect-error budgetTokens needs a budget-based model
  reasoning: { level: 'low', budgetTokens: 1000 },
})

// A budget-based model takes budgetTokens.
chat({
  threadId: 'thread-1',
  adapter: budgetModel,
  messages,
  reasoning: { level: 'medium', budgetTokens: 4000 },
})

// @ts-expect-error an adapter that declares no reasoning takes no reasoning option
chat({ adapter: plainModel, messages, reasoning: 'low' })

// Not passing it is always fine.
chat({ threadId: 'thread-1', adapter: plainModel, messages })

// A model's levels, derived from its reasoning data.
const metaData = {
  levels: { low: 'low', high: 'high', max: 'max' },
  budget: false,
} as const
expectTypeOf<ModelReasoningCapability<typeof metaData>>().toEqualTypeOf<{
  levels: 'low' | 'high' | 'max'
  budget: false
}>()
expectTypeOf<
  ModelReasoningCapability<{ levels: {}; budget: true }>
>().toEqualTypeOf<{ levels: never; budget: true }>()

// `offOnlyOptions` keys type-check only with `reasoning: 'off'`, in chat()
// and in ctx.chat() alike.
declare const offOnlyModel: TextAdapter<
  'm',
  { temperature?: number; max_tokens?: number },
  readonly ['text'],
  DefaultMessageMetadataByModality,
  ReadonlyArray<string>,
  unknown,
  never,
  { levels: 'off' | 'high'; budget: false; offOnlyOptions: 'temperature' }
>
declare const ctx: { chat: BoundActivities['chat'] }

chat({
  threadId: 'thread-1',
  adapter: offOnlyModel,
  messages,
  reasoning: 'off',
  modelOptions: { temperature: 0.2 },
})
chat({
  threadId: 'thread-1',
  adapter: offOnlyModel,
  messages,
  reasoning: 'high',
  modelOptions: { max_tokens: 100 },
})
chat({
  threadId: 'thread-1',
  adapter: offOnlyModel,
  messages,
  reasoning: 'high',
  // @ts-expect-error temperature needs reasoning: 'off'
  modelOptions: { temperature: 0.2 },
})
chat({
  threadId: 'thread-1',
  adapter: offOnlyModel,
  messages,
  // @ts-expect-error temperature needs reasoning: 'off'
  modelOptions: { temperature: 0.2 },
})

ctx.chat({
  adapter: offOnlyModel,
  messages,
  reasoning: 'off',
  modelOptions: { temperature: 0.2 },
})
ctx.chat({
  adapter: offOnlyModel,
  messages,
  reasoning: 'high',
  // @ts-expect-error temperature needs reasoning: 'off'
  modelOptions: { temperature: 0.2 },
})
ctx.chat({
  adapter: offOnlyModel,
  messages,
  // @ts-expect-error temperature needs reasoning: 'off'
  modelOptions: { temperature: 0.2 },
})
