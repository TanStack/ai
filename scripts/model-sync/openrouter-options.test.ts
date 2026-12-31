import { describe, expect, it } from 'vitest'
import { openRouterBaseOptionKeys } from './openrouter-options'

describe('openRouterBaseOptionKeys', () => {
  it('drops a parameter that OpenRouterBaseOptions has no key for', () => {
    expect(
      openRouterBaseOptionKeys([
        'max_tokens',
        'strict_tool_schemas',
        'reasoning',
        'tools',
        'top_k',
        'temperature',
      ]),
    ).toEqual(['maxCompletionTokens', 'temperature'])
  })
})
