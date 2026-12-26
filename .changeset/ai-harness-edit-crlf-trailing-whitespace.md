---
'@tanstack/ai-harness': patch
---

Exclude `\r` from the trailing-whitespace match level in `findMatches` so `edit_file` preserves CRLF line endings when falling back to trailing-whitespace matching.
