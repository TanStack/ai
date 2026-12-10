import { expect, it } from 'vitest'
import type { ModelMessage } from '@tanstack/ai'
import {
  clearToolResults,
  composeStrategies,
  estimateMessageTokens,
  evictOldest,
} from './index'

// Four long turns plus a short question. The estimate stays under maxTokens.
const history = (): Array<ModelMessage> => [
  { role: 'user', content: 'a'.repeat(400) },
  { role: 'assistant', content: 'b'.repeat(400) },
  { role: 'user', content: 'c'.repeat(400) },
  { role: 'assistant', content: 'd'.repeat(400) },
  { role: 'user', content: 'next question' },
]

const ctx = {
  maxTokens: 1000,
  estimate: estimateMessageTokens,
  addUsage: () => undefined,
  threadId: 'thread-1',
}

it('runs a later strategy when the estimate is already under maxTokens', async () => {
  const messages = history()
  const alone = await evictOldest({ keepRecentTokens: 50 })(messages, ctx)
  const composed = await composeStrategies(
    clearToolResults(),
    evictOldest({ keepRecentTokens: 50 }),
  )(messages, ctx)

  expect(alone?.length).toBeLessThan(messages.length)
  expect(composed?.length).toBe(alone?.length)
})
