---
'@tanstack/ai-harness': patch
---

Abort in-flight `snapshot`, `transcript`, and `describe` reads when `SessionView.dispose()` runs, pass `{ signal }` on `SessionViewSource` read methods, and skip chained or coalesced follow-up reads after disposal.
