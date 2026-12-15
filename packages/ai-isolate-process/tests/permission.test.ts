import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultExecArgv } from '../src/permission'

// A flat npm install: every package is a real directory, with no symlink. The lookup path is the real path.
const root = mkdtempSync(join(tmpdir(), 'process-isolate-flat-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function writePackage(name: string, dependencies: Record<string, string> = {}) {
  const dir = join(root, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js', dependencies }),
  )
  writeFileSync(join(dir, 'index.js'), '')
  return dir
}

describe('defaultExecArgv', () => {
  it('allows the dependencies of the engine in a flat install', () => {
    const host = writePackage('host')
    writePackage('engine', { dep: '1.0.0' })
    writePackage('dep', { 'dep-of-dep': '1.0.0' })
    writePackage('dep-of-dep')
    const flags = defaultExecArgv(join(host, 'executor.js'), {
      module: 'engine',
    })
    const allowed = (name: string): boolean =>
      flags.some((flag) => flag.endsWith(`${sep}node_modules${sep}${name}`))
    expect(flags).toContain('--permission')
    expect(allowed('engine')).toBe(true)
    expect(allowed('dep')).toBe(true)
    expect(allowed('dep-of-dep')).toBe(true)
  })

  it('turns on type stripping only for a TypeScript executor', () => {
    const host = join(root, 'node_modules', 'host')
    expect(
      defaultExecArgv(join(host, 'executor.ts'), { module: 'engine' }),
    ).toContain('--experimental-strip-types')
    expect(
      defaultExecArgv(join(host, 'executor.js'), { module: 'engine' }),
    ).not.toContain('--experimental-strip-types')
  })
})
