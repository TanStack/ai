import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveToken } from './env.ts'
import { createSourceClient } from './source.ts'

const BASE_URL = 'https://forge.test/api/v1'

interface FakeResponse {
  status: number
  body: string
}

/** A fetch that answers each URL from `routes` and records every URL it got. */
function fakeSource(routes: Record<string, FakeResponse>) {
  const requested: Array<string> = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    const route = routes[url] ?? { status: 404, body: 'no route' }
    return new Response(route.body, { status: route.status })
  }
  const client = createSourceClient({
    token: 't',
    baseUrl: BASE_URL,
    fetchImpl,
  })
  return { client, requested }
}

function page(items: Array<number>, next: string | null): FakeResponse {
  return { status: 200, body: JSON.stringify({ items, next }) }
}

const TWO_PAGES = {
  [`${BASE_URL}/repos/o/r/pulls?state=open`]: page([1, 2], 'c2'),
  [`${BASE_URL}/repos/o/r/pulls?state=open&cursor=c2`]: page([3], null),
}

describe('createSourceClient', () => {
  it('paginate follows next and sends the cursor', async () => {
    const { client, requested } = fakeSource(TWO_PAGES)

    const items = await client.paginate<number>('/repos/o/r/pulls?state=open')

    expect(items).toEqual([1, 2, 3])
    expect(requested).toEqual([
      `${BASE_URL}/repos/o/r/pulls?state=open`,
      `${BASE_URL}/repos/o/r/pulls?state=open&cursor=c2`,
    ])
  })

  it('paginate stops at until and fetches no more pages', async () => {
    const { client, requested } = fakeSource(TWO_PAGES)

    const items = await client.paginate<number>('/repos/o/r/pulls?state=open', {
      until: (item) => item === 2,
    })

    expect(items).toEqual([1])
    expect(requested).toEqual([`${BASE_URL}/repos/o/r/pulls?state=open`])
  })

  it('rest throws with the status on a 404', async () => {
    const { client } = fakeSource({})

    await expect(client.rest('GET', '/repos/o/missing')).rejects.toThrow(
      'Source REST GET /repos/o/missing -> HTTP 404: no route',
    )
  })
})

describe('resolveToken', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('prefers SOURCE_MAINTAINER_TOKEN over TSS_TOKEN', async () => {
    vi.stubEnv('SOURCE_MAINTAINER_TOKEN', 'maintainer-token')
    vi.stubEnv('TSS_TOKEN', 'run-token')

    expect(await resolveToken()).toBe('maintainer-token')
  })

  it('uses TSS_TOKEN when SOURCE_MAINTAINER_TOKEN is unset', async () => {
    vi.stubEnv('SOURCE_MAINTAINER_TOKEN', undefined)
    vi.stubEnv('TSS_TOKEN', 'run-token')

    expect(await resolveToken()).toBe('run-token')
  })
})
