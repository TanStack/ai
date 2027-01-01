import { describe, expect, it } from 'vitest'
import { boolean, decide } from '../src/index'
import type { FetchWrapper } from '../src'
import type {
  EvaluateAdapter,
  EvaluateOptions,
} from '../src/activities/evaluate/adapter'

function fakeAdapter(seen: Array<EvaluateOptions<object>>) {
  const adapter: EvaluateAdapter<'jev-test', object> = {
    kind: 'evaluate',
    name: 'fake',
    model: 'jev-test',
    '~types': { providerOptions: {} },
    evaluate: async (call) => {
      seen.push(call)
      return {
        model: 'jev-test',
        answers: { refund: { type: 'noul', noul: 0.9 } },
        usage: { promptTokens: 1, completionTokens: 0, totalTokens: 1 },
      }
    },
  }
  return adapter
}

const questions = {
  refund: boolean({ instructions: 'Is the customer asking for a refund?' }),
}

const wrapFetch: FetchWrapper = (next) => next

describe('decide({ wrapFetch })', () => {
  it('gives the wrapper to the adapter', async () => {
    const seen: Array<EvaluateOptions<object>> = []
    await decide({
      adapter: fakeAdapter(seen),
      state: 'I want my money back.',
      questions,
      wrapFetch,
    })
    expect(seen[0]?.wrapFetch).toBe(wrapFetch)
  })

  it('sets no wrapper when the call has none', async () => {
    const seen: Array<EvaluateOptions<object>> = []
    await decide({
      adapter: fakeAdapter(seen),
      state: 'I want my money back.',
      questions,
    })
    expect(seen[0]).not.toHaveProperty('wrapFetch')
  })
})
