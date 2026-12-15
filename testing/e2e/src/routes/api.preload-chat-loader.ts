import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import {
  loadChat,
  memoryPersistence,
  reconstructChat,
} from '@tanstack/ai-persistence'

/**
 * Provider-free server half of `/preload-chat-loader`. It mirrors the
 * `docs/persistence/load-chat-in-loader.md` pattern: a server function checks
 * that the caller owns the thread and returns `loadChat`. The route loader
 * calls it. The hydrate GET stays, as the docs say, but the spec expects the
 * page to send none.
 */

export const PRELOAD_THREAD_ID = 'preload-chat-loader'

const persistence = memoryPersistence()
// ponytail: seed the store directly, no run is needed for a finished thread.
const seeded = persistence.stores.messages.saveThread(PRELOAD_THREAD_ID, [
  { role: 'user', content: 'Show me the preloaded chat.' },
  { role: 'assistant', content: 'This reply came from the route loader.' },
])

// The e2e user owns only the seeded thread.
const ownsThread = (threadId: string) => threadId === PRELOAD_THREAD_ID

export const getPreloadedChat = createServerFn({
  method: 'GET',
  // Messages can have `unknown` metadata values, and the strict output type
  // check of Start rejects `unknown`. Same setting as the docs page.
  strict: { output: false },
})
  .validator((threadId: string) => threadId)
  .handler(async ({ data: threadId }) => {
    if (!ownsThread(threadId)) {
      throw new Error('Forbidden')
    }
    await seeded
    return loadChat(persistence, threadId)
  })

export const Route = createFileRoute('/api/preload-chat-loader')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await seeded
        return reconstructChat(persistence, request, {
          authorize: ownsThread,
        })
      },
    },
  },
})
