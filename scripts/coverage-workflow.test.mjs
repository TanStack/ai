import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const pr = readFileSync('.source/workflows/pr.ts', 'utf8')
const coverage = readFileSync('.source/workflows/coverage.ts', 'utf8')
const rootPackage = JSON.parse(readFileSync('package.json', 'utf8'))

describe('coverage workflows', () => {
  it('runs PR coverage in the test job with the shared Vitest arguments', () => {
    assert.ok(pr.includes('--coverage.reporter=json-summary'))
    assert.ok(pr.includes('--coverage.include=src/**'))
    assert.ok(!rootPackage.scripts['test:pr:sharded'].includes('test:lib'))
    assert.ok(rootPackage.scripts['test:pr:sharded'].includes('test:types'))
  })

  it('restores PR coverage from the task cache and measures the merge base', () => {
    assert.ok(coverage.includes("name: 'Restore coverage for this PR'"))
    assert.ok(!coverage.includes("name: 'Coverage for this PR'"))
    assert.ok(coverage.includes("name: 'Coverage for the merge base'"))
    assert.ok(coverage.includes("'--coverage.reporter=json-summary'"))
    assert.ok(coverage.includes("'--coverage.include=src/**'"))
  })
})
