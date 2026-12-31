import { afterEach, describe, expect, it, vi } from 'vitest'
import { inMemory } from '../../src/providers/in-memory'
import { runMemoryAdapterContract } from '../../src/testkit/contract'

runMemoryAdapterContract('inMemory', () => inMemory())

describe('inMemory lexical recall', () => {
  afterEach(() => vi.useRealTimers())

  // At this age, only a shared word brings the memory over `minScore`.
  it.each([
    ['Where is my passport?', 'My passport is in the safe'],
    ['Onde está a certidão?', 'A certidão está no cofre'],
    ['Где мой паспорт?', 'Мой паспорт в сейфе'],
  ])('recalls an old memory that shares words with %s', async (query, text) => {
    vi.useFakeTimers()
    const adapter = inMemory()
    const scope = { threadId: 's' }
    await adapter.save(scope, { user: text, assistant: '' })
    vi.advanceTimersByTime(60 * 24 * 60 * 60 * 1000)
    const { fragments } = await adapter.recall(scope, query)
    expect(fragments?.map((fragment) => fragment.text)).toEqual([text])
  })

  it('does not match a part of a word with an accent', async () => {
    vi.useFakeTimers()
    const adapter = inMemory()
    const scope = { threadId: 's' }
    await adapter.save(scope, { user: 'a boa reputação', assistant: '' })
    vi.advanceTimersByTime(60 * 24 * 60 * 60 * 1000)
    const { fragments } = await adapter.recall(scope, 'ação')
    expect(fragments).toEqual([])
  })
})

describe('inMemory options', () => {
  it('runs an extractor on save and surfaces extracted facts on recall', async () => {
    const adapter = inMemory({
      extract: (turn) => [
        { text: `fact: ${turn.user}`, kind: 'fact', importance: 1 },
      ],
    })
    const scope = { threadId: 's1', userId: 'u1' }
    await adapter.save(scope, { user: 'I live in Berlin', assistant: 'ok' })
    const result = await adapter.recall(scope, 'Berlin')
    expect(result.systemPrompt).toContain('fact:')
    expect(result.systemPrompt.toLowerCase()).toContain('berlin')
  })

  it('respects the userId dimension of scope', async () => {
    const adapter = inMemory()
    await adapter.save(
      { threadId: 's', userId: 'a' },
      {
        user: 'apples are red',
        assistant: 'ok',
      },
    )
    const sameThreadOtherUser = await adapter.recall(
      { threadId: 's', userId: 'b' },
      'apples',
    )
    expect(sameThreadOtherUser.systemPrompt).toBe('')
  })

  it('respects the tenantId dimension of scope', async () => {
    const adapter = inMemory()
    await adapter.save(
      { threadId: 's', userId: 'u', tenantId: 'tenant-a' },
      {
        user: 'apples are red',
        assistant: 'ok',
      },
    )
    const otherTenant = await adapter.recall(
      { threadId: 's', userId: 'u', tenantId: 'tenant-b' },
      'apples',
    )
    expect(otherTenant.systemPrompt).toBe('')

    const sameTenant = await adapter.recall(
      { threadId: 's', userId: 'u', tenantId: 'tenant-a' },
      'apples',
    )
    expect(sameTenant.systemPrompt.toLowerCase()).toContain('apples')
  })
})
