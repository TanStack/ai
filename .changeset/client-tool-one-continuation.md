---
'@tanstack/ai-client': patch
---

`ChatClient` now sends one continuation request for each round of client tool results. Before this fix, two or more client tools could finish in the same round. If the continuation run then ended with a bare `RUN_FINISHED` (`finishReason: 'stop'`) and no assistant message, the client sent the same continuation a second time.
