---
'@tanstack/ai-code-mode-snippets': patch
---

Serialize concurrent file operations inside each `createFileSnippetStorage` instance so overlapping `save()`, `delete()`, `updateStats()`, and read calls preserve `_index.json` entries, execution counts, and consistent snippet reads without replacing existing files or changing file permissions.
