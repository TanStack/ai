---
'@tanstack/ai-client': patch
---

`reload()` now ignores chunks that the replaced stream sends after the reload, also when `stop()` ran first. The old answer no longer comes back next to the new answer. When the new run reuses the old message id, a late chunk of the old run no longer cuts off the rest of the new answer.
