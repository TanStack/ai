---
'@tanstack/ai-mcp': patch
---

`createHarnessMcpServer` built-in tools (`chat`, `steer`, `cancel`, `approve`, `reject`, `resolve`, `answer`, `status`, `append`) now refuse arguments they do not list, so a typo such as `attachment` fails instead of being dropped. Each `chat` attachment kind and each `resolve` decision is strict too. `chat` lists the `{ path }` attachment only when the server has `filePaths`, because a server without them refuses every path. The `decisions` argument of `resolve` now has a description.
