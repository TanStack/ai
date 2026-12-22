import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const workflow = readFileSync('.github/workflows/release.yml', 'utf8')
const fallback = workflow
  .split('- name: Publish versions missing from npm')[1]
  ?.split('- name: Generate Docs')[0]

test('fallback publishing creates GitHub Releases for package tags without releases', () => {
  assert.ok(fallback, 'fallback publish step exists')
  assert.match(fallback, /gh release create .*--generate-notes/)
  assert.match(fallback, /gh api --paginate .*releases/)
  assert.match(fallback, /GH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/)
})
