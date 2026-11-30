---
'@tanstack/ai-harness': patch
---

`routing.handoffTool` can return `undefined` for a speaker. That speaker gets the built-in `handoff` tool, so an app can make custom tools for some speakers only.
