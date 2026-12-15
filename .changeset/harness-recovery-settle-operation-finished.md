---
'@tanstack/ai-harness': patch
---

Emit the terminal run event (`RUN_ERROR` or `RUN_FINISHED`) and `harness.operation.finished` on the event feed when recovery settles an interrupted operation without re-running it.
