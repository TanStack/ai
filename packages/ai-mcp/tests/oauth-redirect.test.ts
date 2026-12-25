import { describe, expect, it, vi } from 'vitest'
import { createUserMcpTokenStore } from '../src/oauth-redirect'
import type { McpTokenSet } from '../src/oauth-redirect'

describe('createUserMcpTokenStore', () => {
  it('scopes load/save/clear to userId + serverId', async () => {
    const map = new Map<string, McpTokenSet>()
    const store = createUserMcpTokenStore({
      userId: 'u1',
      serverId: 'notion',
      backend: {
        get: async (userId, serverId) => map.get(`${userId}:${serverId}`),
        set: async (userId, serverId, tokens) => {
          map.set(`${userId}:${serverId}`, tokens)
        },
        delete: async (userId, serverId) => {
          map.delete(`${userId}:${serverId}`)
        },
        getPending: async () => undefined,
        setPending: async () => {},
        consumePending: async () => false,
      },
    })

    expect(await store.load()).toBeUndefined()
    await store.save({ accessToken: 'a1' })
    expect(await store.load()).toEqual({ accessToken: 'a1' })
    expect(map.get('u1:notion')).toEqual({ accessToken: 'a1' })
    await store.clear()
    expect(await store.load()).toBeUndefined()
  })

  it('passes userId, serverId, and state to the pending methods', async () => {
    const pending = { codeVerifier: 'v', state: 's1', expiresAt: 1 }
    const backend = {
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      getPending: vi.fn(async () => pending),
      setPending: vi.fn(async () => {}),
      consumePending: vi.fn(
        async (_userId: string, _serverId: string, state: string) =>
          state === 's1',
      ),
    }
    const store = createUserMcpTokenStore({
      userId: 'u1',
      serverId: 'notion',
      backend,
    })

    expect(await store.loadPending()).toBe(pending)
    expect(backend.getPending).toHaveBeenCalledWith('u1', 'notion')
    await store.savePending(pending)
    expect(backend.setPending).toHaveBeenCalledWith('u1', 'notion', pending)
    expect(await store.consumePending('s1')).toBe(true)
    expect(await store.consumePending('s2')).toBe(false)
    expect(backend.consumePending).toHaveBeenCalledWith('u1', 'notion', 's1')
  })
})
