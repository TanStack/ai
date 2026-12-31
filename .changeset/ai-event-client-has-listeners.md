---
'@tanstack/ai-event-client': minor
'@tanstack/ai': patch
'@tanstack/ai-client': patch
---

Add `hasAIDevtoolsListeners()`, `aiEventClient.hasActiveListeners()`, and `{ internal?: boolean }` subscription tracking in `@tanstack/ai-event-client`, gate server DevTools middleware and instrumentation emission in `@tanstack/ai` behind active listeners, and mark client bridge control subscriptions as internal in `@tanstack/ai-client`.
