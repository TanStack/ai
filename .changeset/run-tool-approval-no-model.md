---
'@tanstack/ai-harness': patch
---

Keep `runTool()` turn metadata on `InterruptedTurn` and `InterruptedTurnRecord` so resolving an interrupted `runTool()` turn (including rejections and host restarts) reuses `ToolTurnAdapter` with the original `tool-${inputId}` call id instead of calling the harness model.
