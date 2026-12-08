---
'@tanstack/ai': patch
---

Count the token usage of a subagent whose `run` returns a plain value, such as the `text` of a `ctx.chat({ stream: false })` result. The usage of its `ctx.chat` calls, and of the children those calls start, now reaches the parent `RUN_FINISHED`. Before, it was dropped.
