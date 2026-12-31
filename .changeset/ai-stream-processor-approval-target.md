---
'@tanstack/ai': patch
---

Resolve the assistant message owning `toolCallId` before falling back to `getActiveAssistantMessageId()` when applying approval interrupt state in `StreamProcessor`.
