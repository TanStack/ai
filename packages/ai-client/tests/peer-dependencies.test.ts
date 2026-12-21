import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

type PackageManifest = {
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

const readManifest = async (url: URL): Promise<PackageManifest> =>
  JSON.parse(await readFile(url, 'utf8')) as PackageManifest

describe('@tanstack/ai package peers', () => {
  it('declares @tanstack/ai as a peer in ai-client', async () => {
    const manifest = await readManifest(new URL('../package.json', import.meta.url))

    expect(manifest.dependencies?.['@tanstack/ai']).toBeUndefined()
    expect(manifest.peerDependencies?.['@tanstack/ai']).toBe('workspace:^')
  })

  it('declares @tanstack/ai as a peer in ai-devtools-core', async () => {
    const manifest = await readManifest(
      new URL('../../ai-devtools/package.json', import.meta.url),
    )

    expect(manifest.dependencies?.['@tanstack/ai']).toBeUndefined()
    expect(manifest.peerDependencies?.['@tanstack/ai']).toBe('workspace:^')
  })
})
