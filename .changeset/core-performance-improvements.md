---
'@tanstack/ai': patch
'@tanstack/ai-client': patch
'@tanstack/ai-react': patch
---

Improve TTFB, streaming throughput, backpressure, React render isolation, and bundle tree-shaking across `@tanstack/ai`, `@tanstack/ai-client`, and `@tanstack/ai-react`. Adds `"sideEffects": false` on `@tanstack/ai-client` and `@tanstack/ai-react` (dropping devtools and `@tanstack/ai-event-client` from production `useChat` and `@tanstack/ai-client` main bundles), secondary indexes on `InMemoryRunStore`, pull-driven SSE and WebSocket backpressure, macrotask-throttled and WeakMap-shared devtools snapshots, $O(L)$ structured-output parsing, eliminated per-delta wire metadata bloat, removed redundant durable-stream `RUN_STARTED` flush RTT, and memoized/slice-isolated React chat components.
