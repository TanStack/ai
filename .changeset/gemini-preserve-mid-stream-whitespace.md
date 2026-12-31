---
'@tanstack/ai-gemini': patch
---

Keep whitespace-only text chunks (`" "`, `"\n"`, `"\n\n"`, `"\t"`) after text starts in `GeminiTextAdapter` streaming. Leading whitespace-only chunks before text starts stay skipped.
