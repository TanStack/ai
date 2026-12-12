---
'@tanstack/ai-harness': minor
---

`WorkspaceHooks` has an `afterRemove` hook. It runs after `patch` deletes a file, and for the old path of a file that `patch` moves, so a plugin that tracks files (an index, a cache, a watcher) can drop the path. The text that the hook returns is added to the result of `patch`, and a hook that throws fails the call.
