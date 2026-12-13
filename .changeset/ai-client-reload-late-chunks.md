---
'@tanstack/ai-client': patch
---

`reload()` now ignores chunks the superseded stream delivers after it removed the old answer, so replaced text cannot reappear alongside the new response.
