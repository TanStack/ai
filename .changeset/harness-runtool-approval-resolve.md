---
'@tanstack/ai-harness': patch
---

Resolving a `runTool()` turn that stopped for approval no longer calls the harness model. The tool runs, the turn ends, and a steer sent while that tool runs starts its own turn.
