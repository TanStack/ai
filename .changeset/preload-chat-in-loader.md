---
'@tanstack/ai-persistence': minor
---

Add `loadChat(persistence, threadId, { limit, before, includeRuns })`. It returns the same data as `reconstructChat`, as a plain object, for a route loader. It does not check access, so check that the user owns the thread before you call it. Pass its `messages` to `useChat` as `initialMessages` with `persistence: true`. The first render, server-side rendering included, shows the messages. The client still loads the thread on mount.
