---
'@tanstack/ai-client': minor
'@tanstack/ai-persistence': minor
'@tanstack/ai-react': minor
'@tanstack/ai-preact': minor
'@tanstack/ai-octane': minor
'@tanstack/ai-solid': minor
'@tanstack/ai-vue': minor
'@tanstack/ai-svelte': minor
'@tanstack/ai-angular': minor
'@tanstack/ai-remix': minor
---

Load a server-owned chat in a route loader. `loadChat(persistence, threadId, { limit, before, includeRuns })` returns the same data as `reconstructChat`, as a plain object. It does not check access, so check that the user owns the thread before you call it. Pass the result to `useChat` (or `ChatClient`) as `initialHydration`, with `persistence: true`. The first render, server-side rendering included, shows the messages, and the first mount sends no load request. The client rejoins a run that is still active, and the reply continues to stream.
