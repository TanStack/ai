---
'@tanstack/ai-harness': patch
---

`workspaceTools({ workspace: { bind }, outside: 'ask' })` runs a file tool call on a path outside the workspace after a person approves it. Before, `permissions()` asked for the path, and the tool then refused the approved call. A link that leads out of the workspace is still refused: the call must name the real path. An approval is also refused when the `cwd` thread setting changes before the call runs. A path with `..` from that working folder is collapsed before the rules see it, so the call asks and then reads the file.
