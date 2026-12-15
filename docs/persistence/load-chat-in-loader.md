---
title: Load a Chat in a Route Loader
id: load-chat-in-loader
---

Call `loadChat` in your route loader. Pass the result to `useChat` as `initialHydration`. The first render, server-side rendering included, shows the chat, and the client sends no load request on mount.

`initialHydration` works only with `persistence: true`, where the server stores the chat.

## Before you start

Your chat route must already work with `persistence: true`:

- The `POST` uses `withPersistence`. See [Chat persistence](./chat-persistence).
- The `GET` returns the thread with `reconstructChat`. See [The server owns the chat](./client-persistence#the-server-owns-the-chat).

Keep the `GET`. The client still uses it to load older messages, and to load the thread again after a remount.

## 1. Load the thread in a server function

This example uses TanStack Start. Check that the user owns the thread. Then call `loadChat`:

```ts
// src/server/get-chat.ts
import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { loadChat } from '@tanstack/ai-persistence'
import { persistence } from './persistence'

export const getChat = createServerFn({
  method: 'GET',
  // Messages can have `unknown` metadata values. The output type check of
  // Start rejects `unknown`, so turn off that check for this function.
  strict: { output: false },
})
  .validator((threadId: string) => threadId)
  .handler(async ({ data: threadId }) => {
    // loadChat does not check access. Check it here first.
    if (!(await ownsThread(getRequest(), threadId))) {
      throw new Error('Forbidden')
    }
    return loadChat(persistence, threadId, { limit: 50 })
  })

async function ownsThread(request: Request, threadId: string): Promise<boolean> {
  void request
  void threadId
  return true // Replace with your session and ownership check.
}
```

> [!WARNING]
> `loadChat` does not check access. It returns the full transcript of any `threadId` that you give it. Check that the current user owns the thread before you call it.

`loadChat(persistence, threadId, options)` returns the same data as the `GET`:

- `messages`: the transcript.
- `activeRun`: the run that still generates, or `null`.
- `interrupts`: the pending interrupts, or `null`.
- `page`: only when you pass `limit`.

The options are `limit`, `before`, and `includeRuns`. They work the same as the `limit` and `before` query params and the `includeRuns` option of `reconstructChat`.

## 2. Seed `useChat` from the route loader

Return the thread from the loader. Then pass it to `useChat` as `initialHydration`:

```tsx ignore
// src/routes/chat.$threadId.tsx
import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { getChat } from '../server/get-chat'

export const Route = createFileRoute('/chat/$threadId')({
  loader: ({ params }) => getChat({ data: params.threadId }),
  component: ChatPage,
})

function ChatPage() {
  const { threadId } = Route.useParams()
  const initialHydration = Route.useLoaderData()
  const { messages, hasOlderMessages, loadOlderMessages, sendMessage } =
    useChat({
      threadId,
      connection: fetchServerSentEvents('/api/chat'),
      persistence: true,
      history: { pageSize: 50 },
      initialHydration,
    })
  return (
    <div>
      {hasOlderMessages ? (
        <button
          type="button"
          onClick={() => {
            void loadOlderMessages().catch(() => {
              // Show a retry. The messages on screen stay.
            })
          }}
        >
          Load older
        </button>
      ) : null}
      {messages.map((message) => (
        <div key={message.id}>{message.role}</div>
      ))}
      <button type="button" onClick={() => void sendMessage('hi')}>
        Send
      </button>
    </div>
  )
}
```

You do not need an `isHydrating` check. `isHydrating` is `false` from the first render, because the client already has the thread.

The rules:

- `initialHydration` works only with `persistence: true`.
- `initialHydration` replaces `initialMessages` and `initialResumeSnapshot`. When it is set, the client ignores those two.
- Set `history.pageSize` to the same number as the `limit` of `loadChat`. Then "Load older" continues from the page that the loader loaded, and a send posts only the new turn.
- If you do not page the thread, leave out both `limit` and `history`.

The client trusts a seed one time. The router can give the same loader data to a later `useChat`, for example when the user opens another chat and comes back. That data can be old. So the chat shows it at once, and then loads the newest thread from the server. During that load, `isHydrating` is `true`.

Other SSR frameworks work the same way. Call `loadChat` in server-only code, for example a Next.js server component or a Remix `loader`. Check the owner first. Then pass the result to `initialHydration`.

## Keep a live run streaming

If a run still generates when the page loads, `loadChat` returns it in `activeRun`. Then:

- `isLoading` is `true` on the first render.
- On mount, the client rejoins the run, and the reply continues to stream.

This needs a resumable route:

- The `POST` records the stream with `durability`.
- The `GET` has the replay branch.

[The server owns the chat](./client-persistence#the-server-owns-the-chat) shows both. [Resumable streams](../resumable-streams/overview) explains how they work. Without them, the messages show, but the client cannot follow the live run.

## Which seed option

Each persistence mode has its own way to start the chat with messages:

| `persistence` | Who stores the chat | Seed it with |
| --- | --- | --- |
| `false` or omitted | Your app | `initialMessages` and `initialResumeSnapshot` |
| `true` | The server | `initialHydration`, from `loadChat` |
| A storage adapter | The browser | Nothing. The adapter restores the chat. |

## Check it

Open `/chat/<threadId>` for a thread that has messages:

1. View the page source. The messages are in the server HTML.
2. Open the network panel. On the first load, the page sends no `GET /api/chat?threadId=...` request. This is also true in React Strict Mode.
3. Reload while a reply streams. The reply shows at once, then continues to stream.

Your chat now shows on the first paint, with no loading state.
