---
'@tanstack/ai-sandbox': patch
---

The sandbox tool bridge now sends the `metadata.annotations` of a tool to the agent as its MCP annotations. For example, Claude Code can now run the calls of a tool with `readOnlyHint: true` in parallel. The tools of a co-located bridge (`toolDescriptors`, `remoteToolStubs`) keep them too.
