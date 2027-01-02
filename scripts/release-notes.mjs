// Prints the CHANGELOG.md section for a package tag, for use as the body of
// its GitHub Release. Link to the tagged changelog if the section is too long.
// Prints nothing when the package or the version has no changelog entry.
//
// Usage: node scripts/release-notes.mjs @tanstack/ai@1.15.0
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function changelogSection(changelog, version) {
  const lines = changelog.split('\n')
  const start = lines.indexOf(`## ${version}`)
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.startsWith('## '))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

function readOptional(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

function main() {
  const tag = process.argv[2]
  const at = tag ? tag.lastIndexOf('@') : -1
  if (at < 1) {
    console.error('usage: node scripts/release-notes.mjs <name>@<version>')
    process.exit(2)
  }
  const name = tag.slice(0, at)
  const version = tag.slice(at + 1)
  const packages = join(process.cwd(), 'packages')
  for (const dir of readdirSync(packages)) {
    const manifest = readOptional(join(packages, dir, 'package.json'))
    if (!manifest || JSON.parse(manifest).name !== name) continue
    const changelog = readOptional(join(packages, dir, 'CHANGELOG.md'))
    if (!changelog) return
    const notes = changelogSection(changelog, version)
    // GitHub rejects release bodies over 125,000 characters.
    console.log(
      Array.from(notes).length > 125_000
        ? `[Full changelog](https://github.com/TanStack/ai/blob/${tag}/packages/${dir}/CHANGELOG.md)`
        : notes,
    )
    return
  }
}

if (process.argv[1] && process.argv[1].endsWith('release-notes.mjs')) {
  main()
}
