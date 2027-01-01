---
'@tanstack/ai': patch
'@tanstack/ai-client': patch
---

A client tool that the user denies through a local approval now has `outcome: 'denied'` on its `tool-result` part, as a call that `chat()` denies does. `StreamProcessor.addToolResult` takes an optional `outcome`.
