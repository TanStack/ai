---
'@tanstack/ai-code-mode-snippets': patch
---

Serialize concurrent writes (`save`, `delete`, `updateStats`) in `createFileSnippetStorage` and write `_index.json`, `meta.json`, and `code.ts` atomically so overlapping calls do not drop index entries, lose execution counts, or expose truncated files to concurrent readers.
