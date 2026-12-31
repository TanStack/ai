import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { changelogSection } from './release-notes.mjs'

const changelog = `# @tanstack/ai

## 1.15.0

### Minor Changes

- Add genUI

## 1.14.0

### Patch Changes

- Fix a stream
`

it('returns the section for one version, without its heading', () => {
  expect(changelogSection(changelog, '1.15.0')).toBe(
    '### Minor Changes\n\n- Add genUI',
  )
  expect(changelogSection(changelog, '1.14.0')).toBe(
    '### Patch Changes\n\n- Fix a stream',
  )
})

it('returns an empty string when the version has no entry', () => {
  expect(changelogSection(changelog, '1.1')).toBe('')
  expect(changelogSection(changelog, '9.0.0')).toBe('')
})

it('links to the tagged changelog for a release over the GitHub body limit', () => {
  const tag = '@tanstack/ai-acp@0.2.4'
  const notes = execFileSync(
    process.execPath,
    ['scripts/release-notes.mjs', tag],
    {
      encoding: 'utf8',
    },
  )
  expect(notes.trim()).toBe(
    `[Full changelog](https://github.com/TanStack/ai/blob/${tag}/packages/ai-acp/CHANGELOG.md)`,
  )
})
