---
'@tanstack/ai-isolate-process': minor
---

Add `@tanstack/ai-isolate-process`, a Code Mode isolate driver that runs each execution in its own single-use Node.js process. The process runs another isolate driver (QuickJS by default) with an empty environment, and your tools stay in your server process. A hang, a crash, or a memory bomb in the generated code stops one child process and not your server. On Linux, the `linux` option runs each child under its own user id.
