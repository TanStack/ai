// Publishes package versions that are already in git but missing from npm.
//
// changesets/action publishes only when .changeset/ is empty. A failed
// publish (npm provenance 500, for example) leaves dependents on the
// registry and the dependency off it. The next push usually adds
// changesets, so the action opens a version PR and never retries.
//
// This script hides packages the release token cannot update (no npm
// package yet, or only 0.0.x seeds that return E404). changeset publish
// then ships the rest. The private flags stay in the CI checkout.
//
// Usage: node scripts/publish-missing-versions.mjs --apply
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const REGISTRY = 'https://registry.npmjs.org'

export function isReleasedVersion(version) {
  const match = /^(\d+)\.(\d+)\.\d+/.exec(version)
  if (!match) return false
  return Number(match[1]) > 0 || Number(match[2]) > 0
}

/**
 * @param {Array<{ name: string, version: string, private?: boolean, versions: string[] | null }>} packages
 * `versions: null` means the registry has no such package (HTTP 404).
 */
export function planRetry(packages) {
  const publish = []
  const hide = []
  for (const pkg of packages) {
    if (pkg.private) continue
    if (pkg.versions?.includes(pkg.version)) continue
    if (pkg.versions?.some(isReleasedVersion)) publish.push(pkg.name)
    else hide.push(pkg.name)
  }
  return { publish, hide }
}

export function markPrivate(text) {
  if (/"private"\s*:/.test(text)) return text
  const next = text.replace(
    /("version"\s*:\s*"[^"]+"\s*,\n)/,
    '$1  "private": true,\n',
  )
  if (next === text) {
    throw new Error('package.json has no version field to mark private')
  }
  return next
}

async function registryVersions(name) {
  const res = await fetch(`${REGISTRY}/${name.replace('/', '%2f')}`)
  if (res.status === 404) return null
  if (!res.ok) {
    throw new Error(`registry ${res.status} for ${name}`)
  }
  const data = await res.json()
  return Object.keys(data.versions ?? {})
}

function workspacePackages(root) {
  const dir = join(root, 'packages')
  const found = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name, 'package.json')
    try {
      const json = JSON.parse(readFileSync(path, 'utf8'))
      found.push({ path, json })
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      throw error
    }
  }
  return found
}

async function main() {
  const apply = process.argv.includes('--apply')
  const planOnly = process.argv.includes('--plan')
  if (!apply && !planOnly) {
    console.error(
      'usage: node scripts/publish-missing-versions.mjs --plan|--apply',
    )
    process.exit(2)
  }
  const root = process.cwd()
  const found = workspacePackages(root)
  const versions = await Promise.all(
    found.map((pkg) => registryVersions(pkg.json.name)),
  )
  const plan = planRetry(
    found.map((pkg, i) => ({
      name: pkg.json.name,
      version: pkg.json.version,
      private: pkg.json.private === true,
      versions: versions[i],
    })),
  )
  if (apply) {
    for (const pkg of found) {
      if (!plan.hide.includes(pkg.json.name)) continue
      writeFileSync(pkg.path, markPrivate(readFileSync(pkg.path, 'utf8')))
    }
  }
  console.log(`retry ${plan.publish.length}`)
  if (plan.publish.length > 0) {
    console.log(plan.publish.join('\n'))
  }
}

if (
  process.argv[1] &&
  process.argv[1].endsWith('publish-missing-versions.mjs')
) {
  main()
}
