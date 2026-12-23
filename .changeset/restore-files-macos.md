---
'@tanstack/ai-sandbox': patch
---

Restoring a sandbox workspace now works on macOS with `localProcessSandbox()`. Before, each restore failed with `chmod: --: No such file or directory`, so a thread with a checkpoint did not start in a new sandbox.
