---
'@tanstack/ai': minor
'@tanstack/ai-client': minor
'@tanstack/ai-event-client': minor
'@tanstack/ai-react': patch
---

Improve TTFB, streaming throughput, memory bounds, backpressure, React render isolation, and bundle tree-shaking across `@tanstack/ai`, `@tanstack/ai-client`, `@tanstack/ai-event-client`, and `@tanstack/ai-react`. Adds `hasAIDevtoolsListeners()` in `@tanstack/ai-event-client`, `selectChatInterrupts()` in `@tanstack/ai-client/ui`, an optional `maxRuns` cap on `InMemoryRunStore`, `"sideEffects": false` on `@tanstack/ai-client` and `@tanstack/ai-react` (dropping devtools/event-client from production `useChat` and `@tanstack/ai-client` main bundles), macrotask-throttled & WeakMap-shared devtools snapshots, $O(L)$ structured-output parsing, eliminated per-delta wire metadata bloat, removed redundant durable-stream `RUN_STARTED` flush RTT, and memoized/slice-isolated React chat components.
