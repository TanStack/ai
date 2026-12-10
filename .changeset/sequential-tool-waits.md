---
'@tanstack/ai': patch
---

`toolExecution: 'sequential'` now waits for a call that pauses before it starts the next call in that turn. A client tool, a subagent that is not finished, or a request for more input holds the later calls until that call finishes.
