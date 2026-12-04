---
'@tanstack/ai-harness': patch
---

`workspaceTools({ workspace: { bind }, outside: 'ask' })` runs a file tool call on a path outside the workspace after a person approves it. Before, `permissions()` asked for the path, and the tool then refused the approved call. A call that ran without a question still cannot follow a link out of the workspace.
