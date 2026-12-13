import { describe, expect, it } from 'vitest'
import {
  anthropicReasoningShape,
  formatReasoningShape,
  openAIReasoningShape,
  reasoningShapeName,
  reasoningShapeTable,
} from './reasoning-shapes'

describe('reasoning shapes', () => {
  it('names a shape after its levels and values', () => {
    expect(
      reasoningShapeName({
        levels: { off: 'none', low: 'low', medium: 'medium', high: 'high' },
        budget: false,
      }),
    ).toBe('EFFORT_NONE_LOW_TO_HIGH')
    expect(
      reasoningShapeName({
        levels: { off: 'false', high: 'true' },
        budget: false,
      }),
    ).toBe('EFFORT_FALSE_TRUE')
    expect(
      reasoningShapeName({
        levels: { low: 'low', high: 'high', max: 'max' },
        budget: true,
      }),
    ).toBe('BUDGET_LOW_HIGH_MAX')
  })

  it('writes the levels from least to most thinking', () => {
    expect(
      formatReasoningShape({
        levels: { high: 'high', off: 'none' },
        budget: false,
      }),
    ).toBe(`{ levels: { off: 'none', high: 'high' }, budget: false }`)
  })

  it('writes one constant per distinct shape', () => {
    const shape = { levels: { high: 'high' }, budget: false }
    const { names, code } = reasoningShapeTable([shape, { ...shape }])
    expect([...names.values()]).toEqual(['EFFORT_HIGH'])
    expect(code).toBe(
      `const EFFORT_HIGH = { levels: { high: 'high' }, budget: false } as const`,
    )
  })

  it('reads an OpenAI shape from the efforts OpenRouter lists', () => {
    const shape = openAIReasoningShape([
      'max',
      'xhigh',
      'high',
      'medium',
      'low',
      'none',
    ])
    expect(shape && reasoningShapeName(shape)).toBe('EFFORT_NONE_LOW_TO_MAX')
    expect(openAIReasoningShape(undefined)).toBeUndefined()
    expect(() => openAIReasoningShape(['turbo'])).toThrow(/turbo/)
  })

  it('reads an Anthropic shape only for a model that always reasons', () => {
    const supported_efforts = ['max', 'xhigh', 'high', 'medium', 'low']
    const shape = anthropicReasoningShape({
      mandatory: true,
      supported_efforts,
    })
    expect(shape && reasoningShapeName(shape)).toBe('EFFORT_LOW_TO_MAX')
    expect(
      anthropicReasoningShape({
        mandatory: false,
        supported_efforts: [...supported_efforts, 'none'],
      }),
    ).toBeUndefined()
  })
})
