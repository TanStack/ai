import { createMcpHandler } from '@modelcontextprotocol/server'
import type { AuthInfo, McpServerFactory } from '@modelcontextprotocol/server'

type List = 'tools' | 'resources' | 'prompts'

/** A list invalidation. Keep the opaque owner key intact across instances. */
export type MCPListChange = {
  owner: string | null
  list: List
}

/** Fan out each change to all instances. Return a cleanup function from subscribe. */
export type MCPListChangeBus = {
  publish: (change: MCPListChange) => void | Promise<void>
  subscribe: (listener: (change: MCPListChange) => void) => () => void
}

/** Share one bus between servers in a process that serve the same lists. */
export function inMemoryListChangeBus(): MCPListChangeBus {
  const listeners = new Set<(change: MCPListChange) => void>()
  return {
    publish(change) {
      for (const listener of listeners) listener(change)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

// Sessions, tasks and list changes belong to the client id plus the subject.
export function ownerOf(
  authInfo: Pick<AuthInfo, 'clientId' | 'extra'> | undefined,
) {
  if (authInfo === undefined) return undefined
  const subject = authInfo.extra?.sub
  return JSON.stringify([
    authInfo.clientId,
    typeof subject === 'string' ? subject : null,
  ])
}

export type ListChanges = {
  /** The lists this server can publish on spec 2026 HTTP. */
  lists: ReadonlyArray<List>
  /** Defaults to an in-process bus private to this server. */
  bus?: MCPListChangeBus
}

export type PublishListChanged = (
  list: List,
  caller?: Pick<AuthInfo, 'clientId' | 'extra'>,
) => Promise<void>

export function createListPublisher(
  options: ListChanges | undefined,
  factory: McpServerFactory,
  onerror?: (error: Error) => void,
) {
  const lists = new Set(options?.lists)
  const bus = options?.bus ?? inMemoryListChangeBus()
  const publish: PublishListChanged = async (list, caller) => {
    if (!lists.has(list)) {
      throw new TypeError(`List changes are disabled for ${list}`)
    }
    await bus.publish({ list, owner: ownerOf(caller) ?? null })
  }

  // The SDK bus gets no request context. Bind one per listen request so
  // concurrent callers never share an identity. Keep the SDK's server-wide
  // limit across these handlers, including requests still opening.
  // Keep the Request itself alive until teardown. In Node, keeping only
  // request.signal lets GC break the link to the socket's AbortController.
  const active = new Set<Request>()
  async function listen(request: Request, authInfo: AuthInfo | undefined) {
    if (active.size >= 1024) {
      return new Response('Subscription limit reached', { status: 503 })
    }
    const owner = ownerOf(authInfo) ?? null
    let subscribed = false
    const handler = createMcpHandler(factory, {
      legacy: 'reject',
      onerror,
      keepAliveMs: 15_000,
      bus: {
        publish() {
          // Publishers use the shared bus above. The SDK only subscribes.
        },
        subscribe(listener) {
          const unsubscribe = bus.subscribe((change) => {
            if (change.owner === owner && lists.has(change.list)) {
              listener({ kind: `${change.list}_list_changed` })
            }
          })
          subscribed = true
          return () => {
            active.delete(request)
            unsubscribe()
          }
        },
      },
    })
    active.add(request)
    try {
      return await handler.fetch(request, { authInfo })
    } finally {
      // The SDK skips subscribe for invalid requests and empty filters.
      if (!subscribed) active.delete(request)
    }
  }
  return { lists, publish, listen }
}
