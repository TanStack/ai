---
'@tanstack/ai-harness': patch
---

A background agent's result no longer gets lost when its host stops at the wrong moment. The agent run's end (`completed`, `aborted` or `failed`) is now written in the same append as its result and the settlement of its input, so a host that stops between the two can no longer leave an ended run on an applied input, which recovery skipped. Recovery also continues an agent run that it had marked as continued when the host stopped before the new run started. Fixes #2393.
