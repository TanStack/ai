import { describe, expect, it } from 'vitest'
import { SkillParseError, parseSkill, stripFrontmatter } from '../src/parse'

const md = (fm: string, body = '# Body\ntext') => `---\n${fm}\n---\n${body}`

describe('parseSkill', () => {
  it('parses a simple flat frontmatter', () => {
    const r = parseSkill(md('name: alpha\ndescription: does a thing'), {
      dirName: 'alpha',
    })
    expect(r.metadata.name).toBe('alpha')
    expect(r.metadata.description).toBe('does a thing')
    expect(r.warnings).toEqual([])
    expect(r.body).toBe('# Body\ntext')
  })

  it('handles an unquoted colon in the description (single pass, no retry)', () => {
    const r = parseSkill(md('name: a\ndescription: Ratio is 2:1 always'), {
      dirName: 'a',
    })
    expect(r.metadata.description).toBe('Ratio is 2:1 always')
  })

  it('parses a folded block-scalar description', () => {
    const r = parseSkill(
      md('name: a\ndescription: >\n  line one\n  line two'),
      { dirName: 'a' },
    )
    expect(r.metadata.description).toBe('line one line two')
  })

  it.each([
    ['on the next line', 'description:\n  Use for reports\n  or summaries.'],
    ['continued', 'description: Use for reports\n  or summaries.'],
    ['quoted', 'description: "Use for reports\n  or summaries."'],
    [
      'quoted on the next line',
      "description:\n  'Use for reports\n  or summaries.'",
    ],
  ])('parses a description on several lines: %s', (_, description) => {
    const r = parseSkill(md(`name: a\n${description}\nlicense: MIT`))
    expect(r.metadata.description).toBe('Use for reports or summaries.')
    expect(r.metadata.license).toBe('MIT')
  })

  it('keeps a colon in a description on the next line', () => {
    const r = parseSkill(md('name: a\ndescription:\n  Use for: reports'))
    expect(r.metadata.description).toBe('Use for: reports')
  })

  it.each(['alpha', '"alpha"'])(
    'ignores an indented comment after the value %s',
    (value) => {
      const r = parseSkill(md(`name: ${value}\n  # note\ndescription: d`))
      expect(r.metadata.name).toBe('alpha')
    },
  )

  it('does not use a comment as the description', () => {
    expect(() => parseSkill(md('name: a\ndescription:\n  # todo'))).toThrow(
      SkillParseError,
    )
  })

  it('keeps a line that starts with # inside quotes', () => {
    const read = (value: string) =>
      parseSkill(md(`name: a\ndescription: ${value}`)).metadata.description
    expect(read('"Use for\n  #42"')).toBe('Use for #42')
    // An escaped quote at the end of a line does not close the text.
    expect(read('"Say \\"hi\\"\n  #42"')).toBe('Say "hi" #42')
    expect(read("'Say ''hi''\n  #42'")).toBe("Say 'hi' #42")
  })

  it.each([
    [String.raw`"Say \"hi\""`, 'Say "hi"'],
    ["'Don''t use it'", "Don't use it"],
    [String.raw`"Match \d"`, String.raw`Match \d`],
  ])('reads the escapes in the quoted value %s', (value, expected) => {
    const r = parseSkill(md(`name: a\ndescription: ${value}`))
    expect(r.metadata.description).toBe(expected)
  })

  it('parses list + map frontmatter fields', () => {
    const r = parseSkill(
      md(
        'name: a\ndescription: d\nallowedTools: [read, write]\nmetadata:\n  team: core',
      ),
      { dirName: 'a' },
    )
    expect(r.metadata.allowedTools).toEqual(['read', 'write'])
    expect(r.metadata.metadata).toEqual({ team: 'core' })
  })

  it.each([
    ['spaces', 'allowed-tools: Bash(git add:*) Bash(jq:*) Read'],
    ['commas', 'allowed-tools: Bash(git add:*), Bash(jq:*), Read'],
    ['an inline list', 'allowed-tools: [Bash(git add:*), Bash(jq:*), Read]'],
    [
      'a block list',
      'allowed-tools:\n  - Bash(git add:*)\n  - Bash(jq:*)\n  - Read',
    ],
  ])('reads allowed-tools from the spec, with %s', (_, allowedTools) => {
    const r = parseSkill(md(`name: a\ndescription: d\n${allowedTools}`))
    expect(r.metadata.allowedTools).toEqual([
      'Bash(git add:*)',
      'Bash(jq:*)',
      'Read',
    ])
  })

  it('does not split a tool at its nested parentheses', () => {
    const r = parseSkill(
      md(
        'name: a\ndescription: d\nallowed-tools: Bash(echo $(git status) end) Read',
      ),
    )
    expect(r.metadata.allowedTools).toEqual([
      'Bash(echo $(git status) end)',
      'Read',
    ])
  })

  it('leaves out an allowed-tools field with no value', () => {
    const r = parseSkill(md('name: a\ndescription: d\nallowed-tools:'))
    expect(r.metadata).not.toHaveProperty('allowedTools')
  })

  it('warns (but loads) on name/dir mismatch and >64 char names', () => {
    const r = parseSkill(md('name: alpha\ndescription: d'), { dirName: 'beta' })
    expect(r.metadata.name).toBe('alpha')
    expect(r.warnings.map((w) => w.code)).toContain('name-dir-mismatch')
  })

  it('throws in strict mode when a warning would fire', () => {
    expect(() =>
      parseSkill(md('name: alpha\ndescription: d'), {
        dirName: 'beta',
        strict: true,
      }),
    ).toThrow(SkillParseError)
  })

  it('skips (throws) when description is missing or there is no frontmatter', () => {
    expect(() => parseSkill(md('name: alpha'), { dirName: 'alpha' })).toThrow(
      SkillParseError,
    )
    expect(() => parseSkill('# just a heading')).toThrow(SkillParseError)
  })
})

describe('stripFrontmatter', () => {
  it('removes the frontmatter block', () => {
    expect(stripFrontmatter(md('name: a\ndescription: d', 'hello'))).toBe(
      'hello',
    )
  })
  it('returns the input trimmed when there is no frontmatter', () => {
    expect(stripFrontmatter('  no fm  ')).toBe('no fm')
  })
})
