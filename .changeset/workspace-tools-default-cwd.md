---
'@tanstack/ai-harness': minor
---

`workspaceTools()` has a `cwd` option: the working folder of a thread that has no `cwd` setting, relative to `root`. Relative paths, `bash`, and the system prompt start there, and `formatter()` resolves a relative write path from the same folder. The `cwd` thread setting still wins over it. A folder outside `root` is refused, like the setting. The thread does not store the option, so a harness can start every thread in one folder of a monorepo without an `updateThreadSettings` call for each thread.
