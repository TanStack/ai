import { chat } from '@tanstack/ai'
import { createOpenRouterText } from '../src/adapters/text'
import { createOpenRouterResponsesText } from '../src/adapters/responses-text'

const messages = [{ role: 'user' as const, content: 'hi' }]

chat({
  threadId: 'thread-1',
  adapter: createOpenRouterText('openai/gpt-5.5', 'k'),
  messages,
  reasoning: 'xhigh',
})

chat({
  threadId: 'thread-1',
  adapter: createOpenRouterText('google/gemini-2.5-pro-preview', 'k'),
  messages,
  // @ts-expect-error the chat request schema has no token budget field
  reasoning: { level: 'high', budgetTokens: 4000 },
})

chat({
  threadId: 'thread-1',
  adapter: createOpenRouterText('google/gemini-2.5-pro-preview', 'k'),
  messages,
  // @ts-expect-error gemini-2.5-pro-preview has no max level
  reasoning: 'max',
})

// The Responses API takes the budget.
chat({
  threadId: 'thread-1',
  adapter: createOpenRouterResponsesText('google/gemini-2.5-pro-preview', 'k'),
  messages,
  reasoning: { level: 'high', budgetTokens: 4000 },
})

chat({
  threadId: 'thread-1',
  adapter: createOpenRouterText('openai/gpt-5.5', 'k'),
  messages,
  // @ts-expect-error reasoning lives on chat({ reasoning }), not modelOptions
  modelOptions: { reasoning: { effort: 'high' } },
})
