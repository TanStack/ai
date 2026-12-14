---
'@tanstack/ai-client': patch
---

When the answer to a client-tool interrupt does not go through (the server refuses it, or the request fails), the client now removes that answer from the messages. The `tool-call` part goes back to `input-complete` with no `output`, and its `tool-result` part is removed. A later successful `retryInterrupts()` puts the answer back.
