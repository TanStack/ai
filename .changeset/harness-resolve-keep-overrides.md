---
'@tanstack/ai-harness': patch
---

Preserve the stopped turn's JSON overrides (`model`, `modelOptions`, `reasoning`, `promptCache`, `systemPreamble`, `ephemeral`) on `InterruptedTurnRecord` so `session.resolve()` continues the turn on the same model and options.
