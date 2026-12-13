---
'@tanstack/ai-client': patch
---

Prevent `ChatClient` from sending a duplicate continuation request when multiple client tools finish in the same round and the continuation run ends with a bare `RUN_FINISHED` (`finishReason: 'stop'`) without a new assistant message.
