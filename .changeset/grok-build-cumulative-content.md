---
'@tanstack/ai-grok-build': patch
---

Emit the cumulative assistant text on `TEXT_MESSAGE_CONTENT` chunks in native Grok Build `streaming-json` streams instead of overwriting `content` with only the latest delta.
