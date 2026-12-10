---
'@tanstack/ai-harness': patch
---

`host.events()` no longer reports a thread `running` for good after another host ran an input that this host offered. The status rule now leaves out the operations that only follow the work of another host.
