---
'@tanstack/ai': minor
'@tanstack/ai-client': minor
'@tanstack/ai-event-client': minor
---

Improve TTFB, streaming throughput, memory bounds, backpressure, and client bundle tree-shaking across `@tanstack/ai`, `@tanstack/ai-client`, and `@tanstack/ai-event-client`. Adds `hasAIDevtoolsListeners()` in `@tanstack/ai-event-client`, `selectChatInterrupts()` in `@tanstack/ai-client/ui`, an optional `maxRuns` cap on `InMemoryRunStore`, and `"sideEffects": false` on `@tanstack/ai-client` (keeping `./devtools` and `@tanstack/ai-event-client` out of the main entry import graph).
