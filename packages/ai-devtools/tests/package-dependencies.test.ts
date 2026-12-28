import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

describe('@tanstack/ai-devtools-core package dependencies', () => {
  it('does not depend on or peer @tanstack/ai', () => {
    const pkg = JSON.parse(
      readFileSync(join(packageRoot, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
    }

    expect(pkg.dependencies?.['@tanstack/ai']).toBeUndefined()
    expect(pkg.peerDependencies?.['@tanstack/ai']).toBeUndefined()
  })
})
