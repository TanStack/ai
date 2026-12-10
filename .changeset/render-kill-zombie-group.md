---
'@tanstack/ai-sandbox-render': patch
---

A kill no longer waits 2 seconds for a process group that has only dead members. In a sandbox with no init process, a killed child stays in the process table until a process reaps it, and the wrapper counted it as running. It now reads `/proc` and counts only members that still run.
