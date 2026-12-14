import { describe, expect, it } from 'vitest'
import {
  alreadySynced,
  parseCatalogModels,
  reasons,
  selectNativeInserts,
  skipNativeModelReason,
} from './catalog'
import type { CatalogModel, NativeInsertRules } from './catalog'

const cutoff = 1_000

function native(overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    rawId: 'model-a',
    activity: 'chat',
    firstSeenAt: cutoff + 1,
    deprecatedAt: null,
    contextWindow: 200_000,
    maxOutput: 8_000,
    modalities: { input: ['text'], output: ['text'] },
    capabilities: { tools: true },
    reasoning: null,
    serverTools: null,
    aliasOf: null,
    firstParty: true,
    ...overrides,
  }
}

const rules = (
  overrides: Partial<NativeInsertRules> = {},
): NativeInsertRules => ({
  provider: 'openai',
  skipPatterns: [],
  cutoffTimestamp: cutoff,
  ...overrides,
})

describe('parseCatalogModels', () => {
  it('returns the rows of a valid payload', () => {
    expect(parseCatalogModels({ models: [native()] })).toEqual([native()])
  })

  it('throws on a payload with no models array', () => {
    expect(() => parseCatalogModels({ data: [] })).toThrow('no models array')
  })

  // One bad row among good ones must throw. Each of these once passed as
  // "no new models", or let a row past a check.
  it.each([
    ['rawId', { rawId: undefined }],
    ['firstSeenAt', { firstSeenAt: null }],
    ['firstSeenAt', { firstSeenAt: undefined }],
    ['deprecatedAt', { deprecatedAt: '2026-01-01' }],
    ['deprecatedAt', { deprecatedAt: undefined }],
    ['activity', { activity: undefined }],
    ['modalities', { modalities: undefined }],
    ['modalities', { modalities: { input: 'text' } }],
    ['capabilities', { capabilities: { tools: true, maxTokens: 4096 } }],
    ['capabilities', { capabilities: { tools: { function_calling: true } } }],
    ['serverTools', { serverTools: [{ type: 'web_search' }] }],
    ['reasoning', { reasoning: true }],
  ])('throws on one row with a bad %s', (field, bad) => {
    const rows = [native(), { ...native({ rawId: 'model-b' }), ...bad }]
    expect(() => parseCatalogModels({ models: rows })).toThrow(
      `row 1 (${JSON.stringify('rawId' in bad ? undefined : 'model-b')}) has a missing or invalid '${field}'`,
    )
  })
})

describe('reasons', () => {
  it('is true for a reasoning object or the per-model flag', () => {
    expect(
      reasons(native({ reasoning: { mode: 'effort', mandatory: false } })),
    ).toBe(true)
    expect(reasons(native({ capabilities: { reasoning: true } }))).toBe(true)
  })

  it('is false when only the endpoint accepts a reasoning parameter', () => {
    const model = native({
      capabilities: { reasoning_effort: true, include_reasoning: true },
    })
    expect(reasons(model)).toBe(false)
  })
})

describe('skipNativeModelReason', () => {
  it.each<[string, Partial<CatalogModel>, Partial<NativeInsertRules>]>([
    ['deprecated', { deprecatedAt: 5 }, {}],
    ['activity image', { activity: 'image' }, {}],
    ['activity null', { activity: null }, {}],
    ['no input modalities', { modalities: null }, {}],
    [
      'no input modalities',
      { modalities: { input: [], output: ['text'] } },
      {},
    ],
    ['no text output', { modalities: { input: ['text'] } }, {}],
    [
      'no text output',
      { modalities: { input: ['text'], output: ['audio'] } },
      {},
    ],
    [
      'image output',
      { modalities: { input: ['text'], output: ['text', 'image'] } },
      {},
    ],
    ['skip pattern', { rawId: 'gpt-4o-mini' }, { skipPatterns: ['gpt-4o'] }],
    [
      'hosted third-party model',
      { firstParty: false },
      { provider: 'mistral' },
    ],
    [
      'dated snapshot',
      { rawId: 'claude-opus-4-5-20251101' },
      { provider: 'anthropic' },
    ],
    [
      'reasoning levels unknown',
      { reasoning: { mode: 'effort', mandatory: true } },
      {},
    ],
    ['too old', { firstSeenAt: cutoff - 1 }, {}],
  ])('skips with %s', (reason, model, rule) => {
    expect(skipNativeModelReason(native(model), rules(rule))).toBe(reason)
  })

  it('keeps a current chat model, and a dated id outside Anthropic', () => {
    expect(skipNativeModelReason(native(), rules())).toBeNull()
    expect(
      skipNativeModelReason(native({ rawId: 'gpt-9-20260101' }), rules()),
    ).toBeNull()
  })
})

describe('selectNativeInserts', () => {
  it('skips the OpenAI snapshot an undated id resolves to', () => {
    const rows = [
      native({ rawId: 'gpt-9', aliasOf: 'gpt-9-2026-01-01' }),
      native({ rawId: 'gpt-9-2026-01-01' }),
    ]
    const select = (provider: NativeInsertRules['provider']) =>
      selectNativeInserts(rows, rules({ provider }), () => false).inserts.map(
        (model) => model.rawId,
      )
    expect(select('openai')).toEqual(['gpt-9'])
    // Gemini points `-latest` at the real id, so the target stays.
    expect(select('gemini')).toEqual(['gpt-9', 'gpt-9-2026-01-01'])
  })

  it('inserts new rows and counts every skip by reason', () => {
    const selection = selectNativeInserts(
      [
        native({ rawId: 'new-model' }),
        native({ rawId: 'known-model' }),
        native({ rawId: 'old-a', firstSeenAt: 1 }),
        native({ rawId: 'old-b', firstSeenAt: 1 }),
      ],
      rules(),
      (rawId) => rawId === 'known-model',
    )
    expect(selection.inserts.map((model) => model.rawId)).toEqual(['new-model'])
    expect(selection.skipped).toEqual({ 'already synced': 1, 'too old': 2 })
  })
})

describe('alreadySynced', () => {
  it('matches a dotted id against a dashed one, and by constant name', () => {
    expect(
      alreadySynced('claude-opus-4.6', new Set(['claude-opus-4-6']), new Set()),
    ).toBe(true)
    expect(alreadySynced('gpt-5.2', new Set(), new Set(['GPT_5_2']))).toBe(true)
    expect(alreadySynced('gpt-5.2', new Set(), new Set())).toBe(false)
  })
})
