// @ts-expect-error -- ioredis-mock has no bundled types; the adapter only uses
//   the lowercase RedisLike subset ioredis-mock implements (cast below).
import RedisMock from 'ioredis-mock'
import { describe, expect, it, vi } from 'vitest'
import { fromNodeRedis, redis } from '../../src/providers/redis'
import type { RedisLike } from '../../src/providers/redis'
import { runMemoryAdapterContract } from '../../src/testkit/contract'

function mockClient(): RedisLike {
  return new RedisMock() as unknown as RedisLike
}

runMemoryAdapterContract('redis', () =>
  redis({ redis: mockClient(), prefix: `test:${crypto.randomUUID()}` }),
)

describe('redis malformed rows', () => {
  it('skips a malformed record on read but does NOT delete it', async () => {
    const prefix = `test:${crypto.randomUUID()}`
    const client = mockClient()
    const adapter = redis({ redis: client, prefix })
    const scope = { threadId: 's', userId: 'u', tenantId: 't' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await adapter.save(scope, {
        user: 'good memory about penguins',
        assistant: 'noted',
      })
      // Find the stored record ids from the scope index and corrupt one.
      // Index key is {tenantId}:{userId}:{threadId} (unset dims use escaped `_`).
      const indexKey = `${prefix}:index:t:u:s`
      const ids = await client.smembers(indexKey)
      expect(ids.length).toBeGreaterThan(0)
      const badId = ids[0] as string
      const badKey = `${prefix}:record:${badId}`
      await client.set(badKey, '{ not valid json')

      // recall skips the corrupted row without throwing.
      const result = await adapter.recall(scope, 'penguins')
      expect(result.fragments?.some((f) => f.source === badId)).toBeFalsy()

      // Load-bearing: the malformed row is LEFT IN PLACE, not deleted.
      expect(await client.get(badKey)).toBe('{ not valid json')
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('redis scope isolation', () => {
  it('respects the tenantId dimension of scope', async () => {
    const prefix = `test:${crypto.randomUUID()}`
    const adapter = redis({ redis: mockClient(), prefix })
    await adapter.save(
      { threadId: 's', userId: 'u', tenantId: 'tenant-a' },
      {
        user: 'tenant A confidential penguins',
        assistant: 'ok',
      },
    )
    const otherTenant = await adapter.recall(
      { threadId: 's', userId: 'u', tenantId: 'tenant-b' },
      'penguins',
    )
    expect(otherTenant.systemPrompt).toBe('')
    expect(otherTenant.fragments ?? []).toHaveLength(0)

    const sameTenant = await adapter.recall(
      { threadId: 's', userId: 'u', tenantId: 'tenant-a' },
      'penguins',
    )
    expect(sameTenant.systemPrompt.toLowerCase()).toContain('penguins')
  })

  it('does not recall a record whose stored scope differs from the index it was found in', async () => {
    const prefix = `test:${crypto.randomUUID()}`
    const client = mockClient()
    const adapter = redis({ redis: client, prefix })
    await adapter.save(
      { threadId: 's', userId: 'u', tenantId: 'tenant-a' },
      {
        user: 'tenant A confidential penguins',
        assistant: 'ok',
      },
    )
    // Simulate a stale index entry: tenant-b's index now also points at a
    // tenant-a record (for example after the record id was rewritten under
    // another scope). The index alone must not grant access to it.
    const ids = await client.smembers(`${prefix}:index:tenant-a:u:s`)
    expect(ids.length).toBeGreaterThan(0)
    const foreignIndex = `${prefix}:index:tenant-b:u:s`
    await client.sadd(foreignIndex, ...ids)

    const otherTenant = await adapter.recall(
      { threadId: 's', userId: 'u', tenantId: 'tenant-b' },
      'penguins',
    )
    expect(otherTenant.systemPrompt).toBe('')
    expect(otherTenant.fragments ?? []).toHaveLength(0)

    // The stale pointer is cleaned out of tenant-b's index, but the record
    // itself is left in place for its own scope.
    expect(await client.smembers(foreignIndex)).toHaveLength(0)
    for (const id of ids) {
      expect(await client.get(`${prefix}:record:${id}`)).not.toBeNull()
    }
    const sameTenant = await adapter.recall(
      { threadId: 's', userId: 'u', tenantId: 'tenant-a' },
      'penguins',
    )
    expect(sameTenant.systemPrompt.toLowerCase()).toContain('penguins')
  })

  it('skips a record with no stored scope instead of throwing', async () => {
    const prefix = `test:${crypto.randomUUID()}`
    const client = mockClient()
    const adapter = redis({ redis: client, prefix })
    const scope = { threadId: 's', userId: 'u', tenantId: 't' }
    await client.set(
      `${prefix}:record:scopeless`,
      JSON.stringify({
        id: 'scopeless',
        text: 'scopeless penguins',
        kind: 'message',
        createdAt: Date.now(),
      }),
    )
    await client.sadd(`${prefix}:index:t:u:s`, 'scopeless')

    const result = await adapter.recall(scope, 'penguins')
    expect(result.systemPrompt).toBe('')
    expect(result.fragments ?? []).toHaveLength(0)
    // Index entry dropped, record left in place in case it is recoverable.
    expect(await client.smembers(`${prefix}:index:t:u:s`)).toHaveLength(0)
    expect(await client.get(`${prefix}:record:scopeless`)).not.toBeNull()
  })

  it('does not hit a tenant-scoped index when tenantId is omitted on recall', async () => {
    // Redis keys missing dims as `_`, so omit ≠ "match any".
    const prefix = `test:${crypto.randomUUID()}`
    const adapter = redis({ redis: mockClient(), prefix })
    await adapter.save(
      { threadId: 's', userId: 'u', tenantId: 'tenant-a' },
      {
        user: 'tenant-scoped only',
        assistant: 'ok',
      },
    )
    const withoutTenant = await adapter.recall(
      { threadId: 's', userId: 'u' },
      'tenant-scoped',
    )
    expect(withoutTenant.systemPrompt).toBe('')
  })
})

describe('redis scope-key hardening', () => {
  it('escapes the delimiter so scope values containing ":" cannot collide', async () => {
    const prefix = `test:${crypto.randomUUID()}`
    const client = mockClient()
    const adapter = redis({ redis: client, prefix })

    // Without escaping, { userId: 'a:b', threadId: 'c' } and
    // { userId: 'a', threadId: 'b:c' } both serialize to key `_:a:b:c`.
    await adapter.save(
      { userId: 'a:b', threadId: 'c' },
      {
        user: 'confidential tenant one data',
        assistant: 'ok',
      },
    )
    const other = await adapter.recall(
      { userId: 'a', threadId: 'b:c' },
      'confidential',
    )
    expect(other.systemPrompt).toBe('')
    expect(other.fragments ?? []).toHaveLength(0)
  })

  it('escapes ":" inside tenantId so 3-segment keys cannot collide', async () => {
    const prefix = `test:${crypto.randomUUID()}`
    const adapter = redis({ redis: mockClient(), prefix })
    // Without escaping, { tenantId: 'a:b', userId: 'c', threadId: 'd' } and
    // { tenantId: 'a', userId: 'b:c', threadId: 'd' } both serialize to
    // `a:b:c:d`.
    await adapter.save(
      { tenantId: 'a:b', userId: 'c', threadId: 'd' },
      {
        user: 'escape-tenant-a secret',
        assistant: 'ok',
      },
    )
    const other = await adapter.recall(
      { tenantId: 'a', userId: 'b:c', threadId: 'd' },
      'escape-tenant',
    )
    expect(other.systemPrompt).toBe('')
    expect(other.fragments ?? []).toHaveLength(0)
  })

  it('does not collide literal "_" tenantId or userId with omitted scope dimensions', async () => {
    const prefix = `test:${crypto.randomUUID()}`
    const adapter = redis({ redis: mockClient(), prefix })

    await adapter.save(
      { tenantId: '_', userId: 'u', threadId: 't' },
      { user: 'literal underscore tenant secret', assistant: 'ok' },
    )
    const omittedTenant = await adapter.recall(
      { userId: 'u', threadId: 't' },
      'literal underscore tenant',
    )
    expect(omittedTenant.systemPrompt).toBe('')
    expect(omittedTenant.fragments ?? []).toHaveLength(0)

    await adapter.save(
      { tenantId: 'acme', userId: '_', threadId: 't' },
      { user: 'literal underscore user secret', assistant: 'ok' },
    )
    const omittedUser = await adapter.recall(
      { tenantId: 'acme', threadId: 't' },
      'literal underscore user',
    )
    expect(omittedUser.systemPrompt).toBe('')
    expect(omittedUser.fragments ?? []).toHaveLength(0)
  })
})

describe('fromNodeRedis', () => {
  it('translates camelCase node-redis methods into lowercase RedisLike calls', async () => {
    const calls: Array<{ method: string; args: Array<unknown> }> = []
    const fakeNodeRedis = {
      get: async (key: string) => {
        calls.push({ method: 'get', args: [key] })
        return null
      },
      set: async (key: string, value: string) => {
        calls.push({ method: 'set', args: [key, value] })
        return 'OK'
      },
      del: async (keys: Array<string> | string) => {
        calls.push({ method: 'del', args: [keys] })
        return Array.isArray(keys) ? keys.length : 1
      },
      sAdd: async (key: string, members: string | Array<string>) => {
        calls.push({ method: 'sAdd', args: [key, members] })
        return Array.isArray(members) ? members.length : 1
      },
      sRem: async (key: string, members: string | Array<string>) => {
        calls.push({ method: 'sRem', args: [key, members] })
        return Array.isArray(members) ? members.length : 1
      },
      sMembers: async (key: string) => {
        calls.push({ method: 'sMembers', args: [key] })
        return []
      },
      mGet: async (keys: Array<string>) => {
        calls.push({ method: 'mGet', args: [keys] })
        return []
      },
    }

    const wrapped = fromNodeRedis(fakeNodeRedis)
    await wrapped.set('k', 'v')
    await wrapped.sadd('s', 'a', 'b')
    await wrapped.mget('k1', 'k2')
    await wrapped.del('d1', 'd2')

    expect(calls.find((c) => c.method === 'set')).toMatchObject({
      args: ['k', 'v'],
    })
    // Variadic members forwarded as an array so node-redis' overload resolves right.
    expect(
      calls.find(
        (c) =>
          c.method === 'sAdd' &&
          Array.isArray(c.args[1]) &&
          (c.args[1] as Array<string>).length === 2,
      ),
    ).toBeTruthy()
    expect(calls.find((c) => c.method === 'mGet')).toMatchObject({
      args: [['k1', 'k2']],
    })
    expect(calls.find((c) => c.method === 'del')).toMatchObject({
      args: [['d1', 'd2']],
    })
  })
})
