import { describe, expect, it } from 'vitest'
import { makeReactBuilder } from '../src/frame/build'
import { createInMemoryFrameArtifactStore } from '../src/artifacts/store'
import { createFrameArtifacts } from '../src/artifacts/operations'
import type { ArtifactBuilder } from '../src/frame/types'

function fakeBuilder(): ArtifactBuilder {
  return makeReactBuilder(async ({ source }) => ({
    code: `/*built*/\n${source}`,
  }))
}

describe('private artifact ownership', () => {
  it('blocks another owner from read, list, and revise', async () => {
    const store = createInMemoryFrameArtifactStore()
    let n = 0
    const ops = (ownerId: string) =>
      createFrameArtifacts({
        store,
        builder: fakeBuilder(),
        ownerId,
        genId: () => `art_${++n}`,
        now: () => '2026-10-16T00:00:00Z',
      })
    const alice = ops('alice')
    const bob = ops('bob')

    await alice.create({
      kind: 'html-fragment',
      title: 'Secret',
      source: '<p>a</p>',
      fallbackText: 'fb',
      scope: 'private',
    })
    await alice.create({
      kind: 'html-fragment',
      title: 'Shared',
      source: '<p>s</p>',
      fallbackText: 'fb',
      scope: 'public-link',
    })

    expect(await bob.read({ artifactId: 'art_1' })).toBeUndefined()
    expect(await bob.read({ artifactId: 'art_2' })).toMatchObject({
      title: 'Shared',
    })
    expect(await bob.list()).toEqual([])
    expect(await bob.list({ scope: 'public-link' })).toMatchObject([
      { artifactId: 'art_2' },
    ])

    const stolen = await bob.revise({
      artifactId: 'art_1',
      source: '<p>b</p>',
    })
    expect(stolen).toMatchObject({ error: 'build-failed' })
    expect((await store.latest('art_1'))?.revision).toBe(1)
    expect((await store.latest('art_1'))?.ownership.ownerId).toBe('alice')

    const revised = await alice.revise({
      artifactId: 'art_1',
      source: '<p>a2</p>',
    })
    expect(revised).toMatchObject({ revision: 2 })
    expect((await store.get('art_1', 2))?.ownership.ownerId).toBe('alice')
  })
})
