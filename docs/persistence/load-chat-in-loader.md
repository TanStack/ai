---
title: Load a Chat in a Route Loader
id: load-chat-in-loader
---

Call `loadChat` in your route loader. Pass its `messages` to `useChat` as `initialMessages`. The first render, server-side rendering included, shows the chat. On mount, the client still loads the thread from the server, so it finds a run that started after the loader ran.

This guide is for `persistence: true`, where the server stores the chat.

## Before you start

Your chat route must already work with `persistence: true`:

- The `POST` uses `withPersistence`. See [Chat persistence](./chat-persistence).
- The `GET` returns the thread with `reconstructChat`. See [The server owns the chat](./client-persistence#the-server-owns-the-chat).

Keep the `GET`. On mount, the client uses it to load the newest thread, rejoin a live run, and show pending interrupts. It also loads older messages with it.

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

`loadChat(persistence, threadId, options)` returns the same data as the `GET`, as a plain object. The page needs only its `messages`.

The options are `limit`, `before`, and `includeRuns`. They work the same as the `limit` and `before` query params and the `includeRuns` option of `reconstructChat`.

## 2. Start `useChat` with the loaded messages

Return the thread from the loader. Then pass its `messages` to `useChat` as `initialMessages`:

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
  const chat = Route.useLoaderData()
  const { messages, hasOlderMessages, loadOlderMessages, sendMessage } =
    useChat({
      threadId,
      connection: fetchServerSentEvents('/api/chat'),
      persistence: true,
      history: { pageSize: 50 },
      initialMessages: chat.messages,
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

The rules:

- `isHydrating` is `true` until the mount load ends. Do not hide `messages` while it is `true`, or the first paint shows a loading state.
- When the mount load ends, the thread from the server replaces `initialMessages`.
- Set `history.pageSize` to the same number as the `limit` of `loadChat`. Then the mount load returns the same window, and "Load older" continues from it.
- If you do not page the thread, leave out both `limit` and `history`.

The router can give old loader data to a later `useChat`, for example when the user opens another chat and comes back. The chat shows that data at once. The mount load then replaces it with the newest thread.

Other SSR frameworks work the same way. Call `loadChat` in server-only code, for example a Next.js server component or a Remix `loader`. Check the owner first. Then pass its `messages` to `initialMessages`.

## Keep a live run streaming

If a run generates when the page mounts, the mount load finds it. The client rejoins the run, and the reply continues to stream. This is also true for a run that started after the loader ran.

This needs a resumable route:

- The `POST` records the stream with `durability`.
- The `GET` has the replay branch.

[The server owns the chat](./client-persistence#the-server-owns-the-chat) shows both. [Resumable streams](../resumable-streams/overview) explains how they work. Without them, the messages show, but the client cannot follow the live run.

## Which seed option

Each persistence mode has its own way to start the chat with messages:

| `persistence` | Who stores the chat | Seed it with |
| --- | --- | --- |
| `false` or omitted | Your app | `initialMessages` and `initialResumeSnapshot` |
| `true` | The server | `initialMessages`, from `loadChat` in a route loader. The client then loads the thread on mount. |
| A storage adapter | The browser | Nothing. The adapter restores the chat. |

## Check it

Open `/chat/<threadId>` for a thread that has messages:

1. View the page source. The messages are in the server HTML.
2. Reload while a reply streams. The messages show at once, and the reply continues to stream after the mount load.

Your chat now shows on the first paint.
