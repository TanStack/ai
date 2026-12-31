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
