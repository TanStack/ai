import { chat } from '@tanstack/ai'
import { createMistralText } from '../src'

const messages = [{ role: 'user' as const, content: 'hi' }]

chat({
  threadId: 'thread-1',
  adapter: createMistralText('mistral-small-latest', 'k'),
  messages,
  reasoning: 'off',
})

chat({
  threadId: 'thread-1',
  adapter: createMistralText('mistral-small-latest', 'k'),
  messages,
  // @ts-expect-error mistral-small-latest has only off and high
  reasoning: 'low',
})

chat({
  threadId: 'thread-1',
  adapter: createMistralText('mistral-large-latest', 'k'),
  messages,
  // @ts-expect-error mistral-large-latest does not reason
  reasoning: 'high',
})

chat({
  threadId: 'thread-1',
  adapter: createMistralText('mistral-5-flash', 'k'),
  messages: [
    {
      role: 'user',
      content: [
        {
          type: 'document',
          source: { type: 'url', value: 'https://example.com/a.pdf' },
        },
      ],
    },
  ],
  reasoning: 'max',
})

chat({
  threadId: 'thread-1',
  adapter: createMistralText('mistral-5-nano', 'k'),
  messages,
  // @ts-expect-error Mistral 5 always reasons
  reasoning: 'off',
})
