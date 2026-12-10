---
'@tanstack/ai-harness': patch
---

`host.close()` now waits for ownership releases that are already running, such as the release a log starts when its idle session closes. Before, it could resolve while that release was still being written, so a process that exited after it left the thread leased until the ownership expired.
