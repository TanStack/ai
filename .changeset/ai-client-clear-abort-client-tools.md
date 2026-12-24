---
'@tanstack/ai-client': patch
---

Abort `clientToolAbortController` and create a fresh `AbortController` in `ChatClient.clear()` so in-flight client tools are cancelled when clearing a conversation.
