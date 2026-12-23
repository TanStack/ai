---
'@tanstack/ai-devtools-core': patch
---

Drop the unused `@tanstack/ai` runtime dependency from `@tanstack/ai-devtools-core` and import `ContentPartSource` and `TokenUsage` types from `@tanstack/ai-event-client` instead. This prevents installing a second copy of `@tanstack/ai` when an app pins an older `@tanstack/ai` version alongside devtools.
