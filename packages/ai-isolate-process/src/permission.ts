/**
 * Node flags for the child process: the permission model, so the process can read only the files it must load, and a
 * cap on the V8 heap. The permission model is a second line of defence, not a security boundary.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ProcessEngine } from './types'

/**
 * Allow the package whose package.json Node found at `found`, and the packages it depends on.
 *
 * Node looks a package up through the path it finds first, which can be a symlink (a workspace package, or
 * pnpm's store), and then reads the package at its real path. The permission model checks both, so both are allowed.
 */
function allowPackage(
  found: string,
  paths: Set<string>,
  seen: Set<string> = new Set(),
): void {
  const manifest = realpathSync(found)
  paths.add(dirname(found))
  paths.add(dirname(manifest))
  // A separate set: in a flat install the lookup path is the real path, so `paths` already has it.
  if (seen.has(manifest)) return
  seen.add(manifest)
  let names: Array<string> = []
  try {
    const parsed: Record<string, Record<string, unknown> | undefined> =
      JSON.parse(readFileSync(manifest, 'utf8'))
    names = Object.keys({
      ...parsed.dependencies,
      ...parsed.optionalDependencies,
      ...parsed.peerDependencies,
    })
  } catch {
    return
  }
  for (const name of names) {
    try {
      const dependency = findPackageJSON(name, pathToFileURL(manifest).href)
      if (dependency) allowPackage(dependency, paths, seen)
    } catch {
      // an optional dependency that is not installed
    }
  }
}

/** The paths the child process may read: where the executor lives, and the engine with the packages it needs. */
function readablePaths(
  executorPath: string,
  engine: ProcessEngine,
): Array<string> {
  const paths = new Set([dirname(executorPath)])
  // Node reads the package.json files above a module to learn whether it is ESM, up to the first one that exists.
  for (let dir = dirname(executorPath); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json')
    paths.add(manifest)
    if (existsSync(manifest) || dirname(dir) === dir) break
  }
  try {
    const file = engine.module.startsWith('file:')
      ? fileURLToPath(engine.module)
      : isAbsolute(engine.module)
        ? engine.module
        : undefined
    if (file) paths.add(dirname(file))
    // The executor resolves a package name from where it lives. A file belongs to the closest package.json above it.
    const manifest = file
      ? findPackageJSON(pathToFileURL(file).href)
      : findPackageJSON(engine.module, pathToFileURL(executorPath).href)
    if (manifest) allowPackage(manifest, paths)
  } catch {
    // the executor reports a module it cannot load
  }
  return [...paths]
}

export function defaultExecArgv(
  executorPath: string,
  engine: ProcessEngine,
): Array<string> {
  return [
    // A TypeScript executor runs from source (tests). Node 22.18 and later strip types without the flag.
    ...(executorPath.endsWith('.ts') ? ['--experimental-strip-types'] : []),
    '--permission',
    ...readablePaths(executorPath, engine).map(
      (path) => `--allow-fs-read=${path}`,
    ),
    '--max-old-space-size=128',
  ]
}
