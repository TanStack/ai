/**
 * Type-level tests for the `persistence` / `threadId` pairing on ChatClient.
 * These assertions are pure types. They never construct a client at runtime.
 *
 * `threadId` is always required. Do not apply a plain `Omit` to
 * `ChatClientOptions` later: that collapses the union and the `history` rule
 * disappears. Use `DistributedOmit`.
 */

import { describe, it } from 'vitest'
import { createChatClientOptions } from '../src/types'
import type { ChatHydrationResult } from '../src/connection-adapters'
import type {
  ChatClientOptions,
  ChatClientPersistence,
  DistributedOmit,
} from '../src/types'

const connection = {
  async *connect() {},
}
const persistence: ChatClientPersistence = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
}
const initialHydration: ChatHydrationResult = {
  messages: [],
  activeRun: null,
  interrupts: null,
}

describe('ChatClient persistence requires a threadId', () => {
  it('rejects persistence: true without a threadId', () => {
    const _typeCheck = () => {
      // @ts-expect-error threadId is required whenever persistence is on
      createChatClientOptions({ connection, persistence: true })
    }
    void _typeCheck
  })

  it('rejects a storage adapter without a threadId', () => {
    const _typeCheck = () => {
      // @ts-expect-error threadId is required whenever persistence is on
      createChatClientOptions({ connection, persistence })
    }
    void _typeCheck
  })

  it('accepts persistence when a threadId is supplied', () => {
    const _typeCheck = () => {
      createChatClientOptions({
        connection,
        persistence: true,
        threadId: 'support-42',
      })
      createChatClientOptions({
        connection,
        persistence,
        threadId: 'support-42',
      })
    }
    void _typeCheck
  })

  it('requires threadId for ephemeral chats too', () => {
    const _typeCheck = () => {
      // @ts-expect-error threadId is required
      createChatClientOptions({ connection })
      // @ts-expect-error threadId is required
      createChatClientOptions({ connection, persistence: false })
      createChatClientOptions({ connection, threadId: 'support-42' })
    }
    void _typeCheck
  })

  it('rejects `id` next to a required `threadId`', () => {
    const _typeCheck = () => {
      createChatClientOptions({
        connection,
        persistence: true,
        threadId: 'support-42',
        // @ts-expect-error id is not a ChatClient option
        id: 'legacy',
      })
    }
    void _typeCheck
  })

  it('does not list `id` on ChatClientOptions. `threadId` is present', () => {
    type Opts = ChatClientOptions<readonly []>
    // @ts-expect-error id is not a ChatClient option
    type _Id = Opts['id']
    type _ThreadId = Opts['threadId']
    const threadId: _ThreadId = 'support-42'
    void threadId
  })
})

describe('ChatClient history paging types', () => {
  it('accepts history.pageSize with persistence: true and a threadId', () => {
    const _typeCheck = () => {
      createChatClientOptions({
        connection,
        persistence: true,
        threadId: 'support-42',
        history: { pageSize: 50 },
      })
    }
    void _typeCheck
  })

  it('rejects history on a storage adapter', () => {
    const _typeCheck = () => {
      // @ts-expect-error history is only valid with persistence: true
      createChatClientOptions({
        connection,
        persistence,
        threadId: 'support-42',
        history: { pageSize: 50 },
      })
    }
    void _typeCheck
  })
})

describe('ChatClient initialHydration types', () => {
  it('accepts initialHydration with persistence: true', () => {
    const _typeCheck = () => {
      createChatClientOptions({
        connection,
        persistence: true,
        threadId: 'support-42',
        history: { pageSize: 50 },
        initialHydration,
      })
    }
    void _typeCheck
  })

  it('rejects initialHydration without persistence: true', () => {
    const _typeCheck = () => {
      // @ts-expect-error initialHydration is only valid with persistence: true
      createChatClientOptions({
        connection,
        persistence: false,
        threadId: 'support-42',
        initialHydration,
      })
      // @ts-expect-error initialHydration is only valid with persistence: true
      createChatClientOptions({
        connection,
        persistence,
        threadId: 'support-42',
        initialHydration,
      })
      // @ts-expect-error initialHydration is only valid with persistence: true
      createChatClientOptions({
        connection,
        threadId: 'support-42',
        initialHydration,
      })
    }
    void _typeCheck
  })

  it('accepts a boolean persistence value', () => {
    const _typeCheck = (isServerMode: boolean) => {
      createChatClientOptions({
        connection,
        persistence: isServerMode,
        threadId: 'support-42',
      })
    }
    void _typeCheck
  })

  it('keeps the rules through DistributedOmit, as the hooks use it', () => {
    type HookOptions = DistributedOmit<ChatClientOptions, 'onMessagesChange'>
    const seeded: HookOptions = {
      connection,
      persistence: true,
      threadId: 'support-42',
      initialHydration,
    }
    // @ts-expect-error initialHydration is only valid with persistence: true
    const unseeded: HookOptions = {
      connection,
      persistence: false,
      threadId: 'support-42',
      initialHydration,
    }
    const fromBoolean = (isServerMode: boolean): HookOptions => ({
      connection,
      persistence: isServerMode,
      threadId: 'support-42',
    })
    void seeded
    void unseeded
    void fromBoolean
  })
})
