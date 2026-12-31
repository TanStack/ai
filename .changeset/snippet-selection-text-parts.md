---
'@tanstack/ai-code-mode-snippets': patch
---

`selectRelevantSnippets()` and `codeModeWithSnippets()` now give the selection model the text of a message that also has an image or another file. Before, that text was replaced with `[non-text content]`, so the model picked snippets without the user's question.
