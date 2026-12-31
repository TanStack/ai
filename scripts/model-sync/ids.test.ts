import { describe, expect, it } from 'vitest'
import { toModelConstName } from './ids'

describe('toModelConstName', () => {
  it('turns a stable OpenRouter id into a JS identifier', () => {
    expect(toModelConstName('anthropic/claude-opus-4.6')).toBe(
      'ANTHROPIC_CLAUDE_OPUS_4_6',
    )
  })

  it('turns a stripped provider id into a JS identifier', () => {
    expect(toModelConstName('gpt-5.6-luna-pro')).toBe('GPT_5_6_LUNA_PRO')
  })

  it('maps a leading tilde so an OpenRouter alias is a valid JS identifier', () => {
    expect(toModelConstName('~anthropic/claude-haiku-latest')).toBe(
      '_ANTHROPIC_CLAUDE_HAIKU_LATEST',
    )
  })

  it('fails loud on an id that could break out of a string literal', () => {
    expect(() => toModelConstName("x',\n  evil: '")).toThrow(
      /valid JS identifier/i,
    )
  })

  it('fails loud when the id cannot become a JS identifier', () => {
    expect(() => toModelConstName('openai/gpt-5.5!')).toThrow(
      /valid JS identifier/i,
    )
  })
})
